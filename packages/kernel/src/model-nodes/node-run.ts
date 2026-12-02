/**
 * The shared lifecycle of a `call` or `decision` node (plan §3.4, §3.5,
 * §4.6): allocate ids, coalesce same-requestId calls in this kernel, claim
 * and start in one acknowledged transaction, run the engine step only after a
 * committed claim (under an operation deadline), then persist the outcome in
 * one transaction.
 *
 * Kind-specific work (engine invocation, snapshot/turn/decision events,
 * replay) lives in the `execute` and `replay` callbacks of the spec.
 *
 * A requestId names ONE request: the kind's canonical request fingerprint is
 * stored on call_start (`request_fingerprint`) and compared wherever a
 * requestId could hand back another request's work: in-process coalescing
 * here, and across kernels inside the claim's BEGIN IMMEDIATE transaction,
 * against every run of the session before replay, recovery or insertion. A
 * mismatch rejects KernelNodeError("invalid-request"), writes nothing, and
 * never invokes the engine. Runs written without a fingerprint still replay.
 */
import { createHash, randomUUID } from "node:crypto";

import {
	claimAndStartNode,
	getAgentRun,
	getTraceEventsForRun,
	persistNodeCompletion,
	type KernelDatabase,
	type NodeClaim,
	type TraceBlobInput,
} from "@codecaine-ai/agent-kernel-db";
import {
	createCallEndEvent,
	createCallStartEvent,
	kernelNodeEventId,
	kernelRequestId,
	type CallEndData,
	type CallStartData,
	type RunTraceEventIds,
	type TraceEvent,
} from "@codecaine-ai/agent-kernel-protocol";

import { canonicalJson } from "./blobs";
import type { ModelNodeContext } from "./context";
import { toUsageDelta } from "./pricing";
import { mergeSecrets, redactDeep, redactText } from "./redact";
import type { ResolvedNodeScope } from "./scope";
import { KernelNodeError, type NodeIds } from "./types";
import { Schema } from "effect"

export const ModelNodeKind = Schema.Literals(["call", "decision"])
export type ModelNodeKind = typeof ModelNodeKind.Type

// TODO(port:S-ALIAS) NodeStartFields stays a TypeScript type: it uses the generic type `Omit< CallStartData, | "run_id" | "node_kind" | "function_name" | "trigger" | "parent_run_id" | "parent_tool_use_id" | "request_id" | "attempt" | "deadline_at" | "display_label" >`.
/** call_start fields the kind supplies; the lifecycle fills identity, scope, request and deadline. */
export type NodeStartFields = Omit<
	CallStartData,
	| "run_id"
	| "node_kind"
	| "function_name"
	| "trigger"
	| "parent_run_id"
	| "parent_tool_use_id"
	| "request_id"
	| "attempt"
	| "deadline_at"
	| "display_label"
>;

// TODO(port:S-ALIAS) NodeEndFields stays a TypeScript type: it uses the generic type `Omit<CallEndData, "run_id" | "node_kind" | "function_name" | "duration_ms" | "gate_span_id">`.
/** call_end fields the kind supplies; the lifecycle fills identity, duration and gate span. */
export type NodeEndFields = Omit<CallEndData, "run_id" | "node_kind" | "function_name" | "duration_ms" | "gate_span_id">;

/** Handed to `execute` once the claim has committed. */
export interface NodeRunHandle {
	readonly kind: ModelNodeKind;
	readonly name: string;
	readonly ids: NodeIds;
	/** 1-based attempt within the session. */
	readonly attempt: number;
	/** call_start's event id: parentEventId for every child event. */
	readonly startEventId: string;
	readonly startedAtMs: number;
	readonly deadlineAtMs: number;
	/** The caller's signal combined with the operation deadline; pass it to the engine. */
	readonly signal: AbortSignal;
	/** True once the operation deadline fired (as opposed to the caller aborting). */
	deadlineExceeded(): boolean;
	/** Envelope ids for the node's own events: { containerId, runId, piSessionUuid: sessionId }. */
	readonly traceIds: RunTraceEventIds;
	/** Deterministic node event id (§4.4 ordinals: per attempt `i` for snapshots and turns). */
	eventId(ordinal: number, type: string): string;
	/** Next monotonic node timestamp (ISO). */
	timestamp(): string;
	/**
	 * An engine attempt's turn window, clamped after call_start and recorded on
	 * the node clock so call_end sorts after it (§4.4 Timestamps).
	 */
	turnWindow(attemptStartedAtMs: number, durationMs: number | null): { start: string; end: string };
}

