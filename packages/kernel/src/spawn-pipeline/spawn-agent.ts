import type {
	AgentSession,
	ExtensionContext,
	ExtensionFactory,
	SessionManager,
} from "@earendil-works/pi-coding-agent";
import {
	updateAgentRunInboundEvent,
	updateAgentRunStatus,
	updatePiAgentSessionStatus,
	type KernelDatabase,
	type RunStatus,
	type RunTrigger,
} from "@codecaine-ai/agent-kernel-db";
import type { RunTraceEventIds, TraceTags } from "@codecaine-ai/agent-kernel-protocol";

import {
	createKernelEmitter,
	type EmitterSessionManagerLike,
	type KernelEmitter,
} from "../emitter";

import {
	buildContext as v2BuildContext,
	createSpawnContext,
	hasAgentContext,
	injectAgentContext,
	type AgentContextResolver,
	type AppSessionData,
	type LoaderCatalog,
} from "../context";
import { runContextStore, runWithContext, type RunStateManagerLike } from "../run-context";
import {
	createStateExtension,
	resolveStateSink,
	stateExtensionEnabled,
	type StateExtensionHandle,
	type StateModule,
	type StateSink,
	type WindowPolicy,
} from "../state";
import type { TraceWriterSink } from "../subagents/types";
import { normalizeMaxTurns } from "./config/turn-limits";
import { piSession, type SessionBindingInput } from "./pi-session-factory";
import { resolveLifecycleEmitter } from "./runtime/lifecycle-emitter";
import { buildRunContext } from "./runtime/run-context-builder";
import { makeRuntimeState } from "./runtime/runtime-state";
import { sessionManagerFor } from "./session/session-manager-builder";
import { setupPiSessionAndRun } from "./session/pi-session-db-init";
import { triggerRun } from "./session/turn-trigger";
import {
	createRequestSnapshotRecorder,
	type RequestSnapshotRecorder,
	type RequestSnapshotSessionLike,
} from "./streaming/request-snapshot";
import {
	subscribeToSession,
	type SessionSubscription,
} from "./streaming/session-event-subscriber";
import { safeEmitAgentRunEnd, safeEmitAgentRunStart } from "./trace/agent-run-trace";
import { createRunUsageRecorder, type RunUsageRecorder } from "./trace/usage-rollup";
import { getLastAssistantError } from "./trace/assistant-message-inspection";
import type { DomainRule, ParsedAgent, PiToolResultBlock } from "./types";
import { systemPrompt, type AgentVariableError } from "./system-prompt-resolver";
import { SpawnAgentError } from "./errors";
import { Cause, Effect } from "effect";

import { attempt, ForeignFailure, fromPromise, runPromise } from "../lib/run";
import type { KernelLoggerLike } from "../events";

export type { PiToolResultBlock };

