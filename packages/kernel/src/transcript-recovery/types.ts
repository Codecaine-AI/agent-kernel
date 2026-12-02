import type { TraceEvent } from "@codecaine-ai/agent-kernel-protocol";
import { Schema } from "effect"

export const PiTextBlock = Schema.Struct({
  type: Schema.mutableKey(Schema.Literal("text")),
  text: Schema.mutableKey(Schema.String)
})
export type PiTextBlock = typeof PiTextBlock.Type

export const PiToolCallBlock = Schema.Struct({
  type: Schema.mutableKey(Schema.Literal("toolCall")),
  id: Schema.mutableKey(Schema.String),
  name: Schema.mutableKey(Schema.String),
  arguments: Schema.mutableKey(Schema.String)
})
export type PiToolCallBlock = typeof PiToolCallBlock.Type

export const PiThinkingBlock = Schema.Struct({
  type: Schema.mutableKey(Schema.Literal("thinking")),
  thinking: Schema.mutableKey(Schema.String),
  thinkingSignature: Schema.mutableKey(Schema.optionalKey(Schema.String))
})
export type PiThinkingBlock = typeof PiThinkingBlock.Type

export const PiContentBlock = Schema.Union([PiTextBlock, PiToolCallBlock, PiThinkingBlock])
export type PiContentBlock = typeof PiContentBlock.Type

/**
 * A call a tool made while it ran (a codemode script's `ctx.executeTool()`),
 * as Pi records it on the calling tool's result (`NestedToolCallRecord`).
 * Ids are `<callerId>/<n>`; the record carries no parent field and no result.
 */
export const PiNestedToolCallRecord = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  name: Schema.mutableKey(Schema.String),
  /** Omitted when over Pi's size limits; `argumentsBytes` then gives their size. */
  arguments: Schema.mutableKey(Schema.optionalKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)))),
  argumentsBytes: Schema.mutableKey(Schema.optionalKey(Schema.Number)),
  /** `unfinished`: still running when the calling tool finished. */
  status: Schema.mutableKey(Schema.Literals(["ok", "error", "unfinished"])),
  durationMs: Schema.mutableKey(Schema.optionalKey(Schema.Number)),
  /** Error text, truncated. */
  error: Schema.mutableKey(Schema.optionalKey(Schema.String))
})
export type PiNestedToolCallRecord = typeof PiNestedToolCallRecord.Type

/** Bounded record of every nested call one model-issued tool call made, at any depth. */
export const PiNestedToolCalls = Schema.Struct({
  calls: Schema.mutableKey(Schema.mutable(Schema.Array(PiNestedToolCallRecord))),
  /** False when calls were dropped, arguments omitted, or calls had not finished. */
  complete: Schema.mutableKey(Schema.Boolean)
})
export type PiNestedToolCalls = typeof PiNestedToolCalls.Type

export const PiMessage = Schema.Struct({
  /** "system": Pi 1.0 persists the system prompt as a leading transcript entry; it maps to no event. */
  role: Schema.mutableKey(Schema.Literals(["user", "assistant", "toolResult", "system"])),
  content: Schema.mutableKey(Schema.mutable(Schema.Array(PiContentBlock))),
  timestamp: Schema.mutableKey(Schema.Number),
  usage: Schema.mutableKey(Schema.optionalKey(Schema.Struct({ input: Schema.mutableKey(Schema.Number), output: Schema.mutableKey(Schema.Number), cacheRead: Schema.mutableKey(Schema.Number), cacheWrite: Schema.mutableKey(Schema.Number), totalTokens: Schema.mutableKey(Schema.Number), cost: Schema.mutableKey(Schema.optionalKey(Schema.Struct({ input: Schema.mutableKey(Schema.Number), output: Schema.mutableKey(Schema.Number), cacheRead: Schema.mutableKey(Schema.Number), cacheWrite: Schema.mutableKey(Schema.Number), total: Schema.mutableKey(Schema.Number) }))) }))),
  api: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  provider: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  model: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  stopReason: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  responseId: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  toolCallId: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  toolName: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  isError: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)),
  details: Schema.mutableKey(Schema.optionalKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)))),
  /** toolResult only: the calls this tool made to other tools. */
  nestedCalls: Schema.mutableKey(Schema.optionalKey(PiNestedToolCalls))
})
export type PiMessage = typeof PiMessage.Type

