/**
 * `kernel.call` (plan §3.4): one typed model request through the kernel's
 * CallEngine, traced as a call node.
 *
 * Order: validate (engine, function, options, scope; KernelNodeError, no
 * rows) → resolve the model ref (opts → manifest → models.defaults.call →
 * aliases) and its Pi route with the preflight secret set → runModelNode
 * (coalescing, replay / stale recovery, acknowledged claim) → engine.invoke
 * under the operation deadline → attempts become snapshots and turns → one
 * acknowledged completion → the value, or KernelCallError.
 *
 * A route failure (unknown model, missing or short credential) is recorded:
 * the node is claimed, closed as an error without invoking the engine, and
 * the call throws KernelCallError({ kind: "route" }).
 *
 * Secrets (§4.7): the engine receives the preflight set (route api key and
 * sensitive route headers). The Pi transport handed to the engine reads the
 * actual outbound headers; the kernel wraps it to collect every set it
 * returns, and redacts all persisted content again with the union.
 *
 * Input: that union is only complete after the engine ran, so the claim
 * commits a pending call-input placeholder (call_start.input_blob_hash) and
 * the completion stores the arguments redacted with the complete set under
 * call_end.input_blob_hash. The placeholder carries the preflight-redacted
 * arguments only for the "baml-http" transport, whose requests carry exactly
 * the route's credentials; a "pi" transport resolves credentials again at
 * send time, so its placeholder is a bare pending marker. A route failure
 * records no argument contents at all.
 *
 * Cancellation wins over a late result: once the caller's signal or the
 * operation deadline fired, the call ends aborted (kind "aborted" or
 * "timeout") even if the engine still returned a value.
 */
import { getTraceBlob, type TraceBlobInput } from "@codecaine-ai/agent-kernel-db";
import { traceTagHeaders, type CallEndData } from "@codecaine-ai/agent-kernel-protocol";
import type { ModelRegistry } from "@earendil-works/pi-coding-agent";

import { jsonBlob, textBlob } from "../blobs";
import { contextDb, resolveModelAlias, type CallNodeContext } from "../context";
import {
	requestFingerprint,
	runModelNode,
	type NodeEndFields,
	type NodeExecution,
	type NodeRunHandle,
} from "../node-run";
import {
	createPiTransport,
	resolveCallRoute,
	ROUTE_FAILURE_MESSAGES,
	ROUTE_REFUSAL_MESSAGES,
	splitModelRef,
	type CallRouteResult,
} from "../pi-models";
import { sumNodeUsage } from "../pricing";
import { mergeSecrets, redactDeep, redactText } from "../redact";
import { nodeScope } from "../scope";
import {
	DEFAULT_CALL_REASONING,
	DEFAULT_CALL_TIMEOUT_MS,
	KernelCallError,
	KernelNodeError,
	type CallArgs,
	type CallEngine,
	type CallFailure,
	type EngineAttempt,
	type FnName,
	type KernelCallFn,
	type KernelCallOptions,
	type KernelCallResult,
	type KernelCallsConfig,
	type PiTransport,
} from "../types";
import { attemptsToEvents } from "./attempts-to-events";
import { Effect, Schema } from "effect";

import { ForeignFailure, fromPromise, runPromise, runSync } from "../../lib/run";

// Port note: these stay async functions over the Promise APIs they await (the db, Pi, the file system, the ported facades). They have no failure of their own; a rejection reaches the caller unchanged.

const Reasoning = Schema.Literals(["low", "medium", "high"])
type Reasoning = typeof Reasoning.Type
const REASONING_LEVELS: readonly string[] = ["low", "medium", "high"];

/** Stands in for the arguments when the route fails: the credential set that would scrub them is unknown or refused. */
const ROUTE_FAILURE_INPUT = { omitted: "arguments are not recorded when the route fails" } as const;
/** call_start's input until the completion records the final one on call_end. */
const PendingInput = Schema.Struct({
  pending: Schema.mutableKey(Schema.Literal(true)),
  redacted: Schema.mutableKey(Schema.optional(Schema.Unknown))
})
type PendingInput = typeof PendingInput.Type