export interface NodeExecution<TOutcome> {
	outcome: TOutcome;
	runStatus: "done" | "error" | "aborted";
	/** call_end payload (status, output_blob_hash, error, priced usage roll-up, attempts, resolved_model). */
	end: NodeEndFields;
	/** Snapshots, turns, decision_made in order; call_end is appended by the lifecycle. */
	events: TraceEvent[];
	blobs: TraceBlobInput[];
	/**
	 * The complete credential set of the run (§4.7). The lifecycle scrubs the
	 * caller-supplied strings it writes on call_end (function name, gate span id)
	 * with it; the kind scrubs everything it built itself.
	 */
	secrets?: readonly string[];
}

// TODO(port:S-STRUCT) NodeReplayInput stays a TypeScript type: it uses the imported type KernelDatabase.
export interface NodeReplayInput {
	db: KernelDatabase;
	ids: NodeIds;
	/** Every event of the prior done run, in timestamp order. */
	events: TraceEvent[];
}

export interface NodeRunSpec<TOutcome> {
	kind: ModelNodeKind;
	/** BAML function name or decision name: session agent_name and call_start function_name. */
	name: string;
	scope: ResolvedNodeScope;
	requestId?: string;
	signal?: AbortSignal;
	onNodeStarted?: (ids: NodeIds) => void;
	/** Operation budget (§4.6): the deadline is fixed at claim time and recorded as call_start.deadline_at. */
	deadlineMs: number;
	/** engine, transport, model (requested "provider/id"), prompt_hash, input_blob_hash, … */
	start: NodeStartFields;
	/** The call-input / classifier-context blob(s) referenced by `start`. */
	startBlobs: TraceBlobInput[];
	/**
	 * The canonical request fingerprint (`requestFingerprint`), compared under a
	 * requestId: a different request with the same requestId is rejected.
	 */
	fingerprint?: string;
	/**
	 * Credentials known before the claim (a call's route set; none for a
	 * decision, whose set exists only after it sends). Every string the claim
	 * records or logs (name, requestId, display label, parent tool use id, the
	 * `start` fields, session and run metadata) is scrubbed with it (§4.7).
	 * Identity stays raw: the session id, coalescing and the fingerprint use
	 * the caller's values.
	 */
	claimSecrets?: readonly string[];
	/** Runs the engine; must resolve for engine failures (status error/aborted). */
	execute(run: NodeRunHandle): Promise<NodeExecution<TOutcome>>;
	/** Rebuilds the outcome of a prior done run of the same requestId; writes nothing. */
	replay(prior: NodeReplayInput): Promise<TOutcome> | TOutcome;
}

export interface NodeRunResult<TOutcome> {
	outcome: TOutcome;
	ids: NodeIds;
	/** Returned from a prior run via requestId; nothing was written. */
	replayed: boolean;
	/** Awaited an identical in-flight requestId in this kernel. */
	coalesced: boolean;
	/** 1-based attempt that produced the outcome; undefined for replays. */
	attempt?: number;
}

/** The constant message of a requestId reused for a different request. */
export const REQUEST_MISMATCH_MESSAGE = "requestId was already used for a different request";

/** "rf1-" + sha256 over the canonical JSON of the request's identifying parts. */
export function requestFingerprint(parts: unknown): string {
	return `rf1-${createHash("sha256").update(canonicalJson(parts)).digest("hex")}`;
}

function requestMismatch(): KernelNodeError {
	return new KernelNodeError("invalid-request", REQUEST_MISMATCH_MESSAGE);
}

/** Fingerprints of this kernel's in-flight requestId promises (coalescing compares them). */
const inFlightFingerprints = new WeakMap<Promise<unknown>, string | undefined>();

/** Session id for a node: deterministic from requestId, else random. */
export function nodeSessionId(kernelId: string, requestId: string | undefined): string {
	return requestId === undefined ? randomUUID() : kernelRequestId(kernelId, "session", requestId);
}

// TODO(port:A-FN): runModelNode: it returns `runClaimed(ctx, db, spec, sessionId, runId)`, which may be a Promise
/**
 * Runs one node through the acknowledged lifecycle. Rejects only with
 * KernelNodeError (`in-flight-elsewhere`, `row-write-failed`, `no-db`,
 * `invalid-request`) or with an error `execute` threw (a programmer error;
 * the run is closed as error first).
 */
