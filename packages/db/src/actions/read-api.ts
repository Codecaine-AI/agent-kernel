/**
 * Read API helpers — container-first. All reads are keyed by containerId;
 * there is no app-session identity in this package.
 */
import { and, asc, count, desc, eq, exists, gt, inArray, max, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/sqlite-core";

import type { KernelDatabase } from "../client";
import { containerSelection, piAgentSessionSelection } from "../read-compat";
import { agentRuns } from "../schema/agent-runs";
import { containers } from "../schema/containers";
import { piAgentSessions } from "../schema/pi-agent-sessions";
import { traceEvents } from "../schema/trace-events";
import { runImmediateTransaction } from "./tx-local";
import { containerTagColumns } from "../upgrade";
import type {
  AgentRun,
  Container,
  PiAgentSession,
  TraceEventRow,
} from "../types";
import { Schema } from "effect"

// Port note: these actions stay async. Each awaits one drizzle query and has no failure of its own.

export const KernelTraceReadOptions = Schema.Struct({
  after: Schema.mutableKey(Schema.optional(Schema.NullOr(Schema.String))),
  limit: Schema.mutableKey(Schema.optional(Schema.Number)),
  maxContainers: Schema.mutableKey(Schema.optional(Schema.Number))
})
export type KernelTraceReadOptions = typeof KernelTraceReadOptions.Type

/**
 * `kind` is optional here so callers that build rows by hand (fixtures in
 * linked consumers) keep compiling; reads always fill it, and a missing
 * value means "pi".
 */
export interface PiAgentSessionWithEventCount
  extends Omit<PiAgentSession, "kind"> {
  kind?: PiAgentSession["kind"];
  eventCount: number;
}

export interface KernelTraceReadRows {
  rootContainer: Container;
  containers: Container[];
  piSessions: PiAgentSessionWithEventCount[];
  agentRuns: AgentRun[];
  events: TraceEventRow[];
}

export interface KernelTraceReadResult extends KernelTraceReadRows {
  /** Latest event in the subtree, independent of the requested page. */
  latestEventAt: string | null;
}

export const KernelTraceDeleteResult = Schema.Struct({
  containerIds: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))),
  piSessionIds: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))),
  deleted: Schema.mutableKey(Schema.Struct({ traceEvents: Schema.mutableKey(Schema.Number), agentRuns: Schema.mutableKey(Schema.Number), piAgentSessions: Schema.mutableKey(Schema.Number), containers: Schema.mutableKey(Schema.Number) }))
})
export type KernelTraceDeleteResult = typeof KernelTraceDeleteResult.Type

/** How many containers a subtree read walks when the caller sets no limit. */
const DEFAULT_TREE_CONTAINERS = 500;

function clampLimit(limit: number | undefined, fallback: number, max: number): number {
  if (limit === undefined || !Number.isFinite(limit)) return fallback;
  return Math.max(1, Math.min(Math.floor(limit), max));
}

export interface SessionContainerStatsRow {
	container: Container;
	piSessionCount: number;
	eventCount: number;
	latestEventAt: string | null;
}

export const ListSessionContainersOptions = Schema.Struct({
  /** Scope to one kernel's containers. */
  kernelId: Schema.mutableKey(Schema.optional(Schema.String)),
  /**
	 * Container kind to list. Defaults to "session" when no engine or runId
	 * filter is given. With one of them, every kind matches.
	 */
  kind: Schema.mutableKey(Schema.optional(Schema.String)),
  /** The `engine` trace tag. */
  engine: Schema.mutableKey(Schema.optional(Schema.String)),
  /** The `run_id` trace tag (the engine's own run id). */
  runId: Schema.mutableKey(Schema.optional(Schema.String)),
  limit: Schema.mutableKey(Schema.optional(Schema.Number))
})
export type ListSessionContainersOptions = typeof ListSessionContainersOptions.Type

/**
 * Containers of kind "session", or the containers that match the given
 * kind and trace tag filters (newest first), with per-container pi session
 * and event counts and the latest event timestamp in each container's
 * detail subtree.
 */
