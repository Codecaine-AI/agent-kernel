/**
 * types.ts — the state contract (docs/10-system-design/explainers/state-shapes.html).
 *
 * One state object per agent; the messages are part of the state. Every
 * request the model receives is three sections:
 *
 *   ① system prompt   — Pi's, untouched
 *   ② context message — rebuilt each request from the kernel-held L2 set
 *   ③ render(state)   — the state block(s) plus however much recent
 *                       conversation the renderer emits as REAL messages
 *
 * There is deliberately NO universal state schema. An agent with no `state.ts`
 * sidecar and no window config behaves EXACTLY like a normal agent — the state
 * extension is not even registered. An agent that wants more ships a `state.ts`
 * exporting seed / update / render; the kernel owns *when* they run, the agent
 * owns *what* they mean.
 */

import type { ContextEvent } from "@earendil-works/pi-coding-agent";

import type { SpawnContext } from "../context";
import { Schema } from "effect"

/**
 * Pi's message type. `@earendil-works/pi-coding-agent` re-exports the hook
 * surface but not the message union itself, so we take it from the one hook
 * that carries it — the same array the context hook rewrites.
 */
export type AgentMessage = ContextEvent["messages"][number];

// ─── Session events (the `update` input) ────────────────────────────────────

/**
 * Fields every kernel session event carries. Events are derived from the Pi
 * message array in array order, so `messageIndex` doubles as the kernel's
 * catch-up cursor: an event set is fully applied once the cursor has passed
 * every message it was derived from.
 */
export const SessionEventBase = Schema.Struct({
  /** Monotonic 0-based sequence number within one extension instance. */
  seq: Schema.mutableKey(Schema.Number),
  /** Index of the session message this event was derived from. */
  messageIndex: Schema.mutableKey(Schema.Number),
  /** Wall clock (ms) when the kernel folded the event into the state. */
  timestamp: Schema.mutableKey(Schema.Number)
})
export type SessionEventBase = typeof SessionEventBase.Type

/** A user message landed (the prompt, a steering message, a follow-up). */
export const StateUserMessageEvent = Schema.Struct({
  ...SessionEventBase.fields,
  kind: Schema.mutableKey(Schema.Literal("user_message")),
  /** Flattened text of the message; "" for an image-only message. */
  text: Schema.mutableKey(Schema.String),
  imageCount: Schema.mutableKey(Schema.Number)
})
export type StateUserMessageEvent = typeof StateUserMessageEvent.Type

/** The assistant asked for a tool. One event per toolCall block. */
export const StateToolCallEvent = Schema.Struct({
  ...SessionEventBase.fields,
  kind: Schema.mutableKey(Schema.Literal("tool_call")),
  toolCallId: Schema.mutableKey(Schema.String),
  toolName: Schema.mutableKey(Schema.String),
  input: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)))
})
export type StateToolCallEvent = typeof StateToolCallEvent.Type

/** A tool returned. */
export const StateToolResultEvent = Schema.Struct({
  ...SessionEventBase.fields,
  kind: Schema.mutableKey(Schema.Literal("tool_result")),
  toolCallId: Schema.mutableKey(Schema.String),
  toolName: Schema.mutableKey(Schema.String),
  isError: Schema.mutableKey(Schema.Boolean),
  /** Flattened text of the result content blocks. */
  text: Schema.mutableKey(Schema.String),
  imageCount: Schema.mutableKey(Schema.Number)
})
export type StateToolResultEvent = typeof StateToolResultEvent.Type

/**
 * A turn boundary. Unlike the other three this is hook-derived (Pi's blocking
 * `turn_end`), not message-derived — the catch-up pass cannot reconstruct one,
 * by design: turn boundaries are the kernel's, not the transcript's.
 */
export const StateTurnEndEvent = Schema.Struct({
  ...SessionEventBase.fields,
  kind: Schema.mutableKey(Schema.Literal("turn_end")),
  /** 0-based index of the completed turn within the kernel run. */
  turnIndex: Schema.mutableKey(Schema.Number),
  stopReason: Schema.mutableKey(Schema.optionalKey(Schema.String))
})
export type StateTurnEndEvent = typeof StateTurnEndEvent.Type