/** What one call node resolves to; KernelCallError is thrown after the completion committed. */
type CallOutcome = { ok: true; value: unknown } | { ok: false; error: KernelCallError };

type CallRoute = (Extract<CallRouteResult, { ok: true }> & { registry: ModelRegistry }) | Extract<CallRouteResult, { ok: false }>;

/** Called once per kernel from createKernel; throws on an invalid `ctx.calls`. */
export function createCall<TCalls>(ctx: CallNodeContext<TCalls>): KernelCallFn<TCalls> {
	const calls = ctx.calls;
	if (calls) validateCallsConfig(calls);

	return <K extends FnName<TCalls>>(
		name: K,
		args: CallArgs<TCalls, K>,
		opts: KernelCallOptions = {},
	): Promise<KernelCallResult<TCalls, K>> => runPromise(callNode(ctx, calls, name, args, opts));
}

/** One kernel.call: validate, resolve scope and route, then run the node and give its value. */
const callNode = Effect.fnUntraced(function* <TCalls, K extends FnName<TCalls>>(
	ctx: CallNodeContext<TCalls>,
	calls: KernelCallsConfig<TCalls> | undefined,
	name: K,
	args: CallArgs<TCalls, K>,
	opts: KernelCallOptions,
): Effect.fn.Return<KernelCallResult<TCalls, K>, KernelNodeError | KernelCallError | ForeignFailure> {
		// 1. Validate: nothing is written on any of these failures.
		if (!calls) return yield* new KernelNodeError("no-engine", "kernel.call requires config.calls with a CallEngine");
		const { engine } = calls;
		if (!engine.functionNames().includes(name)) {
			return yield* new KernelNodeError("unknown-function", `${name} is not a function of the configured call engine`);
		}
		const timeoutMs = opts.timeoutMs ?? calls.defaultTimeoutMs ?? DEFAULT_CALL_TIMEOUT_MS;
		if (!isPositiveFinite(timeoutMs) || timeoutMs > MAX_TIMER_DELAY_MS) {
			return yield* new KernelNodeError("invalid-request", `${name}: timeoutMs must be a number > 0 and ≤ ${MAX_TIMER_DELAY_MS}`);
		}
		const reasoning = opts.reasoning ?? calls.reasoning ?? DEFAULT_CALL_REASONING;
		if (!REASONING_LEVELS.includes(reasoning)) {
			return yield* new KernelNodeError("invalid-request", `${name}: reasoning must be low, medium or high`);
		}
		const modelRef = opts.model ?? engine.manifest(name)?.model ?? ctx.models.defaults.call;
		if (!modelRef) {
			return yield* new KernelNodeError(
				"invalid-request",
				`${name}: no model; pass opts.model, set the manifest model, or set models.defaults.call`,
			);
		}
		const db = yield* contextDb(ctx);
		const scope = yield* nodeScope(
			{
				...(opts.containerId !== undefined && { containerId: opts.containerId }),
				...(opts.parentRunId !== undefined && { parentRunId: opts.parentRunId }),
				...(opts.parentToolUseId !== undefined && { parentToolUseId: opts.parentToolUseId }),
				...(opts.displayLabel !== undefined && { displayLabel: opts.displayLabel }),
				...(opts.trigger !== undefined && { trigger: opts.trigger }),
				...(opts.traceTags !== undefined && { traceTags: opts.traceTags }),
			},
			{ db },
		);
		const traceHeaders = traceTagHeaders(scope.traceTags);

		// 2. Model and route. A route failure is recorded below, not thrown here.
		const model = resolveModelAlias(modelRef, ctx.models.aliases);
		const route = yield* resolveRoute(ctx, model, reasoning, traceHeaders);
		const preflight = route.ok ? route.secrets : [];
		const promptHash = engine.promptHash(name);
		// The claim's placeholder input; the final input lands on call_end (see the header).
		const transport = engine.transportFor(name);
		const pending: PendingInput =
			transport === "baml-http" ? { pending: true, redacted: redactDeep(args, preflight) } : { pending: true };
		const input = jsonBlob(
			"call-input",
			route.ok ? pending : ROUTE_FAILURE_INPUT,
			new Date(ctx.clock.now()).toISOString(),
		);
		const provider = route.ok ? route.route.provider : splitModelRef(model)?.provider;

		const result = yield* fromPromise("runModelNode", () =>
			runModelNode<CallOutcome>(ctx, {
				kind: "call",
				name,
				scope,
				// The route credential is known by now: everything the claim records is scrubbed with it.
				claimSecrets: preflight,
				...(opts.requestId !== undefined && { requestId: opts.requestId }),
				...(opts.signal !== undefined && { signal: opts.signal }),
				...(opts.onNodeStarted !== undefined && { onNodeStarted: opts.onNodeStarted }),
				deadlineMs: timeoutMs,
				// One requestId names one request: a replay or coalesced result never answers different arguments.
				fingerprint: requestFingerprint({
					kind: "call",
					name,
					args,
					model,
					reasoning,
					promptHash,
					// The run it describes, not where it is filed: a container can legitimately differ per job.
					scope: { parentRunId: scope.parentRunId ?? null, parentToolUseId: scope.parentToolUseId ?? null },
				}),
				start: {
					engine: engine.engine,
					transport,
					model,
					...(modelRef !== model && { model_alias: modelRef }),
					...(provider !== undefined && { provider }),
					...(route.ok && { api: route.route.api }),
					prompt_hash: promptHash,
					input_blob_hash: input.hash,
				},
				startBlobs: [input.blob],
				execute: (run) =>
					executeCall(ctx, run, {
						engine,
						name,
						args,
						route,
						traceHeaders,
						timeoutMs,
						promptHash,
						...(opts.signal !== undefined && { callerSignal: opts.signal }),
					}),
				replay: ({ db: replayDb, ids, events }) =>
					Effect.gen(function* () {
						const end = events.find((event) => event.type === "call_end")?.eventData as CallEndData | undefined;
						const hash = end?.status === "ok" ? end.output_blob_hash : undefined;
						const blob = hash ? yield* fromPromise("getTraceBlob", () => getTraceBlob(replayDb, hash)) : null;
						if (!blob) {
							return yield* new KernelNodeError(
								"row-write-failed",
								`call ${name}: run ${ids.runId} has no stored output to replay`,
							);
						}
						const outcome: CallOutcome = {
							ok: true,
							value: JSON.parse(Buffer.from(blob.data).toString("utf8")) as unknown,
						};
						return outcome;
					}),
			}),
		).pipe(Effect.mapError(withCallValue));
		const outcome = result.outcome;
		if (!outcome.ok) return yield* outcome.error;
		return outcome.value as KernelCallResult<TCalls, K>;
});