export async function listSessionContainersWithStats(
	db: KernelDatabase,
	opts: ListSessionContainersOptions = {},
): Promise<SessionContainerStatsRow[]> {
	const limit = clampLimit(opts.limit, 100, 500);
	const tagFilters = [
		["engine", opts.engine],
		["run_id", opts.runId],
	] as const;
	const filtersByTag = tagFilters.some(([, value]) => value);
	const kind = opts.kind ?? (filtersByTag ? undefined : "session");
	const conditions: SQL[] = [];
	if (kind) conditions.push(eq(containers.kind, kind));
	if (opts.kernelId) conditions.push(eq(containers.kernelId, opts.kernelId));
	if (filtersByTag) {
		// A database without the tag columns has no tagged containers.
		const present = containerTagColumns(db);
		for (const [tag, value] of tagFilters) {
			if (!value) continue;
			if (!present.has(tag)) return [];
			conditions.push(eq(containers[tag], value));
		}
	}

	const child = alias(containers, "child");
	const rows = await db
		.select({
			...containerSelection(db),
			hasChildren: exists(
				db
					.select({ id: child.id })
					.from(child)
					.where(eq(child.parentContainerId, containers.id)),
			).mapWith(Boolean),
		})
		.from(containers)
		.where(and(...conditions))
		.orderBy(desc(containers.createdAt))
		.limit(limit);
	if (rows.length === 0) return [];

	const containerIds = rows.map((row) => row.id);
	const piCounts = await db
		.select({ containerId: piAgentSessions.containerId, count: count() })
		.from(piAgentSessions)
		.where(inArray(piAgentSessions.containerId, containerIds))
		.groupBy(piAgentSessions.containerId);
	const eventStats = await db
		.select({
			containerId: traceEvents.containerId,
			count: count(),
			latestEventAt: max(traceEvents.timestamp),
		})
		.from(traceEvents)
		.where(inArray(traceEvents.containerId, containerIds))
		.groupBy(traceEvents.containerId);

	const piCountByContainer = new Map(
		piCounts.map((row) => [row.containerId, Number(row.count ?? 0)]),
	);
	const eventStatsByContainer = new Map(
		eventStats.map((row) => [
			row.containerId,
			{ count: Number(row.count ?? 0), latestEventAt: row.latestEventAt ?? null },
		]),
	);

	const treeLatest = readTreeLatestEventAt(
		db,
		rows.filter((row) => row.hasChildren).map((row) => row.id),
	);

	return rows.map(({ hasChildren, ...container }) => {
		const stats = eventStatsByContainer.get(container.id);
		const latestEventAt = hasChildren
			? treeLatest.get(container.id) ?? null
			: stats?.latestEventAt ?? null;
		return {
			container,
			piSessionCount: piCountByContainer.get(container.id) ?? 0,
			eventCount: stats?.count ?? 0,
			latestEventAt,
		};
	});
}

/** Breadth-first walk of a container subtree, root first. */
export async function listContainerTree(
  db: KernelDatabase,
  rootContainerId: string,
  opts: { maxContainers?: number | undefined } = {},
): Promise<Container[]> {
  return readContainerTree(db, rootContainerId, opts.maxContainers);
}

function readContainerTree(
  db: KernelDatabase,
  rootContainerId: string,
  limit?: number,
): Container[] {
  const maxContainers = clampLimit(limit, DEFAULT_TREE_CONTAINERS, 5000);
  const selection = containerSelection(db);
  const root = db
    .select(selection)
    .from(containers)
    .where(eq(containers.id, rootContainerId))
    .limit(1)
    .get();

  if (!root) return [];

  const rows: Container[] = [root];
  const seen = new Set<string>([root.id]);
  let frontier = [root.id];

  while (frontier.length > 0 && rows.length < maxContainers) {
    const remaining = maxContainers - rows.length;
    const children = db
      .select(selection)
      .from(containers)
      .where(inArray(containers.parentContainerId, frontier))
      .orderBy(asc(containers.createdAt))
      .limit(remaining)
      .all();

    frontier = [];
    for (const child of children) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      rows.push(child);
      frontier.push(child.id);
    }
  }

  return rows;
}

function readLatestEventAt(db: KernelDatabase, containerIds: string[]): string | null {
  const row = db
    .select({ latestEventAt: max(traceEvents.timestamp) })
    .from(traceEvents)
    .where(inArray(traceEvents.containerId, containerIds))
    .get();
  return row?.latestEventAt ?? null;
}

/**
 * The latest event timestamp in the subtree of each root, in one statement.
 * The walk of one root stops one row past the default tree limit. Only a
 * subtree over that limit goes through readContainerTree, which decides
 * which containers count.
 */
function readTreeLatestEventAt(
  db: KernelDatabase,
  rootIds: string[],
): Map<string, string | null> {
  if (rootIds.length === 0) return new Map();
  const rows = db.all<{ id: string; stats: string }>(sql`
    SELECT root.id AS id, (
      WITH RECURSIVE tree(id) AS (
        SELECT root.id
        UNION
        SELECT child.id FROM tree
        JOIN containers AS child ON child.parent_container_id = tree.id
        LIMIT ${DEFAULT_TREE_CONTAINERS + 1}
      )
      SELECT json_array(count(*), max((
        SELECT max(event.timestamp) FROM trace_events AS event
        WHERE event.container_id = tree.id
      ))) FROM tree
    ) AS stats
    FROM containers AS root
    WHERE ${inArray(sql`root.id`, rootIds)}`);
  return new Map(
    rows.map(({ id, stats }) => {
      const [size, latest] = JSON.parse(stats) as [number, string | null];
      return [
        id,
        size > DEFAULT_TREE_CONTAINERS
          ? readLatestEventAt(db, readContainerTree(db, id).map((row) => row.id))
          : latest,
      ];
    }),
  );
}

