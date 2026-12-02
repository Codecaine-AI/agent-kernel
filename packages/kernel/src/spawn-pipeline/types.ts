import type { RuntimeState } from "../context";
import { Schema } from "effect"

export const VariableDeclaration = Schema.Struct({
  default: Schema.mutableKey(Schema.optionalKey(Schema.Unknown)),
  description: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  /** Documentation flag only: a variable is optional unless `required`. */
  optional: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)),
  /**
	 * Enforced at spawn: with no caller value and no `default`, resolution
	 * throws AgentVariableError("MISSING_REQUIRED_VARIABLES").
	 */
  required: Schema.mutableKey(Schema.optionalKey(Schema.Boolean))
})
export type VariableDeclaration = typeof VariableDeclaration.Type

export const DomainRule = Schema.Struct({
  path: Schema.mutableKey(Schema.String),
  read: Schema.mutableKey(Schema.Boolean),
  upsert: Schema.mutableKey(Schema.Boolean),
  delete: Schema.mutableKey(Schema.Boolean)
})
export type DomainRule = typeof DomainRule.Type

/**
 * Runtime agent configuration resolved from the agent.json manifest (D76).
 * `tools` is the fully expanded allowlist: manifest coreTools + expanded
 * toolProfiles + harvested private tool names.
 */
export const AgentConfig = Schema.Struct({
  name: Schema.mutableKey(Schema.String),
  description: Schema.mutableKey(Schema.String),
  model: Schema.mutableKey(Schema.String),
  tools: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))),
  disallowedTools: Schema.mutableKey(Schema.optionalKey(Schema.mutable(Schema.Array(Schema.String)))),
  extensions: Schema.mutableKey(Schema.optionalKey(Schema.Union([Schema.Literal(true), Schema.mutable(Schema.Array(Schema.String)), Schema.Literal(false)]))),
  /**
	 * Spawner tool name → declared agent-name allowlist (D77). Harvested from
	 * the tools.ts sidecar at boot; the emitter uses it to mark spawner tool
	 * calls in traces (`toolKind: "spawner"`).
	 */
  spawnerTools: Schema.mutableKey(Schema.optionalKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String)))))),
  variables: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(VariableDeclaration))),
  maxTurns: Schema.mutableKey(Schema.optionalKey(Schema.Number)),
  runInBackground: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)),
  thinking: Schema.mutableKey(Schema.optionalKey(Schema.String))
})
export type AgentConfig = typeof AgentConfig.Type

export const ParsedAgent = Schema.Struct({
  config: Schema.mutableKey(AgentConfig),
  body: Schema.mutableKey(Schema.String),
  /**
	 * Content address ("pk1-<sha256>") of the canonical prompt.json the body
	 * was rendered from. Stamped onto pi_agent_sessions.prompt_hash at
	 * session creation (D72).
	 */
  promptHash: Schema.mutableKey(Schema.optionalKey(Schema.String))
})
export type ParsedAgent = typeof ParsedAgent.Type

export const PiToolResultBlock = Schema.Union([Schema.Struct({ type: Schema.mutableKey(Schema.Literal("text")), text: Schema.mutableKey(Schema.String) }), Schema.Struct({ type: Schema.mutableKey(Schema.Literal("image")), data: Schema.mutableKey(Schema.String), mimeType: Schema.mutableKey(Schema.String) })])
export type PiToolResultBlock = typeof PiToolResultBlock.Type

export const ResumeToolResultInput = Schema.Struct({
  toolUseId: Schema.mutableKey(Schema.String),
  toolName: Schema.mutableKey(Schema.String),
  content: Schema.mutableKey(Schema.String),
  contentBlocks: Schema.mutableKey(Schema.optionalKey(Schema.mutable(Schema.Array(PiToolResultBlock))))
})
export type ResumeToolResultInput = typeof ResumeToolResultInput.Type

export interface KernelSpawnRuntimeOptions {
	signal?: AbortSignal;
	resumeFromToolResult?: ResumeToolResultInput;
	resumeTriggerCustomType?: string;
	onToolActivity?: (activity: { type: "start" | "end"; toolName: string }) => void;
	onTextDelta?: (delta: string) => void;
	onTurnEnd?: (turnCount: number) => void;
}

export interface KernelSpawnResult<TSession> {
	responseText: string;
	session: TSession;
	aborted: boolean;
}

export interface KernelAgentSessionLike {
	messages: any[];
	prompt(prompt: string): Promise<unknown>;
	sendCustomMessage(
		message: { customType: string; content: string; display: boolean },
		opts: { triggerTurn: true },
	): Promise<unknown>;
	subscribe(listener: (event: KernelAgentSessionEventLike) => void): () => void;
	steer(message: string): Promise<unknown>;
	abort(): void;
}

// TODO(port:S-ALIAS) KernelAgentSessionEventLike stays a TypeScript type: it mixes an index signature with named keys.
export type KernelAgentSessionEventLike =
	| { type: "turn_end" }
	| { type: "message_start" }
	| {
			type: "message_update";
			assistantMessageEvent: { type: "text_delta"; delta: string };
	  }
	| { type: "tool_execution_start"; toolName: string }
	| { type: "tool_execution_end"; toolName: string }
	| { type: string; [key: string]: unknown };

export const KernelSessionEntryLike = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  type: Schema.mutableKey(Schema.String),
  message: Schema.mutableKey(Schema.optionalKey(Schema.Any))
})
export type KernelSessionEntryLike = typeof KernelSessionEntryLike.Type

export interface KernelSessionManagerLike {
	getEntries(): KernelSessionEntryLike[];
	getBranch(): KernelSessionEntryLike[];
	branch(entryId: string): unknown;
	appendMessage(message: any): unknown;
}

// TODO(port:S-ALIAS) KernelRuntimeState stays a TypeScript type: it uses the imported type RuntimeState.
export type KernelRuntimeState = RuntimeState;