interface ExecuteCallInput<TCalls, K extends FnName<TCalls>> {
	engine: CallEngine<TCalls>;
	name: K;
	args: CallArgs<TCalls, K>;
	route: CallRoute;
	traceHeaders: Record<string, string>;
	timeoutMs: number;
	promptHash: string;
	callerSignal?: AbortSignal;
}

/** Steps 6–8 of §3.4: invoke the engine (only after the committed claim) and build the outcome. */
async function executeCall<TCalls, K extends FnName<TCalls>>(
	ctx: CallNodeContext<TCalls>,
	run: NodeRunHandle,
	input: ExecuteCallInput<TCalls, K>,
): Promise<NodeExecution<CallOutcome>> {
	const { route, name } = input;
	if (!route.ok) {
		return failedExecution(ctx, run, name, route.failure, { attempts: [], rawText: null }, [], undefined);
	}

	// Outbound credential sets the Pi transport returns (it reads the real request headers).
	const outbound: string[][] = [];
	const piTransport = createPiTransport(route.registry, route.model, {
		reasoning: route.route.reasoning,
		secrets: route.secrets,
		headers: input.traceHeaders,
	});
	const transport: PiTransport = {
		async complete(req) {
			const signal = req.signal && req.signal !== run.signal ? AbortSignal.any([req.signal, run.signal]) : run.signal;
			const out = await piTransport.complete({ ...req, signal, timeoutMs: req.timeoutMs ?? input.timeoutMs });
			outbound.push(out.secrets);
			return out;
		},
	};

	const outcome = await input.engine.invoke({
		name,
		args: input.args,
		route: route.route,
		transport,
		signal: run.signal,
		timeoutMs: input.timeoutMs,
		tags: { runId: run.ids.runId, containerId: run.ids.containerId, functionName: name },
		secrets: route.secrets,
	});
	const secrets = mergeSecrets(route.secrets, ...outbound);
	// The final input: the arguments redacted with the complete set, referenced from call_end.
	const finalInput = jsonBlob("call-input", redactDeep(input.args, secrets), run.timestamp());

	// Checked before the outcome: a value that arrives after an abort or the deadline never makes the run done.
	const aborted = run.signal.aborted || (!outcome.ok && outcome.failure.kind === "aborted");
	if (aborted || !outcome.ok) {
		const failure: CallFailure = aborted
			? input.callerSignal?.aborted !== true && run.deadlineExceeded()
				? { kind: "timeout" }
				: { kind: "aborted" }
			: (outcome as Extract<typeof outcome, { ok: false }>).failure;
		return failedExecution(ctx, run, name, failure, outcome, secrets, finalInput, {
			aborted,
			promptHash: input.promptHash,
			provider: route.route.provider,
		});
	}

	const turns = attemptsToEvents(run, {
		attempts: outcome.attempts,
		secrets,
		promptHash: input.promptHash,
		provider: route.route.provider,
		...(ctx.models.prices !== undefined && { prices: ctx.models.prices }),
		selectedStopReason: "stop",
	});
	const output = jsonBlob("call-output", redactDeep(outcome.value, secrets), run.timestamp());
	const usage = sumNodeUsage(turns.usages);
	ctx.logger?.debug("model call done", {
		name: redactText(name, secrets),
		runId: run.ids.runId,
		attempts: outcome.attempts.length,
	});
	return {
		outcome: { ok: true, value: outcome.value },
		runStatus: "done",
		end: {
			status: "ok",
			input_blob_hash: finalInput.hash,
			output_blob_hash: output.hash,
			...(usage !== undefined && { usage }),
			attempts: outcome.attempts.length,
			...(turns.resolvedModel !== undefined && { resolved_model: turns.resolvedModel }),
		},
		events: turns.events,
		blobs: [finalInput.blob, ...turns.blobs, output.blob],
		secrets,
	};
}