export async function runModelNode<TOutcome>(
	ctx: ModelNodeContext,
	spec: NodeRunSpec<TOutcome>,
): Promise<NodeRunResult<TOutcome>> {
	const db = ctx.db();
	const sessionId = nodeSessionId(ctx.kernelId, spec.requestId);
	const runId = randomUUID();

	if (spec.requestId === undefined) return runClaimed(ctx, db, spec, sessionId, runId);

	const existing = ctx.inFlight.get(sessionId);
	if (existing) {
		if (existing.kind !== spec.kind) {
			throw new KernelNodeError(
				"invalid-request",
				`requestId is already in flight as a ${existing.kind} node in this kernel`,
			);
		}
		const existingFingerprint = inFlightFingerprints.get(existing.promise);
		if (existingFingerprint !== undefined && spec.fingerprint !== undefined && existingFingerprint !== spec.fingerprint) {
			throw requestMismatch();
		}
		const result = (await existing.promise) as NodeRunResult<TOutcome>;
		return { ...result, coalesced: true };
	}

	const promise = runClaimed(ctx, db, spec, sessionId, runId);
	inFlightFingerprints.set(promise, spec.fingerprint);
	const entry = { kind: spec.kind, promise };
	ctx.inFlight.set(sessionId, entry);
	try {
		return await promise;
	} finally {
		if (ctx.inFlight.get(sessionId) === entry) ctx.inFlight.delete(sessionId);
	}
}

