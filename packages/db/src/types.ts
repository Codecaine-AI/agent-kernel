import type {
  agentRuns,
  containers,
  piAgentSessions,
  promptRevisions,
  traceBlobs,
  traceEvents,
} from "./schema";

export type Container = typeof containers.$inferSelect;
export type NewContainer = typeof containers.$inferInsert;

export type TraceEventRow = typeof traceEvents.$inferSelect;
export type NewTraceEventRow = typeof traceEvents.$inferInsert;

export type PiAgentSession = typeof piAgentSessions.$inferSelect;
export type NewPiAgentSession = typeof piAgentSessions.$inferInsert;

export type AgentRun = typeof agentRuns.$inferSelect;
export type NewAgentRun = typeof agentRuns.$inferInsert;

export type PromptRevision = typeof promptRevisions.$inferSelect;
export type NewPromptRevision = typeof promptRevisions.$inferInsert;

export type TraceBlob = typeof traceBlobs.$inferSelect;
export type NewTraceBlob = typeof traceBlobs.$inferInsert;

// TODO(port:S-ALIAS) TraceBlobInput stays a TypeScript type: it uses NewTraceBlob, which stays a TypeScript type.
/** One blob to store through the transaction-local write path (content-addressed by `hash`). */
export type TraceBlobInput = NewTraceBlob;
