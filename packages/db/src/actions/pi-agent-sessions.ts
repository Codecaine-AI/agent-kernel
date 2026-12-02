import { asc, eq } from "drizzle-orm";
import type { KernelDatabase } from "../client";
import { piAgentSessionSelection } from "../read-compat";
import { piAgentSessions, type SessionStatus } from "../schema/pi-agent-sessions";
import type { NewPiAgentSession, PiAgentSession } from "../types";
import { invariant } from "../lib/invariant";

// TODO(port:A-FN): upsertPiAgentSession: convertible: no await or throw in try, no runner in reach, no returned Promise
export async function upsertPiAgentSession(
  db: KernelDatabase,
  data: NewPiAgentSession,
): Promise<PiAgentSession> {
  const [row] = await db
    .insert(piAgentSessions)
    .values(data)
    .onConflictDoUpdate({
      target: piAgentSessions.id,
      set: {
        containerId: data.containerId,
        ...(data.parentSessionId !== undefined && {
          parentSessionId: data.parentSessionId,
        }),
        ...(data.parentToolUseId !== undefined && {
          parentToolUseId: data.parentToolUseId,
        }),
        ...(data.displayLabel !== undefined && { displayLabel: data.displayLabel }),
        ...(data.model !== undefined && { model: data.model }),
        ...(data.promptHash !== undefined && { promptHash: data.promptHash }),
        ...(data.status !== undefined && { status: data.status }),
        ...(data.phase !== undefined && { phase: data.phase }),
        ...(data.endedAt !== undefined && { endedAt: data.endedAt }),
        ...(data.kind !== undefined && { kind: data.kind }),
      },
    })
    .returning();
  invariant(row, "an insert with returning() gives back the pi agent session row");
  return row;
}

// TODO(port:A-FN): setParentSession: convertible: no await or throw in try, no runner in reach, no returned Promise
/** Link a child session to the parent session + tool call that spawned it. */
export async function setParentSession(
  db: KernelDatabase,
  childSessionId: string,
  parentSessionId: string,
  parentToolUseId?: string,
): Promise<PiAgentSession | undefined> {
  const [row] = await db
    .update(piAgentSessions)
    .set({
      parentSessionId,
      ...(parentToolUseId !== undefined && { parentToolUseId }),
    })
    .where(eq(piAgentSessions.id, childSessionId))
    .returning();
  invariant(row, "an insert with returning() gives back the pi agent session row");
  return row;
}

// TODO(port:A-FN): updatePiAgentSessionStatus: convertible: no await or throw in try, no runner in reach, no returned Promise
export async function updatePiAgentSessionStatus(
  db: KernelDatabase,
  piSessionId: string,
  status: SessionStatus,
  endedAt?: string,
): Promise<PiAgentSession | undefined> {
  const [row] = await db
    .update(piAgentSessions)
    .set({
      status,
      ...(endedAt !== undefined && { endedAt }),
    })
    .where(eq(piAgentSessions.id, piSessionId))
    .returning();
  invariant(row, "an insert with returning() gives back the pi agent session row");
  return row;
}

// TODO(port:A-FN): getPiAgentSession: convertible: no await or throw in try, no runner in reach, no returned Promise
export async function getPiAgentSession(
  db: KernelDatabase,
  piSessionId: string,
): Promise<PiAgentSession | undefined> {
  const [row] = await db
    .select(piAgentSessionSelection(db))
    .from(piAgentSessions)
    .where(eq(piAgentSessions.id, piSessionId))
    .limit(1);
  return row;
}

// TODO(port:A-FN): listPiAgentSessionsForContainer: it returns `db .select(piAgentSessionSelection(db)) .from...`, which may be a Promise
export async function listPiAgentSessionsForContainer(
  db: KernelDatabase,
  containerId: string,
): Promise<PiAgentSession[]> {
  return db
    .select(piAgentSessionSelection(db))
    .from(piAgentSessions)
    .where(eq(piAgentSessions.containerId, containerId))
    .orderBy(asc(piAgentSessions.createdAt));
}
