/**
 * Usage rollup write path (Phase 2) — dumb additive SQL increments.
 *
 * Turn usage lands on the run row as each pi_turn_end arrives; run totals are
 * folded into the session and container rows when the run closes. costEstimate
 * columns are nullable — increments treat NULL as 0 and only touch the column
 * when a delta is present, so rows with no cost data stay NULL.
 */
import { eq, sql } from "drizzle-orm";
import type { KernelDatabase } from "../client";
import { agentRuns } from "../schema/agent-runs";
import { containers } from "../schema/containers";
import { piAgentSessions } from "../schema/pi-agent-sessions";
import { Schema } from "effect"

export const UsageDelta = Schema.Struct({
  inputTokens: Schema.mutableKey(Schema.Number),
  outputTokens: Schema.mutableKey(Schema.Number),
  cacheReadTokens: Schema.mutableKey(Schema.Number),
  cacheWriteTokens: Schema.mutableKey(Schema.Number),
  costEstimate: Schema.mutableKey(Schema.optionalKey(Schema.Number))
})
export type UsageDelta = typeof UsageDelta.Type

// TODO(port:A-FN): updateRunUsage: convertible: no await or throw in try, no runner in reach, no returned Promise
/** Additively increment a run's usage rollup columns (one pi_turn_end). */
export async function updateRunUsage(
  db: KernelDatabase,
  runId: string,
  delta: UsageDelta,
): Promise<void> {
  await db
    .update(agentRuns)
    .set({
      usageInputTokens: sql`${agentRuns.usageInputTokens} + ${delta.inputTokens}`,
      usageOutputTokens: sql`${agentRuns.usageOutputTokens} + ${delta.outputTokens}`,
      usageCacheRead: sql`${agentRuns.usageCacheRead} + ${delta.cacheReadTokens}`,
      usageCacheWrite: sql`${agentRuns.usageCacheWrite} + ${delta.cacheWriteTokens}`,
      ...(delta.costEstimate !== undefined && {
        usageCostEstimate: sql`coalesce(${agentRuns.usageCostEstimate}, 0) + ${delta.costEstimate}`,
      }),
    })
    .where(eq(agentRuns.id, runId));
}

// TODO(port:A-FN): incrementSessionUsage: convertible: no await or throw in try, no runner in reach, no returned Promise
/**
 * Fold run totals into the session rollup. Sessions carry input/output
 * columns only (see pi_agent_sessions schema).
 */
export async function incrementSessionUsage(
  db: KernelDatabase,
  piSessionId: string,
  delta: { inputTokens: number; outputTokens: number },
): Promise<void> {
  await db
    .update(piAgentSessions)
    .set({
      usageInputTokens: sql`${piAgentSessions.usageInputTokens} + ${delta.inputTokens}`,
      usageOutputTokens: sql`${piAgentSessions.usageOutputTokens} + ${delta.outputTokens}`,
    })
    .where(eq(piAgentSessions.id, piSessionId));
}

// TODO(port:A-FN): incrementContainerUsage: convertible: no await or throw in try, no runner in reach, no returned Promise
/** Fold run totals into the container rollup. */
export async function incrementContainerUsage(
  db: KernelDatabase,
  containerId: string,
  delta: UsageDelta,
): Promise<void> {
  await db
    .update(containers)
    .set({
      usageInputTokens: sql`${containers.usageInputTokens} + ${delta.inputTokens}`,
      usageOutputTokens: sql`${containers.usageOutputTokens} + ${delta.outputTokens}`,
      usageCacheRead: sql`${containers.usageCacheRead} + ${delta.cacheReadTokens}`,
      usageCacheWrite: sql`${containers.usageCacheWrite} + ${delta.cacheWriteTokens}`,
      ...(delta.costEstimate !== undefined && {
        usageCostEstimate: sql`coalesce(${containers.usageCostEstimate}, 0) + ${delta.costEstimate}`,
      }),
    })
    .where(eq(containers.id, containerId));
}