/** Everything `update` can be handed. Minimal and kernel-owned. */
export const SessionEvent = Schema.Union([StateUserMessageEvent, StateToolCallEvent, StateToolResultEvent, StateTurnEndEvent])
export type SessionEvent = typeof SessionEvent.Type

/** Alias for callers that already have a `SessionEvent` in scope (Pi has one). */
export const KernelSessionEvent = SessionEvent
export type KernelSessionEvent = typeof KernelSessionEvent.Type

/** Omit that distributes over a union instead of collapsing it. */
type DistributiveOmit<T, K extends keyof any> = T extends unknown
	? Omit<T, K>
	: never;

// TODO(port:S-ALIAS) SessionEventInput stays a TypeScript type: it uses the generic type `DistributiveOmit< SessionEvent, "seq" | "timestamp" >`.
/**
 * An event before the kernel stamps `seq` and `timestamp` on it — what the
 * derivation helpers produce.
 */
export type SessionEventInput = DistributiveOmit<
	SessionEvent,
	"seq" | "timestamp"
>;

// ─── Window policy ─────────────────────────────────────────────────────────

export const WindowStrategy = Schema.Literals(["turns", "token-budget"])
export type WindowStrategy = typeof WindowStrategy.Type

/**
 * Per-agent window configuration. The kernel ships the sizing strategies; each
 * agent picks and tunes one. The pair-safe turn-boundary cut is the ONLY
 * invariant — it is not configurable.
 */
export const WindowPolicy = Schema.Struct({
  /** "turns" keeps the last N turns; "token-budget" fills a token ceiling. */
  strategy: Schema.mutableKey(Schema.optionalKey(WindowStrategy)),
  /** strategy "turns": how many most-recent turns stay verbatim. */
  maxTurns: Schema.mutableKey(Schema.optionalKey(Schema.Number)),
  /** strategy "token-budget": approximate token ceiling for the window. */
  maxTokens: Schema.mutableKey(Schema.optionalKey(Schema.Number)),
  /** Estimator: characters per token. */
  charsPerToken: Schema.mutableKey(Schema.optionalKey(Schema.Number)),
  /** Estimator: tokens charged per image block. */
  imageTokens: Schema.mutableKey(Schema.optionalKey(Schema.Number)),
  /**
	 * Newest-K image cap. Image blocks inside the window beyond the K newest
	 * become one-line text stubs. Omitted defaults to 4; `0` stubs every image;
	 * a negative value (or `null` from an untyped caller) keeps all.
	 */
  maxImages: Schema.mutableKey(Schema.optionalKey(Schema.Number)),
  /** Emit the "[turns 1–5 elided]" marker when history was cut. Default true. */
  elisionMarker: Schema.mutableKey(Schema.optionalKey(Schema.Boolean))
})
export type WindowPolicy = typeof WindowPolicy.Type

export const ResolvedWindowPolicy = Schema.Struct({
  strategy: Schema.mutableKey(WindowStrategy),
  maxTurns: Schema.mutableKey(Schema.Number),
  maxTokens: Schema.mutableKey(Schema.Number),
  charsPerToken: Schema.mutableKey(Schema.Number),
  imageTokens: Schema.mutableKey(Schema.Number),
  maxImages: Schema.mutableKey(Schema.NullOr(Schema.Number)),
  elisionMarker: Schema.mutableKey(Schema.Boolean)
})
export type ResolvedWindowPolicy = typeof ResolvedWindowPolicy.Type

// ─── The contract ──────────────────────────────────────────────────────────

// TODO(port:S-STRUCT) RenderContext stays a TypeScript type: it uses AgentMessage, which stays a TypeScript type.
/** Per-request information handed to `render`. */
export interface RenderContext {
	agentName: string;
	containerId?: string;
	/**
	 * The messages Pi is about to send — the conversation component of the
	 * state. Renderers window over this instead of duplicating it into S.
	 */
	messages: AgentMessage[];
	/** 0-based index of the turn about to run within the kernel run. */
	turnIndex: number;
	/** The agent's resolved window policy. */
	window: ResolvedWindowPolicy;
}

