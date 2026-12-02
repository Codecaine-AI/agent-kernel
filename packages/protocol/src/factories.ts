/**
 * Event factory functions — construct TraceEvent instances with correct defaults.
 *
 * Factories are synchronous. They build the object; publishing to the
 * TraceEventWriter is handled separately by the caller.
 *
 * Signature convention: identity comes first as a single `ids` parameter
 * (TraceEventIds — containerId required; runId/userId/agentId/piSessionUuid
 * optional), followed by the event's semantic arguments, followed by an
 * optional `opts` object for span linkage and event-specific extras.
 * Run lifecycle factories require `runId` on `ids`.
 *
 * Trace level assignments:
 *   SUMMARY (0)    — user_message, assistant_message
 *   PROCESSING (1) — system_prompt, context_build, tool_call, pipeline containers,
 *                    model nodes (call, decision_made, step, gate)
 *   DEBUG (2)      — agent lifecycle, phases, hooks, errors
 *   INTERNAL (3)   — Pi lifecycle/turns, context input resolution
 */

import {
  TraceSource,
  type TraceEvent,
  type TraceSource as TraceSourceValue,
} from "./envelope";
import {
  EventType,
  TraceLevel,
  type AgentSessionEndData,
  type AgentRunEndData,
  type AgentRunStartData,
  type AgentSessionStartData,
  type AssistantMessageData,
  type CallEndData,
  type CallStartData,
  type ContainerEndData,
  type ContainerStartData,
  type ContextBuildCompletedData,
  type ContextBuildStartedData,
  type ContextInputResolvedData,
  type DecisionMadeData,
  type ErrorData,
  type EventData,
  type GateEndData,
  type GateStartData,
  type PhaseEndData,
  type PhaseStartData,
  type PiAgentEndData,
  type PiAgentStartData,
  type PiRequestSnapshotData,
  type PiTurnEndData,
  type PiTurnStartData,
  type PostToolHookData,
  type PreToolHookData,
  type RunSteeredData,
  type StepEndData,
  type StepStartData,
  type SystemPromptResolvedData,
  type ToolCallEndData,
  type ToolCallStartData,
  type TurnUsage,
  type UserMessageData,
  type WarningData,
} from "./types";

// ─── ID Generators ──────────────────────────────────────────────────────────

export function newEventId(): string {
  return crypto.randomUUID();
}

export function newSpanId(): string {
  return crypto.randomUUID();
}

// ─── Identity Parameter ─────────────────────────────────────────────────────

/**
 * Envelope identity, passed as the first argument to every factory.
 * `containerId` is the single required grouping identity; everything else is
 * optional correlation stamped when known at emit time.
 */
export interface TraceEventIds {
  containerId: string;
  runId?: string | undefined;
  userId?: string;
  agentId?: string;
  piSessionUuid?: string | undefined;
}

/** Identity for run lifecycle events, where the run id must be known. */
export type RunTraceEventIds = TraceEventIds & { runId: string };

// ─── Base Constructor ───────────────────────────────────────────────────────

interface CreateEventOptions {
  /** Explicit (deterministic) event id; a random uuid when omitted. */
  eventId?: string | undefined;
  type: string;
  ids: TraceEventIds;
  eventData: EventData;
  source: TraceSourceValue;
  traceLevel?: number;
  spanId?: string | undefined;
  parentEventId?: string | undefined;
  timestamp?: string | undefined;
}

function createEvent(opts: CreateEventOptions): TraceEvent {
  return {
    eventId: opts.eventId ?? newEventId(),
    containerId: opts.ids.containerId,
    type: opts.type as TraceEvent["type"],
    source: opts.source,
    traceLevel: (opts.traceLevel ?? TraceLevel.SUMMARY) as TraceEvent["traceLevel"],
    eventData: opts.eventData,
    agentId: opts.ids.agentId,
    runId: opts.ids.runId,
    spanId: opts.spanId,
    parentEventId: opts.parentEventId,
    userId: opts.ids.userId,
    timestamp: opts.timestamp ?? new Date().toISOString(),
    ...(opts.ids.piSessionUuid && { piSessionUuid: opts.ids.piSessionUuid }),
  };
}