export const PiSessionEvent = Schema.Struct({
  type: Schema.mutableKey(Schema.Literal("session")),
  version: Schema.mutableKey(Schema.Number),
  id: Schema.mutableKey(Schema.String),
  timestamp: Schema.mutableKey(Schema.String),
  cwd: Schema.mutableKey(Schema.String)
})
export type PiSessionEvent = typeof PiSessionEvent.Type

export const PiMessageEvent = Schema.Struct({
  type: Schema.mutableKey(Schema.Literal("message")),
  id: Schema.mutableKey(Schema.String),
  parentId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  timestamp: Schema.mutableKey(Schema.String),
  message: Schema.mutableKey(PiMessage)
})
export type PiMessageEvent = typeof PiMessageEvent.Type

export const PiModelChangeEvent = Schema.Struct({
  type: Schema.mutableKey(Schema.Literal("model_change")),
  id: Schema.mutableKey(Schema.String),
  parentId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  timestamp: Schema.mutableKey(Schema.String),
  provider: Schema.mutableKey(Schema.String),
  modelId: Schema.mutableKey(Schema.String)
})
export type PiModelChangeEvent = typeof PiModelChangeEvent.Type

export const PiThinkingLevelChangeEvent = Schema.Struct({
  type: Schema.mutableKey(Schema.Literal("thinking_level_change")),
  id: Schema.mutableKey(Schema.String),
  parentId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  timestamp: Schema.mutableKey(Schema.String),
  thinkingLevel: Schema.mutableKey(Schema.String)
})
export type PiThinkingLevelChangeEvent = typeof PiThinkingLevelChangeEvent.Type

export const PiCustomEvent = Schema.Struct({
  type: Schema.mutableKey(Schema.Literal("custom")),
  customType: Schema.mutableKey(Schema.String),
  data: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown))),
  id: Schema.mutableKey(Schema.String),
  parentId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  timestamp: Schema.mutableKey(Schema.String)
})
export type PiCustomEvent = typeof PiCustomEvent.Type

export const PiSessionInfoEvent = Schema.Struct({
  type: Schema.mutableKey(Schema.Literal("session_info")),
  id: Schema.mutableKey(Schema.String),
  parentId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  timestamp: Schema.mutableKey(Schema.String)
})
export type PiSessionInfoEvent = typeof PiSessionInfoEvent.Type

export const PiEvent = Schema.Union([PiSessionEvent, PiMessageEvent, PiModelChangeEvent, PiThinkingLevelChangeEvent, PiCustomEvent, PiSessionInfoEvent])
export type PiEvent = typeof PiEvent.Type

export const MapperContainerBindingMetadata = Schema.Struct({
  containerId: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  runId: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  slug: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  dir: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  customType: Schema.mutableKey(Schema.String),
  raw: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)))
})
export type MapperContainerBindingMetadata = typeof MapperContainerBindingMetadata.Type

export const MapperSubagentLinkMetadata = Schema.Struct({
  parentPiSessionId: Schema.mutableKey(Schema.String),
  childPiSessionId: Schema.mutableKey(Schema.String),
  toolCallId: Schema.mutableKey(Schema.String),
  agentType: Schema.mutableKey(Schema.String),
  description: Schema.mutableKey(Schema.String)
})
export type MapperSubagentLinkMetadata = typeof MapperSubagentLinkMetadata.Type

// TODO(port:S-STRUCT) MapperResult stays a TypeScript type: it uses the imported type TraceEvent.
export interface MapperResult {
  traceEvents: TraceEvent[];
  /** Non-fatal diagnostics raised while mapping (e.g. missing turn usage). */
  warnings?: string[];
  metadata?: {
    /** Container/run identity discovered from a binding-marker JSONL event. */
    containerBinding?: MapperContainerBindingMetadata;
    /** Pi session UUID from a session event. */
    piSessionUuid?: string;
    /** Parent-child sub-agent link data from a configured custom event. */
    subagentLink?: MapperSubagentLinkMetadata;
  };
}