// TODO(port:S-STRUCT) RenderResult stays a TypeScript type: it uses AgentMessage, which stays a TypeScript type.
/**
 * What `render` may return when it wants the kernel to tag section boundaries:
 * the leading `stateMessageCount` messages are section ③'s state block(s), the
 * rest is the conversation tail.
 */
export interface RenderResult {
	messages: AgentMessage[];
	/** Leading messages that are state block(s). Defaults to 0 (all tail). */
	stateMessageCount?: number;
}

// TODO(port:S-ALIAS) RenderOutput stays a TypeScript type: it uses AgentMessage, which stays a TypeScript type.
/** A bare array is the plain form — every message counts as tail. */
export type RenderOutput = AgentMessage[] | RenderResult;

/**
 * The `state.ts` sidecar contract. `S` is whatever the agent needs — the
 * kernel never looks inside. One requirement: `S` MUST be JSON-serializable,
 * because it snapshots to state.json.
 */
export interface StateModule<S = unknown> {
	/**
	 * Build the initial state at spawn. `ctx` is the same SpawnContext the
	 * context loaders get today. `prior` is a previous run's final state passed
	 * in explicitly by the caller — never auto-loaded.
	 */
	seed(ctx: SpawnContext, prior?: S): S;
	/**
	 * Advance the state. Called as each event lands, in order, via Pi's
	 * blocking hooks (plus the context hook's catch-up pass).
	 */
	update(state: S, event: SessionEvent): S;
	/** Produce section ③ of the request. */
	render(state: S, ctx: RenderContext): RenderOutput;
	/** Window policy default for agents shipping this module. Config wins. */
	window?: WindowPolicy;
}

// `defineState` — the typed identity helper for a `state.ts` sidecar — lives
// in ../agent-definition next to defineContext / defineTools.

// ─── Request sections ──────────────────────────────────────────────────────

export const RequestSectionKind = Schema.Literals(["context", "state", "tail"])
export type RequestSectionKind = typeof RequestSectionKind.Type

/**
 * Half-open [start, end) range over the built request's ordered message list.
 * Structurally identical to protocol's PiRequestSnapshotSection so a built
 * request's sections can be stamped straight onto a snapshot.
 */
export const RequestSection = Schema.Struct({
  kind: Schema.mutableKey(RequestSectionKind),
  start: Schema.mutableKey(Schema.Number),
  end: Schema.mutableKey(Schema.Number)
})
export type RequestSection = typeof RequestSection.Type

// TODO(port:S-STRUCT) BuiltRequest stays a TypeScript type: it uses AgentMessage, which stays a TypeScript type.
export interface BuiltRequest {
	messages: AgentMessage[];
	sections: RequestSection[];
}

// ─── Persistence ───────────────────────────────────────────────────────────

/**
 * One state.json write. `state` is the agent's own S — opaque here, but it
 * must survive JSON.stringify / JSON.parse.
 */
export const StateSnapshot = Schema.Struct({
  containerId: Schema.mutableKey(Schema.String),
  agentName: Schema.mutableKey(Schema.String),
  runId: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  /** 1-based, incremented per snapshot within one extension instance. */
  version: Schema.mutableKey(Schema.Number),
  updatedAt: Schema.mutableKey(Schema.String),
  state: Schema.mutableKey(Schema.Unknown)
})
export type StateSnapshot = typeof StateSnapshot.Type

/**
 * The sink seam for state — same submit()/flush() shape as TraceWriterSink, so
 * the sandbox stage swaps a remote sink in without touching the extension.
 */
export interface StateSink {
	submit(snapshot: StateSnapshot): void;
	flush(): Promise<void>;
}

export interface StateLoggerLike {
	error(message: string, data?: Record<string, unknown>): void;
}