export interface KernelSpawnOptions {
	workingDir?: string;
	maxTurns?: number;
	thinkingLevel?: string;
	signal?: AbortSignal;
	variables?: Record<string, unknown>;
	/**
	 * Named variant from the agent manifest's `variants` map — the sanctioned
	 * per-spawn override for model/thinking/maxTurns/runInBackground/
	 * displayLabel. Unknown names fail the spawn (D76/4b).
	 */
	variant?: string;
	/** App-owned per-spawn context snapshot forwarded to context loaders. */
	sessionData?: AppSessionData | null | undefined;
	domain?: DomainRule[];
	onToolActivity?: (activity: { type: "start" | "end"; toolName: string }) => void;
	onTextDelta?: (delta: string) => void;
	onSessionCreated?: (session: AgentSession) => void;
	onTurnEnd?: (turnCount: number) => void;
	/**
	 * Fired as soon as the run's identity exists (before the Pi session is
	 * created) — lets callers (e.g. AgentManager) attribute later control
	 * actions such as steering to this run.
	 */
	onRunStarted?: (info: { runId: string; containerId: string }) => void;
	sessionManager?: SessionManager;
	/**
	 * Primary grouping identity — required (directly or inherited from the
	 * parent run context). Derive one with kernel.container({ kind, key }).
	 */
	containerId?: string;
	/** Trace tags that every model request of the run sends as `X-Trace-*` headers. Defaults to the parent run's tags. */
	traceTags?: TraceTags;
	/**
	 * What opened the run. Defaults to "parent-tool" when parentToolUseId is
	 * present, else "operator".
	 */
	trigger?: RunTrigger;
	/** Session working directory for Pi session storage (was appSessionDir). */
	sessionDir?: string;
	traceWriter?: TraceWriterSink | undefined;
	piSessionsDir?: string | undefined;
	piAgentDir?: string | undefined;
	stateManager?: RunStateManagerLike | null;
	parentRunId?: string;
	parentPiSessionUuid?: string;
	/** Optional actor correlation stamped onto emitted events. */
	userId?: string | undefined;
	phase?: string | undefined;
	displayLabel?: string | undefined;
	parentToolUseId?: string;
	resumeFromToolResult?: {
		toolUseId: string;
		toolName: string;
		content: string;
		contentBlocks?: PiToolResultBlock[];
	};
	reuseExistingSession?: boolean;
	/**
	 * Capture a per-turn pi_request_snapshot (system prompt + sanitized
	 * context messages into trace_blobs) at every turn_start. Defaults to
	 * true; only effective when the spawn has a trace writer.
	 */
	captureRequestSnapshots?: boolean | undefined;
	/**
	 * A previous run's final state, handed to `state.ts`'s `seed(ctx, prior)`.
	 * Nothing auto-loads this — resume means multi-prompt continuity, and a
	 * caller that wants cross-run continuity passes the state explicitly (read
	 * one back with `readStateSnapshot`).
	 */
	priorState?: unknown;
	/**
	 * Window policy override for this spawn. Wins over the agent manifest's
	 * `state.window` and the sidecar's own default.
	 */
	window?: WindowPolicy;
	/**
	 * Filesystem root the state.json tree hangs off
	 * (`<root>/.agent-kernel/state/<containerId>/<agentName>/state.json`).
	 * Defaults to the spawn's working directory — D88 makes persistence
	 * default-ON whenever state is active, so this chooses *where*, never
	 * *whether*. Pass-through agents (no state extension) write nothing.
	 */
	stateRoot?: string | undefined;
	/** Replace the file sink with another StateSink (remote sink, tests). */
	stateSink?: StateSink | null;
}

export interface KernelSpawnAgentResult {
	responseText: string;
	session: AgentSession;
	aborted: boolean;
	/**
	 * The run this spawn opened — the same id `onRunStarted` reported. Pass it
	 * as `parentRunId` to describe the finished run with a model node. On the
	 * error path the spawn throws; capture the id with `onRunStarted` instead.
	 *
	 * The kernel's spawn pipeline always sets runId, containerId and
	 * piSessionId; they are optional in the type only so results built by
	 * hand (an app's spawn port and its test fakes) keep compiling.
	 */
	runId?: string;
	containerId?: string;
	/** The Pi session the run executed on (`session.sessionId`). */
	piSessionId?: string;
}

export interface SpawnAgentLoggerLike {
	info(message: string, data?: Record<string, unknown>): void;
	warn(message: string, data?: Record<string, unknown>): void;
	error(message: string, data?: Record<string, unknown>): void;
}

/**
 * Internal adapter bundle for the spawn pipeline. Not part of the public
 * API since Phase 4b — `createKernel` assembles it from kernel config and
 * the catalog registry; apps never construct it directly.
 */