/**
 * Closes a failed call: status error (aborted for an abort or the deadline),
 * the attempts' turns, and the raw model text as a call-raw-output blob on
 * call_end.output_blob_hash. The thrown KernelCallError carries the redacted
 * failure; call_end's message is kernel-written and never holds prompt or
 * output text.
 */
function failedExecution<TCalls>(
	ctx: CallNodeContext<TCalls>,
	run: NodeRunHandle,
	name: string,
	failure: CallFailure,
	engineOutcome: { attempts: readonly EngineAttempt[]; rawText: string | null },
	secrets: readonly string[],
	/** The final call-input; undefined when the arguments are not recorded (route failure). */
	finalInput: { hash: string; blob: TraceBlobInput } | undefined,
	opts: { aborted?: boolean; promptHash?: string; provider?: string } = {},
): NodeExecution<CallOutcome> {
	const scrubbed = redactDeep(failure, secrets);
	const turns =
		engineOutcome.attempts.length > 0 && opts.promptHash !== undefined && opts.provider !== undefined
			? attemptsToEvents(run, {
					attempts: engineOutcome.attempts,
					secrets,
					promptHash: opts.promptHash,
					provider: opts.provider,
					...(ctx.models.prices !== undefined && { prices: ctx.models.prices }),
					selectedStopReason: stopReasonOf(scrubbed),
				})
			: undefined;
	const rawText = engineOutcome.rawText ?? ("rawOutput" in failure ? failure.rawOutput : null);
	const raw = rawText !== null ? textBlob("call-raw-output", redactText(rawText, secrets), run.timestamp()) : undefined;
	const usage = turns ? sumNodeUsage(turns.usages) : undefined;
	const kind = persistedKind(scrubbed);
	const end: NodeEndFields = {
		status: opts.aborted ? "aborted" : "error",
		...(finalInput !== undefined && { input_blob_hash: finalInput.hash }),
		...(raw !== undefined && { output_blob_hash: raw.hash }),
		error: {
			kind,
			message: failureMessage(scrubbed),
			...(scrubbed.kind === "http" && isHttpStatus(scrubbed.status) && { http_status: scrubbed.status }),
		},
		...(usage !== undefined && { usage }),
		attempts: engineOutcome.attempts.length,
		...(turns?.resolvedModel !== undefined && { resolved_model: turns.resolvedModel }),
	};
	ctx.logger?.info("model call failed", {
		name: redactText(name, secrets),
		runId: run.ids.runId,
		kind,
		attempts: engineOutcome.attempts.length,
	});
	return {
		outcome: { ok: false, error: new KernelCallError(name, run.ids.runId, scrubbed) },
		runStatus: opts.aborted ? "aborted" : "error",
		end,
		events: turns?.events ?? [],
		blobs: [...(finalInput ? [finalInput.blob] : []), ...(turns?.blobs ?? []), ...(raw ? [raw.blob] : [])],
		secrets,
	};
}