// TODO(port:A-FN): runClaimed: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
async function runClaimed<TOutcome>(
	ctx: ModelNodeContext,
	db: KernelDatabase,
	spec: NodeRunSpec<TOutcome>,
	sessionId: string,
	runId: string,
): Promise<NodeRunResult<TOutcome>> {
	const { scope } = spec;
	const ids: NodeIds = {
		containerId: scope.containerId,
		sessionId,
		runId,
		...(scope.parentRunId !== undefined && { parentRunId: scope.parentRunId }),
	};
	const traceIds: RunTraceEventIds = { containerId: scope.containerId, runId, piSessionUuid: sessionId };
	// What the claim records: caller strings scrubbed with the credentials known now.
	const claimSecrets = spec.claimSecrets ?? [];
	const recorded = (value: string) => redactText(value, claimSecrets);
	const recordedName = recorded(spec.name);
	const recordedStart = redactDeep(spec.start, claimSecrets);
	const recordedRequestId = spec.requestId !== undefined ? recorded(spec.requestId) : undefined;
	const recordedLabel = scope.displayLabel !== undefined ? recorded(scope.displayLabel) : undefined;
	const recordedToolUseId = scope.parentToolUseId !== undefined ? recorded(scope.parentToolUseId) : undefined;
	const logIds = { kind: spec.kind, name: recordedName, runId, sessionId };

	await ctx.ensureSchema();

	const startedAtMs = ctx.clock.nextMs();
	const startedAt = new Date(startedAtMs).toISOString();
	const deadlineAtMs = startedAtMs + Math.max(0, spec.deadlineMs);
	const deadlineAt = new Date(deadlineAtMs).toISOString();
	const startEventId = kernelNodeEventId(runId, 0, "call_start");
	const fingerprint = spec.requestId !== undefined ? spec.fingerprint : undefined;
	const startData: CallStartData = {
		run_id: runId,
		node_kind: spec.kind,
		function_name: recordedName,
		...recordedStart,
		trigger: scope.trigger,
		// The parent run id is a foreign key to an existing run row, recorded as is.
		...(scope.parentRunId !== undefined && { parent_run_id: scope.parentRunId }),
		...(recordedToolUseId !== undefined && { parent_tool_use_id: recordedToolUseId }),
		...(recordedRequestId !== undefined && { request_id: recordedRequestId }),
		deadline_at: deadlineAt,
		...(recordedLabel !== undefined && { display_label: recordedLabel }),
		...(fingerprint !== undefined && { request_fingerprint: fingerprint }),
	};
	const startEvent = createCallStartEvent(traceIds, startData, { eventId: startEventId, timestamp: startedAt });

	let claim: NodeClaim;
	try {
		claim = await claimAndStartNode(db, {
			kind: spec.kind,
			sessionId,
			runId,
			...(recordedRequestId !== undefined && { requestId: recordedRequestId }),
			containerId: scope.containerId,
			agentName: recordedName,
			displayLabel: recordedLabel ?? null,
			model: recordedStart.model,
			promptHash: recordedStart.prompt_hash,
			parentRunId: scope.parentRunId ?? null,
			parentToolUseId: recordedToolUseId ?? null,
			trigger: scope.trigger,
			startedAt,
			startEvent,
			startBlobs: spec.startBlobs,
			staleAfterMs: ctx.staleAfterMs,
			nowMs: ctx.clock.now(),
			deadlineAt,
			...(fingerprint !== undefined && { requestFingerprint: fingerprint }),
		});
	} catch (error) {
		ctx.logger?.error("model node start write failed", { ...logIds, error: errorClass(error) });
		throw new KernelNodeError("row-write-failed", `${spec.kind} ${spec.name}: start write failed`, { cause: error });
	}

	if (claim.kind === "mismatch") {
		ctx.logger?.info("model node requestId reused for a different request", { ...logIds, priorRunId: claim.runId });
		throw requestMismatch();
	}
	if (claim.kind === "replay") return replayRun(ctx, db, spec, sessionId, claim.runId);
	if (claim.kind === "in-flight") {
		ctx.logger?.info("model node request in flight elsewhere", { ...logIds, inFlightRunId: claim.runId });
		throw new KernelNodeError(
			"in-flight-elsewhere",
			`${spec.kind} ${spec.name}: request is running in another kernel instance (run ${claim.runId})`,
		);
	}
	if (claim.abandonedRunIds.length > 0) {
		ctx.logger?.warn("model node recovered stale attempts", { ...logIds, abandonedRunIds: claim.abandonedRunIds });
	}

	// Operation deadline: one abort that ends in-flight requests and pending backoff.
	const deadline = new AbortController();
	const timer = setTimeout(
		() => deadline.abort(new DOMException("model node operation deadline exceeded", "TimeoutError")),
		Math.max(0, deadlineAtMs - ctx.clock.now()),
	);
	const signal = spec.signal ? AbortSignal.any([spec.signal, deadline.signal]) : deadline.signal;

	const handle: NodeRunHandle = {
		kind: spec.kind,
		name: spec.name,
		ids,
		attempt: claim.attempt,
		startEventId,
		startedAtMs,
		deadlineAtMs,
		signal,
		deadlineExceeded: () => deadline.signal.aborted,
		traceIds,
		eventId: (ordinal, type) => kernelNodeEventId(runId, ordinal, type),
		timestamp: () => ctx.clock.nextIso(),
		turnWindow(attemptStartedAtMs, durationMs) {
			const start = Math.max(Number.isFinite(attemptStartedAtMs) ? attemptStartedAtMs : startedAtMs, startedAtMs + 1);
			const end = Math.max(start + (durationMs !== null && durationMs > 0 ? durationMs : 0), start + 1);
			ctx.clock.observe(end);
			return { start: new Date(start).toISOString(), end: new Date(end).toISOString() };
		},
	};

	let execution: NodeExecution<TOutcome>;
	let stage: typeof CALLBACK_THREW | typeof EXECUTION_THREW = CALLBACK_THREW;
	try {
		spec.onNodeStarted?.(ids);
		stage = EXECUTION_THREW;
		execution = await spec.execute(handle);
	} catch (error) {
		clearTimeout(timer);
		// A fixed classification: the thrown value's name and message are caller or kind text (§4.7).
		ctx.logger?.error("model node execute threw", { ...logIds, error: stage });
		// The execution error reaches the caller only once the error completion committed.
		await persistOrReject(ctx, db, spec, handle, failedExecution(stage), logIds, { executionError: error });
		throw error;
	}
	clearTimeout(timer);

	await persistOrReject(ctx, db, spec, handle, execution, logIds, { value: execution.outcome });

	return { outcome: execution.outcome, ids, replayed: false, coalesced: false, attempt: claim.attempt };
}

// TODO(port:A-FN): replayRun: convertible: no await or throw in try, no runner in reach, no returned Promise
async function replayRun<TOutcome>(
	ctx: ModelNodeContext,
	db: KernelDatabase,
	spec: NodeRunSpec<TOutcome>,
	sessionId: string,
	priorRunId: string,
): Promise<NodeRunResult<TOutcome>> {
	const run = await getAgentRun(db, priorRunId);
	const ids: NodeIds = {
		containerId: run?.containerId ?? spec.scope.containerId,
		sessionId,
		runId: priorRunId,
		...(run?.parentRunId ? { parentRunId: run.parentRunId } : {}),
	};
	const events = await getTraceEventsForRun(db, priorRunId);
	ctx.logger?.debug("model node replayed", {
		kind: spec.kind,
		name: redactText(spec.name, spec.claimSecrets ?? []),
		runId: priorRunId,
		sessionId,
	});
	const outcome = await spec.replay({ db, ids, events });
	return { outcome, ids, replayed: true, coalesced: false };
}