export interface CreateSpawnAgentAdapters {
	/**
	 * Resolve the agent's runtime config for one spawn. The kernel applies
	 * manifest variants and model aliases here, so the returned config
	 * carries the RESOLVED model string.
	 */
	loadAgent(name: string, opts: KernelSpawnOptions): ParsedAgent;
	loadAgentResolver(name: string): Promise<AgentContextResolver | null>;
	/**
	 * The agent's optional `state.ts` sidecar plus its manifest window config.
	 * Returning `{ module: null, window: null }` (or omitting the adapter) is
	 * the pass-through case: no state extension is registered at all.
	 */
	loadAgentState?(name: string): Promise<{
		module: StateModule | null;
		window: WindowPolicy | null;
	} | null>;
	buildPrivateRegisterFactory(name: string): Promise<ExtensionFactory | null>;
	buildToolFactories(config: ParsedAgent["config"]): ExtensionFactory[];
	createContextCatalog(): LoaderCatalog;
	getDb(): KernelDatabase;
	/** Model price table keyed by resolved model string; powers costEstimate. */
	modelPrices?: Record<string, { inputPerMTok?: number | undefined; outputPerMTok?: number | undefined }> | undefined;
	/**
	 * Optional JSONL binding marker for the new Pi session. The pipeline
	 * always merges containerId + runId into the marker payload so Phase 2
	 * backfill can recover kernel identity from the transcript.
	 */
	createSessionBinding?(opts: KernelSpawnOptions): SessionBindingInput | undefined;
	piLifecycleCustomType?: string | undefined;
	logger?: SpawnAgentLoggerLike | undefined;
	lifecycleLogger?: KernelLoggerLike | undefined;
}

export type KernelSpawnAgent = (
	name: string,
	prompt: string,
	ctx?: ExtensionContext | null,
	opts?: KernelSpawnOptions,
) => Promise<KernelSpawnAgentResult>;

/** The error a failed spawn rejects with: a foreign failure's own error, else the tagged error or defect. */
const rejectionOf = (cause: Cause.Cause<unknown>): unknown => {
	const error = Cause.squash(cause);
	return error instanceof ForeignFailure ? error.cause : error;
};

const noopLogger: SpawnAgentLoggerLike = {
	info() {},
	warn() {},
	error() {},
};

