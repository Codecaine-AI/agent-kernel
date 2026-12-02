import type { RunContext, RunStateManagerLike, RunTrigger } from "../../run-context";
import type { TraceWriterSink } from "../../subagents/types";

// TODO(port:S-STRUCT) BuildRunContextOptions stays a TypeScript type: it uses the imported type RunTrigger.
export interface BuildRunContextOptions {
	containerId: string;
	trigger: RunTrigger;
	traceWriter?: TraceWriterSink | undefined;
	parentRunId?: string | undefined;
	sessionDir?: string | undefined;
	piSessionsDir?: string | undefined;
	phase?: string | undefined;
	userId?: string | undefined;
	traceTags?: RunContext["traceTags"];
}

export function buildRunContext(
	name: string,
	opts: BuildRunContextOptions,
	workingDir: string,
	stateManager: RunStateManagerLike | null,
	runId: string,
	piSessionUuid?: string,
): RunContext | null {
	if (!opts.traceWriter) return null;
	return {
		containerId: opts.containerId,
		runId,
		trigger: opts.trigger,
		parentRunId: opts.parentRunId,
		agentName: name,
		traceWriter: opts.traceWriter,
		sessionDir: opts.sessionDir,
		piSessionsDir: opts.piSessionsDir,
		workingDir,
		stateManager,
		piSessionUuid,
		userId: opts.userId,
		phase: opts.phase,
		traceTags: opts.traceTags,
	};
}