const CALL_FAILURE_KINDS: ReadonlySet<string> = new Set<CallFailure["kind"]>([
	"parse",
	"http",
	"timeout",
	"aborted",
	"finish_reason",
	"route",
	"other",
]);

/** The persisted error kind: one of CallFailure's, else "other" (an engine may return anything at runtime). */
function persistedKind(failure: CallFailure): CallFailure["kind"] {
	return CALL_FAILURE_KINDS.has(failure.kind) ? failure.kind : "other";
}

function isHttpStatus(status: unknown): status is number {
	return Number.isInteger(status) && (status as number) >= 100 && (status as number) <= 599;
}

/**
 * Provider finish reasons → a fixed vocabulary. The provider's own value is
 * never persisted: it is model-side text like any other output (§4.7).
 */
const FINISH_REASONS: Readonly<Record<string, string>> = {
	length: "length",
	max_tokens: "length",
	max_output_tokens: "length",
	content_filter: "content_filter",
	safety: "content_filter",
	recitation: "content_filter",
	refusal: "refusal",
	stop: "stop",
	end_turn: "stop",
	stop_sequence: "stop",
	tool_calls: "tool_use",
	tool_use: "tool_use",
	function_call: "tool_use",
	pause_turn: "pause_turn",
};
const UNEXPECTED_FINISH_REASON = "unexpected";

function finishReasonLabel(reason: string | undefined): string {
	const key = typeof reason === "string" ? reason.toLowerCase() : "";
	return Object.hasOwn(FINISH_REASONS, key) ? FINISH_REASONS[key]! : UNEXPECTED_FINISH_REASON;
}

/** A route message the engine wrote rather than the kernel, persisted in its place. */
const ENGINE_ROUTE_REFUSAL = "route refused by the call engine";

/**
 * call_end.error.message: a constant per failure kind (§4.7). Nothing is
 * copied from engine or provider text except the kernel's own route
 * constants, the HTTP status and a finish reason from a fixed vocabulary.
 */