export function createSpawnAgent(
	adapters: CreateSpawnAgentAdapters,
): KernelSpawnAgent {
	const log = adapters.logger ?? noopLogger;

	const spawn = Effect.fnUntraced(function* (
		name: string,
		prompt: string,
		ctx: ExtensionContext | null | undefined,
		opts: KernelSpawnOptions,
	): Effect.fn.Return<KernelSpawnAgentResult, SpawnAgentError | AgentVariableError | ForeignFailure> {
		const cwd = opts.workingDir ?? ctx?.cwd;
		if (!cwd) return yield* new SpawnAgentError({ message: "spawnAgent requires opts.workingDir or ctx.cwd" });
		const parentCtx = runContextStore.getStore();
		const containerId = opts.containerId ?? parentCtx?.containerId;
		const traceTags = opts.traceTags ?? parentCtx?.traceTags;
		if (!containerId) {
			return yield* new SpawnAgentError({
				message: "spawnAgent requires opts.containerId — derive one with kernel.container({ kind, key })",
			});
		}
		const trigger: RunTrigger =
			opts.trigger ?? (opts.parentToolUseId ? "parent-tool" : "operator");
		const runId = crypto.randomUUID();
		opts.onRunStarted?.({ runId, containerId });
		log.info(`spawning "${name}"`, { cwd, hasParentCtx: Boolean(ctx) });
		const runtime = makeRuntimeState(cwd, containerId, opts.sessionDir);

		const parsed = yield* attempt("loadAgent", () => adapters.loadAgent(name, opts));
		const resolved = yield* systemPrompt({
			parsed,
			callerVariables: opts.variables,
			runtime,
		});

		const resolver = yield* fromPromise("loadAgentResolver", () => adapters.loadAgentResolver(name));
		// One SpawnContext for both consumers: the context loaders (section ②)
		// and `state.ts`'s seed() — the contract says they see the same thing.
		const spawnCtx = createSpawnContext({
			agentName: name,
			runtime,
			variables: opts.variables,
			cwd,
			sessionData: opts.sessionData,
		});

		// The state extension exists ONLY for bundles that asked for it. No
		// state.ts and no window config means nothing is registered and the
		// session behaves exactly as it did before.
		const loadAgentState = adapters.loadAgentState;
		const agentState = loadAgentState
			? yield* fromPromise("loadAgentState", () => loadAgentState(name))
			: null;
		const stateModule = agentState?.module ?? null;
		const stateWindow = opts.window ?? agentState?.window ?? null;
		const stateExtension: StateExtensionHandle | null = stateExtensionEnabled({
			module: stateModule,
			window: stateWindow,
		})
			? createStateExtension({
					agentName: name,
					containerId,
					runId,
					module: stateModule,
					window: stateWindow,
					spawnContext: spawnCtx,
					...(opts.priorState !== undefined && { priorState: opts.priorState }),
					// D88: a state-active spawn always snapshots. Where is
					// configurable; whether is not.
					sink: resolveStateSink({
						...(opts.stateSink ? { sink: opts.stateSink } : {}),
						...(opts.stateRoot !== undefined && { root: opts.stateRoot }),
						cwd,
						logger: log,
					}),
					logger: log,
				})
			: null;

		const sessionManager = yield* sessionManagerFor(name, {
			sessionManager: opts.sessionManager,
			containerId,
			sessionDir: opts.sessionDir,
			piSessionsDir: opts.piSessionsDir,
			reuseExistingSession: opts.reuseExistingSession,
			resumeFromToolResult: opts.resumeFromToolResult,
		});
		const privateFactory = yield* fromPromise("buildPrivateRegisterFactory", () =>
			adapters.buildPrivateRegisterFactory(name),
		);
		const toolFactories = [
			...adapters.buildToolFactories(resolved.config),
			...(privateFactory ? [privateFactory] : []),
		];
		const thinkingLevel = opts.thinkingLevel ?? resolved.config.thinking;
		const bindingBase = adapters.createSessionBinding?.(opts);
		const sessionBinding: SessionBindingInput | undefined = bindingBase
			? {
					customType: bindingBase.customType,
					data: { ...(bindingBase.data ?? {}), containerId, runId },
				}
			: undefined;
		const { session, model } = yield* piSession({
			resolved,
			ctx,
			cwd,
			domain: opts.domain,
			thinkingLevel,
			sessionManager,
			toolFactories,
			stateExtension,
			sessionBinding,
			piLifecycleCustomType: adapters.piLifecycleCustomType,
			piAgentDir: opts.piAgentDir,
			traceTags,
			logger: log,
		});
		opts.onSessionCreated?.(session);
		const resolvedModelLabel = model
			? `${(model as any).provider}/${(model as any).id}`
			: resolved.config.model || undefined;

		const traceWriter = opts.traceWriter ?? parentCtx?.traceWriter;
		const ids: RunTraceEventIds = {
			containerId,
			runId,
			piSessionUuid: session.sessionId,
			...(opts.userId !== undefined && { userId: opts.userId }),
		};

		const db = yield* attempt("getDb", () => adapters.getDb());
		yield* fromPromise("setupPiSessionAndRun", () => setupPiSessionAndRun(db, {
			piSessionUuid: session.sessionId,
			containerId,
			runId,
			agentName: name,
			trigger,
			model: resolvedModelLabel,
			promptHash: resolved.promptHash,
			parentPiSessionUuid: opts.parentPiSessionUuid,
			parentRunId: opts.parentRunId,
			phase: opts.phase,
			displayLabel: opts.displayLabel,
			parentToolUseId: opts.parentToolUseId,
		}));

		// In-process emitter (Phase 2): owns user/assistant message, tool call
		// and pi lifecycle emission for this run. The inbound user_message is
		// observed from the live session, so its event id lands on the run row
		// via updateAgentRunInboundEvent once the emitter sees it.
		const usageRecorder: RunUsageRecorder | undefined = traceWriter
			? createRunUsageRecorder(
					db,
					{ runId, piSessionUuid: session.sessionId, containerId },
					log,
				)
			: undefined;
		const kernelEmitter: KernelEmitter | undefined = traceWriter
			? createKernelEmitter({
					traceWriter,
					ids: { ...ids, piSessionUuid: session.sessionId },
					agentName: name,
					model: resolvedModelLabel,
					phase: opts.phase,
					spawnerTools: resolved.config.spawnerTools,
					lifecycleCustomType: adapters.piLifecycleCustomType,
					prices: adapters.modelPrices,
					sessionManager: session.sessionManager as unknown as EmitterSessionManagerLike,
					logger: log,
					onTurnUsage: (usage) => usageRecorder?.recordTurn(usage),
					onInboundEvent: (eventId) => {
						updateAgentRunInboundEvent(db, runId, eventId).catch((e) =>
							log.warn("updateAgentRunInboundEvent failed", {
								error: (e as Error).message,
							}),
						);
					},
				})
			: undefined;
		kernelEmitter?.emitSessionStart();

		// Per-turn request snapshots: same envelope ids as the emitter's turn
		// events, so snapshot.turn_number lines up with pi_turn_start in the
		// run's trace. All IO is deferred behind the recorder's own tail.
		const snapshotRecorder: RequestSnapshotRecorder | undefined =
			traceWriter && (opts.captureRequestSnapshots ?? true)
				? createRequestSnapshotRecorder({
						db,
						traceWriter,
						ids,
						promptHash: resolved.promptHash ?? null,
						// The builder assembles every request this run sends, from the
						// first one — and Pi's turn_start fires before the context hook
						// it runs in, so the transcript path must stand down up front
						// rather than after the first built request.
						builderOwnsCapture: Boolean(stateExtension),
						logger: log,
					})
				: undefined;

		// Section tags: the builder assembled the request, so it — not the raw
		// transcript — is what the per-turn snapshot records.
		if (stateExtension && snapshotRecorder) {
			// The live AgentSession structurally satisfies the recorder's session
			// slice — messages, systemPrompt, getActiveToolNames, getAllTools —
			// so it is handed over as itself. Deliberately not a cast: an
			// `unknown` hop would hide the tool-roster methods capture depends
			// on, and would let the session drift out of the recorder's shape
			// without the compiler saying so.
			const snapshotSession: RequestSnapshotSessionLike = session;
			stateExtension.onRequestBuilt((built) => {
				snapshotRecorder.recordBuiltRequest(snapshotSession, {
					messages: built.messages,
					sections: built.sections,
				});
			});
		}

		const emitter = resolveLifecycleEmitter(name, {
			traceWriter,
			ids,
			logger: adapters.lifecycleLogger,
		});
		emitter?.systemPromptResolved({
			agent_name: name,
			prompt_hash: resolved.promptHash ?? null,
			rendered_prompt: resolved.systemPrompt,
			tools_allowlist: resolved.config.tools ?? [],
			tools_disallowlist: resolved.config.disallowedTools ?? [],
			extensions: resolved.config.extensions ?? true,
			domain_rules_installed: Boolean(opts.domain?.length),
			variables_resolved: (resolved.variables ?? {}) as Record<string, string>,
		});

		if (traceWriter) {
			safeEmitAgentRunStart(traceWriter, ids, name, log, {
				parentRunId: opts.parentRunId,
				phase: opts.phase,
				parentToolUseId: opts.parentToolUseId,
				displayLabel: opts.displayLabel,
			});
		}

		let sub: SessionSubscription<AgentSession> | undefined;
		// The run's failure bookkeeping (trace, usage, statuses), then the failure goes on to the caller.
		const recordFailure = (err: unknown) =>
			fromPromise("record the failed run", async () => {
				log.error(`spawn failed for "${name}"`, {
					error: err instanceof Error ? err.message : String(err),
				});
				await kernelEmitter?.settle().catch(() => {});
				await snapshotRecorder?.flush().catch(() => {});
				await stateExtension?.flush().catch(() => {});
				if (traceWriter) {
					safeEmitAgentRunEnd(
						traceWriter,
						ids,
						name,
						"error",
						log,
						(err as Error)?.message ?? String(err),
						kernelEmitter?.runUsage(),
					);
				}
				const status: RunStatus = opts.signal?.aborted ? "aborted" : "error";
				const endedAt = new Date().toISOString();
				// Usage observed before the failure still counts toward rollups.
				await usageRecorder?.finalize().catch(() => {});
				await Promise.all([
					updateAgentRunStatus(db, runId, status, { endedAt }).catch((e) =>
						log.warn("updateAgentRunStatus failed", { error: (e as Error).message })
					),
					updatePiAgentSessionStatus(db, session.sessionId, "error", endedAt).catch((e) =>
						log.warn("updatePiAgentSessionStatus failed", { error: (e as Error).message })
					)
				]);
			}).pipe(Effect.ignore);
		return yield* Effect.gen(function* () {
			if (resolver && !hasAgentContext(session, name)) {
				const result = yield* fromPromise("build the agent context", () =>
					v2BuildContext({
						resolver,
						spawnContext: spawnCtx,
						catalog: adapters.createContextCatalog(),
						emitter,
					}),
				);
				if (stateExtension) {
					// Section ② is REBUILT each request from the L2 set, never pinned
					// to history — so the built context becomes an entry rather than a
					// transcript message.
					stateExtension.contextSet.add({
						id: `agent-context:${name}`,
						content: result.renderedContext,
						...(result.contextImages ? { images: result.contextImages } : {}),
					});
				} else {
					yield* fromPromise("injectAgentContext", () => injectAgentContext(session, name, result));
				}
			}

			const maxTurns = normalizeMaxTurns(
				opts.maxTurns ?? resolved.config.maxTurns,
			);
			const subscription = subscribeToSession(
				session,
				opts,
				maxTurns,
				kernelEmitter,
				snapshotRecorder,
			);
			sub = subscription;

			const stateManager = opts.stateManager ?? null;
			const runCtx = buildRunContext(
				name,
				{
					containerId,
					trigger,
					traceWriter,
					parentRunId: opts.parentRunId,
					sessionDir: opts.sessionDir,
					piSessionsDir: opts.piSessionsDir,
					phase: opts.phase,
					userId: opts.userId,
					traceTags,
				},
				cwd,
				stateManager,
				runId,
				session.sessionId,
			);

			if (!opts.signal?.aborted) {
				const run = () => triggerRun(session, prompt, opts);
				yield* fromPromise("run the agent", () => (runCtx ? runWithContext(runCtx, run) : run()));
				const turnErr = subscription.cancelledBeforeAgentStart() ? null : getLastAssistantError(session);
				if (turnErr) {
					log.warn("spawn finished with assistant stopReason=error", {
						agent: name,
						errorMessage: turnErr.errorMessage,
					});
					return yield* new SpawnAgentError({ message: turnErr.errorMessage });
				}
			}
			// The final assistant response closes the run; the emitter owns
			// assistant_message emission, so the outbound event id is sourced
			// from the emitter's deterministic id.
			yield* fromPromise("settle the run's trace", async () => {
				await kernelEmitter?.settle();
				await snapshotRecorder?.flush();
				await stateExtension?.flush();
			});
			const runUsage = kernelEmitter?.runUsage();
			const outboundEventId = kernelEmitter?.outboundEventId();
			const result = subscription.readResult();
			if (traceWriter) {
				safeEmitAgentRunEnd(traceWriter, ids, name, "ok", log, undefined, runUsage);
			}
			const status: RunStatus = subscription.turnLimitReached()
				? "turn-limit"
				: result.aborted
					? "aborted"
					: "done";
			const endedAt = new Date().toISOString();
			// Fold run usage totals into the session and container rollups
			// before the status writes settle the run.
			yield* fromPromise("finalize the run's usage", async () => usageRecorder?.finalize());
			yield* fromPromise("close the run", () => Promise.all([
				updateAgentRunStatus(db, runId, status, { endedAt, outboundEventId }).catch((e) =>
					log.warn("updateAgentRunStatus failed", { error: (e as Error).message })
				),
				updatePiAgentSessionStatus(db, session.sessionId, "ended", endedAt).catch((e) =>
					log.warn("updatePiAgentSessionStatus failed", { error: (e as Error).message })
				)
			]));
			log.info(`spawn complete for "${name}"`, { aborted: result.aborted });
			return {
				...result,
				runId,
				containerId,
				piSessionId: session.sessionId,
			};
		}).pipe(
			Effect.onError((cause) => recordFailure(rejectionOf(cause))),
			Effect.ensuring(
				Effect.sync(() => {
					sub?.unsub();
					sub?.cleanupAbort();
				}),
			),
		);
	});

	return function spawnAgent(
		name: string,
		prompt: string,
		ctx?: ExtensionContext | null,
		opts: KernelSpawnOptions = {},
	): Promise<KernelSpawnAgentResult> {
		return runPromise(spawn(name, prompt, ctx, opts));
	};
}
