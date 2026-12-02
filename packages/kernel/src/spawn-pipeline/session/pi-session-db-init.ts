import {
	createAgentRun,
	upsertPiAgentSession,
	type KernelDatabase,
	type RunTrigger,
} from "@codecaine-ai/agent-kernel-db";
import { Schema } from "effect"

// TODO(port:S-STRUCT) SetupPiSessionAndRunArgs stays a TypeScript type: it uses the imported type RunTrigger.
export interface SetupPiSessionAndRunArgs {
	piSessionUuid: string;
	/** Primary grouping identity — required on both the session and run rows. */
	containerId: string;
	/** Pipeline-minted run id (known before the run opens). */
	runId: string;
	agentName: string;
	/** What opened the run: operator | parent-tool | steer | resume | system. */
	trigger: RunTrigger;
	model?: string | undefined;
	/**
	 * Prompt revision ("pk1-<sha256>") frozen at Pi session creation. All runs
	 * in a session share this hash (D72 — revisions bind to sessions).
	 */
	promptHash?: string | undefined;
	parentPiSessionUuid?: string | undefined;
	parentRunId?: string | undefined;
	phase?: string | undefined;
	displayLabel?: string | undefined;
	parentToolUseId?: string | undefined;
	/** The user_message event that opened the run, when the pipeline emitted it. */
	inboundEventId?: string;
}

export const SetupPiSessionAndRunResult = Schema.Struct({
  runId: Schema.mutableKey(Schema.String)
})
export type SetupPiSessionAndRunResult = typeof SetupPiSessionAndRunResult.Type

// TODO(port:A-FN): setupPiSessionAndRun: convertible: no await or throw in try, no runner in reach, no returned Promise
/**
 * Pre-insert the session + run rows before the agent starts working, so every
 * event the run emits already resolves (doctor invariants 2 and 7).
 */
export async function setupPiSessionAndRun(
	db: KernelDatabase,
	args: SetupPiSessionAndRunArgs,
): Promise<SetupPiSessionAndRunResult> {
	const now = new Date().toISOString();
	await upsertPiAgentSession(db, {
		id: args.piSessionUuid,
		containerId: args.containerId,
		agentName: args.agentName,
		status: "active",
		model: args.model,
		promptHash: args.promptHash,
		createdAt: now,
		parentSessionId: args.parentPiSessionUuid,
		parentToolUseId: args.parentToolUseId,
		phase: args.phase,
		displayLabel: args.displayLabel,
	});
	await createAgentRun(db, {
		id: args.runId,
		piSessionId: args.piSessionUuid,
		containerId: args.containerId,
		agentName: args.agentName,
		trigger: args.trigger,
		status: "running",
		startedAt: now,
		parentRunId: args.parentRunId,
		parentToolUseId: args.parentToolUseId,
		inboundEventId: args.inboundEventId,
		phase: args.phase,
		displayLabel: args.displayLabel,
	});
	return { runId: args.runId };
}