// TODO(port:A-FN): persist: convertible: no await or throw in try, no runner in reach, no returned Promise
/** One transaction: outcome events and blobs, usage, then run and session status (call_end last). */
async function persist<TOutcome>(
	db: KernelDatabase,
	spec: NodeRunSpec<TOutcome>,
	handle: NodeRunHandle,
	execution: NodeExecution<TOutcome>,
): Promise<void> {
	const endMs = Date.parse(handle.timestamp());
	const endedAt = new Date(endMs).toISOString();
	const secrets = completionSecrets(spec, execution);
	const endData: CallEndData = {
		run_id: handle.ids.runId,
		node_kind: spec.kind,
		function_name: redactText(spec.name, secrets),
		...execution.end,
		duration_ms: Math.max(0, endMs - handle.startedAtMs),
		...(spec.start.gate_span_id !== undefined && { gate_span_id: redactText(spec.start.gate_span_id, secrets) }),
	};
	const callEnd = createCallEndEvent(handle.traceIds, endData, {
		eventId: handle.eventId(0, "call_end"),
		parentEventId: handle.startEventId,
		timestamp: endedAt,
	});
	const events = execution.events.map((event) =>
		event.parentEventId === undefined ? { ...event, parentEventId: handle.startEventId } : event,
	);
	await persistNodeCompletion(db, {
		runId: handle.ids.runId,
		sessionId: handle.ids.sessionId,
		containerId: handle.ids.containerId,
		runStatus: execution.runStatus,
		sessionStatus: execution.runStatus === "done" ? "ended" : "error",
		endedAt,
		events: [...events, callEnd],
		blobs: execution.blobs,
		usage: toUsageDelta(execution.end.usage),
	});
}

// TODO(port:A-FN): persistOrReject: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
/**
 * `persist`, or reject with KernelNodeError("row-write-failed") carrying the
 * write failure as `cause` (the run stays "running"; §4.6). `attach` keeps the
 * computed value, or the execution error of a run whose engine step threw.
 */
async function persistOrReject<TOutcome>(
	ctx: ModelNodeContext,
	db: KernelDatabase,
	spec: NodeRunSpec<TOutcome>,
	handle: NodeRunHandle,
	execution: NodeExecution<TOutcome>,
	logIds: Record<string, unknown>,
	attach: { value: TOutcome } | { executionError: unknown },
): Promise<void> {
	try {
		await persist(db, spec, handle, execution);
	} catch (error) {
		ctx.logger?.error("model node completion write failed", {
			...logIds,
			name: redactText(spec.name, completionSecrets(spec, execution)),
			error: errorClass(error),
		});
		throw new KernelNodeError("row-write-failed", `${spec.kind} ${spec.name}: completion write failed`, {
			cause: error,
			...attach,
		});
	}
}

/** The credentials completion scrubs with: the claim's set and the run's complete set. */
function completionSecrets<TOutcome>(spec: NodeRunSpec<TOutcome>, execution: NodeExecution<TOutcome>): string[] {
	return mergeSecrets(spec.claimSecrets ?? [], execution.secrets ?? []);
}

/** call_end.error.message of a run whose onNodeStarted callback threw. */
export const CALLBACK_THREW = "node callback threw";
/** call_end.error.message of a run whose kind execution (engine step) threw. */
export const EXECUTION_THREW = "node execution threw";

/** Closes a run whose callback or `execute` threw: status error, a fixed kind and message, no outcome events. */
function failedExecution<TOutcome>(message: typeof CALLBACK_THREW | typeof EXECUTION_THREW): NodeExecution<TOutcome> {
	return {
		outcome: undefined as TOutcome,
		runStatus: "error",
		end: { status: "error", error: { kind: "internal", message }, attempts: 0 },
		events: [],
		blobs: [],
	};
}

/** Error classes a write failure may report by name; anything else is "Error". */
const KNOWN_ERROR_CLASSES: ReadonlySet<string> = new Set([
	"Error",
	"TypeError",
	"RangeError",
	"SQLiteError",
	"DrizzleError",
	"AbortError",
	"TimeoutError",
]);

/**
 * A fixed classification of a write failure for logs: never the message, and
 * the name only from a fixed vocabulary (an Error's name is mutable, §4.7).
 */
function errorClass(error: unknown): string {
	if (error instanceof KernelNodeError) return `KernelNodeError(${error.code})`;
	if (error instanceof Error) return KNOWN_ERROR_CLASSES.has(error.name) ? error.name : "Error";
	return typeof error;
}