function failureMessage(failure: CallFailure): string {
	switch (failure.kind) {
		case "parse":
			return "model output did not parse";
		case "http":
			return isHttpStatus(failure.status) ? `HTTP ${failure.status}` : "HTTP error";
		case "timeout":
			return "timed out";
		case "aborted":
			return "aborted";
		case "finish_reason": {
			const label = finishReasonLabel(failure.finishReason);
			return label === UNEXPECTED_FINISH_REASON ? "model stopped: unexpected finish reason" : `model stopped: ${label}`;
		}
		case "route":
			return ROUTE_REFUSAL_MESSAGES.has(failure.message) ? failure.message : ENGINE_ROUTE_REFUSAL;
		default:
			return "engine error";
	}
}

/** pi_turn_end.stop_reason of the selected attempt of a failed call (same vocabulary). */
function stopReasonOf(failure: CallFailure): string {
	if (failure.kind === "aborted" || failure.kind === "timeout") return "aborted";
	if (failure.kind === "finish_reason") return finishReasonLabel(failure.finishReason);
	return "error";
}

/** Trace headers join the route headers, which the BAML transport sends. A route failure is a value, never a failure. */
function resolveRoute<TCalls>(
	ctx: CallNodeContext<TCalls>,
	model: string,
	reasoning: Reasoning,
	traceHeaders: Record<string, string>,
): Effect.Effect<CallRoute> {
	return fromPromise("resolve the call route", async (): Promise<CallRoute> => {
		const registry = await ctx.piModels().registry();
		const result = await resolveCallRoute(registry, model, reasoning);
		if (!result.ok) return result;
		return { ...result, route: { ...result.route, headers: { ...result.route.headers, ...traceHeaders } }, registry };
	}).pipe(
		// Pi's runtime errors can quote credential stores; the reason stays a constant (§4.7).
		Effect.orElseSucceed(
			(): CallRoute => ({ ok: false, failure: { kind: "route", message: ROUTE_FAILURE_MESSAGES["models-unavailable"] } }),
		),
	);
}

/**
 * runModelNode attaches the internal outcome to a completion-write failure;
 * the caller gets the call's value instead (§4.6: `error.value`).
 */
function withCallValue(failure: ForeignFailure): KernelNodeError | ForeignFailure {
	const error = failure.cause;
	if (!(error instanceof KernelNodeError)) return failure;
	if (error.code !== "row-write-failed" || !isCallOutcome(error.value)) return error;
	const outcome = error.value;
	return new KernelNodeError("row-write-failed", error.message, {
		cause: error.cause,
		...(outcome.ok && { value: outcome.value }),
	});
}

function isCallOutcome(value: unknown): value is CallOutcome {
	return value !== null && typeof value === "object" && typeof (value as { ok?: unknown }).ok === "boolean";
}

/** Throws KernelNodeError for an invalid `config.calls` (createKernel's sync API). */
function validateCallsConfig<TCalls>(calls: KernelCallsConfig<TCalls>): void {
	runSync(callsConfigProblem(calls));
}

const callsConfigProblem = <TCalls>(calls: KernelCallsConfig<TCalls>): Effect.Effect<void, KernelNodeError> => {
	if (!calls.engine || typeof calls.engine.invoke !== "function") {
		return Effect.fail(new KernelNodeError("invalid-request", "config.calls.engine must be a CallEngine"));
	}
	if (calls.defaultTimeoutMs !== undefined && !isPositiveFinite(calls.defaultTimeoutMs)) {
		return Effect.fail(
			new KernelNodeError("invalid-request", "config.calls.defaultTimeoutMs must be a positive finite number"),
		);
	}
	if (calls.reasoning !== undefined && !REASONING_LEVELS.includes(calls.reasoning)) {
		return Effect.fail(new KernelNodeError("invalid-request", "config.calls.reasoning must be low, medium or high"));
	}
	return Effect.void;
};

/** The longest delay setTimeout takes. A longer one fires at once. */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1;

function isPositiveFinite(value: number): boolean {
	return Number.isFinite(value) && value > 0;
}
