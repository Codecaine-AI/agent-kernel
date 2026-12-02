import type { RunTrigger } from "@codecaine-ai/agent-kernel-db";
import type { TraceEvent } from "@codecaine-ai/agent-kernel-protocol";
import { Schema } from "effect"

export interface KernelAgentSession {
	messages: any[];
	steer(message: string): Promise<unknown>;
	dispose?: () => void;
	sessionId?: string;
}

export interface KernelExtensionAPI {
	appendEntry(customType: string, payload: Record<string, unknown>): unknown;
}

export interface KernelExtensionContext {
	cwd?: string;
	sessionManager: {
		getSessionId(): string | undefined;
	};
}

export const SubagentType = Schema.String
export type SubagentType = typeof SubagentType.Type

// TODO(port:S-STRUCT) AgentRecord stays a TypeScript type: it uses KernelAgentSession, which stays a TypeScript type.
export interface AgentRecord {
	id: string;
	type: SubagentType;
	description: string;
	status: "queued" | "running" | "completed" | "aborted" | "stopped" | "error";
	result?: string;
	error?: string;
	toolUses: number;
	startedAt: number;
	completedAt?: number;
	session?: KernelAgentSession;
	abortController?: AbortController;
	promise?: Promise<string>;
	toolCallId?: string;
	resultConsumed?: boolean;
	notificationTimeout?: ReturnType<typeof setTimeout>;
	pendingSteers?: string[] | undefined;
	isBackground?: boolean | undefined;
	/** The container of the run that started the agent, known from spawn time, even while queued. */
	containerId?: string;
	/** Trace identity of the spawned run, once the pipeline reports it. */
	traceIds?: { containerId: string; runId: string; piSessionUuid?: string };
}

export type OnAgentComplete = (record: AgentRecord) => void;
export type OnAgentStart = (record: AgentRecord) => void;

export interface SpawnOptions {
	description: string;
	workingDir?: string;
	isBackground?: boolean;
	toolCallId?: string;
	parentPi?: KernelExtensionAPI;
	parentRunId?: string;
	/** Primary grouping identity; inherited from the parent run context when omitted. */
	containerId?: string;
	/** What opened the run — subagent spawns default to "parent-tool". */
	trigger?: RunTrigger;
	/** Session working directory for Pi session storage. */
	sessionDir?: string;
	piSessionsDir?: string;
	phase?: string;
	displayLabel?: string;
	variables?: Record<string, unknown>;
	parentPiSessionUuid?: string;
	signal?: AbortSignal;
	onToolActivity?: (toolName: string) => void;
	onTextDelta?: (delta: string) => void;
	onSessionCreated?: (session: KernelAgentSession) => void;
	onTurnEnd?: (turnCount: number) => void;
}

// TODO(port:S-STRUCT) NotificationDetails stays a TypeScript type: it refers to itself, and a recursive Schema needs Schema.suspend.
export interface NotificationDetails {
	id: string;
	description: string;
	status: string;
	toolUses: number;
	durationMs: number;
	error?: string;
	resultPreview: string;
	others?: NotificationDetails[];
}

export const EnvInfo = Schema.Struct({
  isGitRepo: Schema.mutableKey(Schema.Boolean),
  branch: Schema.mutableKey(Schema.String),
  platform: Schema.mutableKey(Schema.String)
})
export type EnvInfo = typeof EnvInfo.Type

export interface TraceWriterSink {
	submit(event: TraceEvent): void;
	/**
	 * Optional. Writes a nested tool end that may replace a stored row with
	 * the same event id: a `timing: "live"` event promotes an `"approximate"`
	 * one, never the reverse. Emitters call it when present and fall back to
	 * `submit`; a submit-only sink keeps working, but a late live end then
	 * cannot replace an approximate row already stored.
	 */
	submitPromotable?(event: TraceEvent): void;
}