/**
 * Everything the viewer needs for one container subtree: the container rows,
 * their sessions (with event counts), runs, and events — keyed by containerId
 * only.
 */
export async function getKernelTraceReadRows(
  db: KernelDatabase,
  rootContainerId: string,
  opts: KernelTraceReadOptions = {},
): Promise<KernelTraceReadResult | undefined> {
  const containerRows = await listContainerTree(db, rootContainerId, {
    maxContainers: opts.maxContainers,
  });
  const rootContainer = containerRows[0];
  if (!rootContainer) return undefined;

  const containerIds = containerRows.map((container) => container.id);
  const limit = clampLimit(opts.limit, 5000, 10000);

  const piSessionRows: PiAgentSession[] = await db
    .select(piAgentSessionSelection(db))
    .from(piAgentSessions)
    .where(inArray(piAgentSessions.containerId, containerIds))
    .orderBy(asc(piAgentSessions.createdAt));

  const piSessionIds = piSessionRows.map((pi) => pi.id);
  const eventCountRows =
    piSessionIds.length > 0
      ? await db
          .select({
            piSessionId: traceEvents.piSessionId,
            eventCount: count(),
          })
          .from(traceEvents)
          .where(inArray(traceEvents.piSessionId, piSessionIds))
          .groupBy(traceEvents.piSessionId)
      : [];
  const eventCountsByPiSession = new Map<string, number>();
  for (const row of eventCountRows) {
    if (row.piSessionId) {
      eventCountsByPiSession.set(row.piSessionId, Number(row.eventCount ?? 0));
    }
  }
  const piSessions: PiAgentSessionWithEventCount[] = piSessionRows.map(
    (session) => ({
      ...session,
      eventCount: eventCountsByPiSession.get(session.id) ?? 0,
    }),
  );

  const runRows: AgentRun[] = await db
    .select()
    .from(agentRuns)
    .where(inArray(agentRuns.containerId, containerIds))
    .orderBy(asc(agentRuns.startedAt));

  const eventConditions: SQL[] = [
    inArray(traceEvents.containerId, containerIds),
  ];
  if (opts.after) eventConditions.push(gt(traceEvents.timestamp, opts.after));

  const eventRows: TraceEventRow[] = await db
    .select()
    .from(traceEvents)
    .where(and(...eventConditions))
    .orderBy(asc(traceEvents.timestamp), asc(traceEvents.eventId))
    .limit(limit);

  return {
    rootContainer,
    latestEventAt: readLatestEventAt(db, containerIds),
    containers: containerRows,
    piSessions,
    agentRuns: runRows,
    events: eventRows,
  };
}

/** Delete a container subtree and all rows hanging off it. */
export async function deleteKernelTraceRows(
  db: KernelDatabase,
  rootContainerId: string,
  opts: Pick<KernelTraceReadOptions, "maxContainers"> = {},
): Promise<KernelTraceDeleteResult | undefined> {
  const root = db
    .select({ id: containers.id })
    .from(containers)
    .where(eq(containers.id, rootContainerId))
    .get();
  if (!root) return undefined;

  // A concurrent writer can change the root or its descendants before we lock.
  return runImmediateTransaction(db, (tx) => {
    const containerRows = readContainerTree(tx, rootContainerId, opts.maxContainers);
    if (containerRows.length === 0) return undefined;

    const containerIds = containerRows.map((container) => container.id);
    const piSessionRows = tx
      .select({ id: piAgentSessions.id })
      .from(piAgentSessions)
      .where(inArray(piAgentSessions.containerId, containerIds))
      .all();
    const piSessionIds = piSessionRows.map((session) => session.id);

    const eventConditions: SQL[] = [
      inArray(traceEvents.containerId, containerIds),
    ];
    const deletedEvents = tx
      .delete(traceEvents)
      .where(and(...eventConditions))
      .returning({ eventId: traceEvents.eventId })
      .all();

    const deletedRuns = tx
      .delete(agentRuns)
      .where(inArray(agentRuns.containerId, containerIds))
      .returning({ id: agentRuns.id })
      .all();

    const deletedPiSessions =
      piSessionIds.length > 0
        ? tx
            .delete(piAgentSessions)
            .where(inArray(piAgentSessions.id, piSessionIds))
            .returning({ id: piAgentSessions.id })
            .all()
        : [];

    const deletedContainers: Array<{ id: string }> = [];
    for (const container of [...containerRows].reverse()) {
      const rows = tx
        .delete(containers)
        .where(eq(containers.id, container.id))
        .returning({ id: containers.id })
        .all();
      deletedContainers.push(...rows);
    }

    return {
      containerIds,
      piSessionIds,
      deleted: {
        traceEvents: deletedEvents.length,
        agentRuns: deletedRuns.length,
        piAgentSessions: deletedPiSessions.length,
        containers: deletedContainers.length,
      },
    };
  });
}