// ─── Agent Lifecycle ────────────────────────────────────────────────────────

export function createAgentSessionStartEvent(
  ids: TraceEventIds,
  agentType: string,
  model: string,
  opts?: {
    modelAlias?: string;
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: AgentSessionStartData = {
    agent_type: agentType,
    model,
    model_alias: opts?.modelAlias,
  };
  return createEvent({
    type: EventType.AGENT_SESSION_START,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createAgentSessionEndEvent(
  ids: TraceEventIds,
  status: string,
  opts?: {
    inputTokens?: number;
    outputTokens?: number;
    cost?: number;
    errorMessage?: string;
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: AgentSessionEndData = {
    status,
    input_tokens: opts?.inputTokens ?? 0,
    output_tokens: opts?.outputTokens ?? 0,
    cost: opts?.cost ?? 0.0,
    error_message: opts?.errorMessage,
  };
  return createEvent({
    type: EventType.AGENT_SESSION_END,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createAgentRunStartEvent(
  ids: RunTraceEventIds,
  agentName: string,
  opts?: {
    parentRunId?: string | undefined;
    spanId?: string;
    parentEventId?: string;
    phase?: string | undefined;
    parentToolUseId?: string | undefined;
    displayLabel?: string | undefined;
  },
): TraceEvent {
  const data: AgentRunStartData = {
    run_id: ids.runId,
    agent_name: agentName,
    parent_run_id: opts?.parentRunId,
    container_id: ids.containerId,
    phase: opts?.phase,
    parent_tool_use_id: opts?.parentToolUseId,
    display_label: opts?.displayLabel,
  };
  return createEvent({
    type: EventType.AGENT_RUN_START,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createAgentRunEndEvent(
  ids: RunTraceEventIds,
  agentName: string,
  status: "ok" | "error",
  opts?: {
    errorMessage?: string;
    usage?: TurnUsage;
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: AgentRunEndData = {
    run_id: ids.runId,
    agent_name: agentName,
    status,
    error_message: opts?.errorMessage,
    ...(opts?.usage ? { usage: opts.usage } : {}),
  };
  return createEvent({
    type: EventType.AGENT_RUN_END,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createRunSteeredEvent(
  ids: RunTraceEventIds,
  agentName: string,
  message: string,
  opts?: {
    delivery?: "delivered" | "queued";
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: RunSteeredData = {
    run_id: ids.runId,
    agent_name: agentName,
    message,
    delivery: opts?.delivery ?? "delivered",
  };
  return createEvent({
    type: EventType.RUN_STEERED,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.PROCESSING,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

// ─── Pi Lifecycle ───────────────────────────────────────────────────────────

export function createPiAgentStartEvent(
  ids: TraceEventIds,
  opts?: {
    promptSummary?: string;
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: PiAgentStartData = {
    prompt_summary: opts?.promptSummary,
  };
  return createEvent({
    type: EventType.PI_AGENT_START,
    ids,
    eventData: data,
    source: TraceSource.AGENT,
    traceLevel: TraceLevel.INTERNAL,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createPiAgentEndEvent(
  ids: TraceEventIds,
  status: "ok" | "error",
  opts?: {
    errorMessage?: string;
    inputTokens?: number | undefined;
    outputTokens?: number | undefined;
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: PiAgentEndData = {
    status,
    error_message: opts?.errorMessage,
    input_tokens: opts?.inputTokens,
    output_tokens: opts?.outputTokens,
  };
  return createEvent({
    type: EventType.PI_AGENT_END,
    ids,
    eventData: data,
    source: TraceSource.AGENT,
    traceLevel: TraceLevel.INTERNAL,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createPiTurnStartEvent(
  ids: TraceEventIds,
  opts?: {
    turnNumber?: number | undefined;
    spanId?: string;
    parentEventId?: string;
    eventId?: string;
    timestamp?: string;
  },
): TraceEvent {
  const data: PiTurnStartData = {
    turn_number: opts?.turnNumber,
  };
  return createEvent({
    type: EventType.PI_TURN_START,
    ids,
    eventData: data,
    source: TraceSource.AGENT,
    traceLevel: TraceLevel.INTERNAL,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
    eventId: opts?.eventId,
    timestamp: opts?.timestamp,
  });
}

export function createPiTurnEndEvent(
  ids: TraceEventIds,
  opts?: {
    turnNumber?: number | undefined;
    stopReason?: string | undefined;
    usage?: TurnUsage;
    /** Model-node turns: blob of the raw provider response. */
    responseBlobHash?: string;
    httpStatus?: number;
    durationMs?: number;
    reasoningTokens?: number;
    spanId?: string;
    parentEventId?: string;
    eventId?: string;
    timestamp?: string;
  },
): TraceEvent {
  const data: PiTurnEndData = {
    turn_number: opts?.turnNumber,
    stop_reason: opts?.stopReason,
    ...(opts?.usage ? { usage: opts.usage } : {}),
    ...(opts?.responseBlobHash !== undefined ? { response_blob_hash: opts.responseBlobHash } : {}),
    ...(opts?.httpStatus !== undefined ? { http_status: opts.httpStatus } : {}),
    ...(opts?.durationMs !== undefined ? { duration_ms: opts.durationMs } : {}),
    ...(opts?.reasoningTokens !== undefined ? { reasoning_tokens: opts.reasoningTokens } : {}),
  };
  return createEvent({
    type: EventType.PI_TURN_END,
    ids,
    eventData: data,
    source: TraceSource.AGENT,
    traceLevel: TraceLevel.INTERNAL,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
    eventId: opts?.eventId,
    timestamp: opts?.timestamp,
  });
}

/**
 * Per-turn request snapshot — the exact context sent to the model for one
 * turn, by blob reference (see PiRequestSnapshotData). DEBUG level so it
 * surfaces at the viewer's L2 "FULL" level alongside system prompts and
 * context, not buried at INTERNAL with the Pi turn boundaries.
 */
export function createPiRequestSnapshotEvent(
  ids: TraceEventIds,
  data: PiRequestSnapshotData,
  opts?: {
    spanId?: string;
    parentEventId?: string;
    eventId?: string;
    timestamp?: string;
  },
): TraceEvent {
  return createEvent({
    type: EventType.PI_REQUEST_SNAPSHOT,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
    eventId: opts?.eventId,
    timestamp: opts?.timestamp,
  });
}

// ─── Messages ───────────────────────────────────────────────────────────────

export function createUserMessageEvent(
  ids: TraceEventIds,
  content: string,
  phase: string,
  opts?: {
    parentEventId?: string;
    questionId?: string;
  },
): TraceEvent {
  const data: UserMessageData = {
    content,
    phase,
    ...(opts?.questionId !== undefined ? { question_id: opts.questionId } : {}),
  };
  return createEvent({
    type: EventType.USER_MESSAGE,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    parentEventId: opts?.parentEventId,
  });
}

export function createAssistantMessageEvent(
  ids: TraceEventIds,
  content: string,
  blockType: string,
  opts?: {
    parentEventId?: string;
    questionId?: string;
  },
): TraceEvent {
  const data: AssistantMessageData = {
    content,
    block_type: blockType,
    ...(opts?.questionId !== undefined ? { question_id: opts.questionId } : {}),
  };
  return createEvent({
    type: EventType.ASSISTANT_MESSAGE,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    parentEventId: opts?.parentEventId,
  });
}

// ─── Tool Use ───────────────────────────────────────────────────────────────

export function createToolCallStartEvent(
  ids: TraceEventIds,
  toolName: string,
  toolUseId: string,
  opts?: {
    toolInput?: Record<string, unknown> | undefined;
    spanId?: string | undefined;
    parentEventId?: string;
    /** Mark the call as an agent-dispatching spawner tool (D77). */
    toolKind?: "spawner";
    /** The spawner tool's declared agent-name allowlist (D77). */
    spawns?: string[];
    /** Nested calls: the immediate parent tool call id (immediateParentId). */
    parentToolUseId?: string | undefined;
    /** Mark a nested call (made inside a codemode script). */
    nested?: boolean;
    timing?: "live" | "approximate";
    eventId?: string;
    timestamp?: string;
  },
): TraceEvent {
  const data: ToolCallStartData = {
    tool_use_id: toolUseId,
    tool_name: toolName,
    tool_input: opts?.toolInput,
    ...(opts?.toolKind !== undefined ? { toolKind: opts.toolKind } : {}),
    ...(opts?.spawns !== undefined ? { spawns: opts.spawns } : {}),
    ...(opts?.parentToolUseId !== undefined ? { parent_tool_use_id: opts.parentToolUseId } : {}),
    ...(opts?.nested === true ? { nested: true as const } : {}),
    ...(opts?.timing !== undefined ? { timing: opts.timing } : {}),
  };
  return createEvent({
    type: EventType.TOOL_CALL_START,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.PROCESSING,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
    eventId: opts?.eventId,
    timestamp: opts?.timestamp,
  });
}

export function createToolCallEndEvent(
  ids: TraceEventIds,
  toolName: string,
  toolUseId: string,
  opts?: {
    toolOutput?: string | undefined;
    durationMs?: number | undefined;
    isError?: boolean | undefined;
    spanId?: string;
    parentEventId?: string;
    /** Mark the call as an agent-dispatching spawner tool (D77). */
    toolKind?: "spawner";
    /** The spawner tool's declared agent-name allowlist (D77). */
    spawns?: string[];
    /** Nested calls: the immediate parent tool call id (immediateParentId). */
    parentToolUseId?: string | undefined;
    /** Mark a nested call (made inside a codemode script). */
    nested?: boolean;
    nestedStatus?: "ok" | "error" | "unfinished";
    timing?: "live" | "approximate";
    eventId?: string;
    timestamp?: string;
  },
): TraceEvent {
  const data: ToolCallEndData = {
    tool_use_id: toolUseId,
    tool_name: toolName,
    tool_output: opts?.toolOutput,
    duration_ms: opts?.durationMs,
    ...(opts?.isError === true ? { is_error: true } : {}),
    ...(opts?.toolKind !== undefined ? { toolKind: opts.toolKind } : {}),
    ...(opts?.spawns !== undefined ? { spawns: opts.spawns } : {}),
    ...(opts?.parentToolUseId !== undefined ? { parent_tool_use_id: opts.parentToolUseId } : {}),
    ...(opts?.nested === true ? { nested: true as const } : {}),
    ...(opts?.nestedStatus !== undefined ? { nested_status: opts.nestedStatus } : {}),
    ...(opts?.timing !== undefined ? { timing: opts.timing } : {}),
  };
  return createEvent({
    type: EventType.TOOL_CALL_END,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.PROCESSING,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
    eventId: opts?.eventId,
    timestamp: opts?.timestamp,
  });
}

export function createPreToolHookEvent(
  ids: TraceEventIds,
  toolName: string,
  opts?: {
    toolInput?: Record<string, unknown>;
    parentEventId?: string;
  },
): TraceEvent {
  const data: PreToolHookData = {
    tool_name: toolName,
    tool_input: opts?.toolInput,
  };
  return createEvent({
    type: EventType.PRE_TOOL_HOOK,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    parentEventId: opts?.parentEventId,
  });
}

export function createPostToolHookEvent(
  ids: TraceEventIds,
  toolName: string,
  opts?: {
    toolOutput?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: PostToolHookData = {
    tool_name: toolName,
    tool_output: opts?.toolOutput,
  };
  return createEvent({
    type: EventType.POST_TOOL_HOOK,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    parentEventId: opts?.parentEventId,
  });
}

// ─── Phase Transitions ──────────────────────────────────────────────────────

export function createPhaseStartEvent(
  ids: TraceEventIds,
  phase: string,
  opts?: {
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: PhaseStartData = { phase };
  return createEvent({
    type: EventType.PHASE_START,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createPhaseEndEvent(
  ids: TraceEventIds,
  phase: string,
  opts?: {
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: PhaseEndData = { phase };
  return createEvent({
    type: EventType.PHASE_END,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

// ─── Pipeline Containers ────────────────────────────────────────────────────

export function createContainerStartEvent(
  ids: TraceEventIds,
  data: ContainerStartData,
  opts?: {
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  return createEvent({
    type: EventType.CONTAINER_START,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.PROCESSING,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createContainerEndEvent(
  ids: TraceEventIds,
  data: ContainerEndData,
  opts?: {
    spanId?: string;
    parentEventId?: string;
  },
): TraceEvent {
  return createEvent({
    type: EventType.CONTAINER_END,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.PROCESSING,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

// ─── Model Nodes ────────────────────────────────────────────────────────────

/**
 * Envelope options for model-node events. Node code passes a deterministic
 * `eventId` (kernelNodeEventId) and a monotonic `timestamp`; steps and gates
 * also require their `spanId`, and checks inside a gate set `parentEventId`
 * to the gate_start id.
 */
export interface NodeEventOpts {
  eventId?: string;
  spanId?: string;
  parentEventId?: string | undefined;
  timestamp?: string;
}

function createNodeEvent(
  type: string,
  ids: TraceEventIds,
  eventData: EventData,
  opts: NodeEventOpts | undefined,
): TraceEvent {
  return createEvent({
    type,
    ids,
    eventData,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.PROCESSING,
    eventId: opts?.eventId,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
    timestamp: opts?.timestamp,
  });
}

/**
 * Step and gate payloads duplicate the envelope's parent run as `run_id`
 * (the viewer reads it from the payload); filled from `ids.runId` when the
 * caller left it out.
 */
function withEnvelopeRunId<T extends { run_id?: string }>(ids: TraceEventIds, data: T): T {
  return data.run_id === undefined && ids.runId !== undefined ? { ...data, run_id: ids.runId } : data;
}

export function createCallStartEvent(
  ids: RunTraceEventIds,
  data: CallStartData,
  opts?: NodeEventOpts,
): TraceEvent {
  return createNodeEvent(EventType.CALL_START, ids, data, opts);
}

export function createCallEndEvent(
  ids: RunTraceEventIds,
  data: CallEndData,
  opts?: NodeEventOpts,
): TraceEvent {
  return createNodeEvent(EventType.CALL_END, ids, data, opts);
}

export function createDecisionMadeEvent(
  ids: RunTraceEventIds,
  data: DecisionMadeData,
  opts?: NodeEventOpts,
): TraceEvent {
  return createNodeEvent(EventType.DECISION_MADE, ids, data, opts);
}

export function createStepStartEvent(
  ids: TraceEventIds,
  data: StepStartData,
  opts: NodeEventOpts & { spanId: string },
): TraceEvent {
  return createNodeEvent(EventType.STEP_START, ids, withEnvelopeRunId(ids, data), opts);
}

export function createStepEndEvent(
  ids: TraceEventIds,
  data: StepEndData,
  opts: NodeEventOpts & { spanId: string },
): TraceEvent {
  return createNodeEvent(EventType.STEP_END, ids, withEnvelopeRunId(ids, data), opts);
}

export function createGateStartEvent(
  ids: TraceEventIds,
  data: GateStartData,
  opts: NodeEventOpts & { spanId: string },
): TraceEvent {
  return createNodeEvent(EventType.GATE_START, ids, withEnvelopeRunId(ids, data), opts);
}

export function createGateEndEvent(
  ids: TraceEventIds,
  data: GateEndData,
  opts: NodeEventOpts & { spanId: string },
): TraceEvent {
  return createNodeEvent(EventType.GATE_END, ids, withEnvelopeRunId(ids, data), opts);
}

// ─── Spawn Lifecycle ────────────────────────────────────────────────────────

export function createSystemPromptResolvedEvent(
  ids: TraceEventIds,
  data: SystemPromptResolvedData,
  opts?: {
    spanId?: string;
    parentEventId?: string | undefined;
  },
): TraceEvent {
  return createEvent({
    type: EventType.SYSTEM_PROMPT_RESOLVED,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.PROCESSING,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createContextBuildStartedEvent(
  ids: TraceEventIds,
  data: ContextBuildStartedData,
  opts?: {
    spanId?: string;
    parentEventId?: string | undefined;
  },
): TraceEvent {
  return createEvent({
    type: EventType.CONTEXT_BUILD_STARTED,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.PROCESSING,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createContextInputResolvedEvent(
  ids: TraceEventIds,
  data: ContextInputResolvedData,
  opts?: {
    spanId?: string;
    parentEventId?: string | undefined;
  },
): TraceEvent {
  return createEvent({
    type: EventType.CONTEXT_INPUT_RESOLVED,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.INTERNAL,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

export function createContextBuildCompletedEvent(
  ids: TraceEventIds,
  data: ContextBuildCompletedData,
  opts?: {
    spanId?: string;
    parentEventId?: string | undefined;
  },
): TraceEvent {
  return createEvent({
    type: EventType.CONTEXT_BUILD_COMPLETED,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.PROCESSING,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
  });
}

// ─── App Events ─────────────────────────────────────────────────────────────

/** Namespace prefix every host-defined event type must carry. */
export const APP_EVENT_TYPE_PREFIX = "app:";

/**
 * Generic factory for host-defined events (source "app"). The type must live
 * in the "app:" namespace so host events can never collide with — or spoof —
 * kernel event types; the viewer nests any "app:" event under the turn whose
 * run emitted it. `eventData` is the host's own payload (UnknownEventData).
 */
export function createAppEvent(
  type: string,
  ids: TraceEventIds,
  eventData: EventData,
  opts?: {
    traceLevel?: number;
    spanId?: string;
    parentEventId?: string;
    timestamp?: string;
  },
): TraceEvent {
  if (!type.startsWith(APP_EVENT_TYPE_PREFIX)) {
    throw new Error(
      `App event type must start with "${APP_EVENT_TYPE_PREFIX}"; got ${JSON.stringify(type)}.`,
    );
  }
  return createEvent({
    type,
    ids,
    eventData,
    source: TraceSource.APP,
    traceLevel: opts?.traceLevel ?? TraceLevel.PROCESSING,
    spanId: opts?.spanId,
    parentEventId: opts?.parentEventId,
    timestamp: opts?.timestamp,
  });
}

// ─── System ─────────────────────────────────────────────────────────────────

export function createErrorEvent(
  ids: TraceEventIds,
  opts?: {
    errorType?: string;
    errorMessage?: string;
    stackTrace?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: ErrorData = {
    error_type: opts?.errorType,
    error_message: opts?.errorMessage,
    stack_trace: opts?.stackTrace,
  };
  return createEvent({
    type: EventType.ERROR,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    parentEventId: opts?.parentEventId,
  });
}

export function createWarningEvent(
  ids: TraceEventIds,
  message: string,
  opts?: {
    warningType?: string;
    parentEventId?: string;
  },
): TraceEvent {
  const data: WarningData = {
    message,
    warning_type: opts?.warningType,
  };
  return createEvent({
    type: EventType.WARNING,
    ids,
    eventData: data,
    source: TraceSource.KERNEL,
    traceLevel: TraceLevel.DEBUG,
    parentEventId: opts?.parentEventId,
  });
}
