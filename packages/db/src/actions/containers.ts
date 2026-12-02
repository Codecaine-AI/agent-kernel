import {
  TRACE_TAGS,
  type TraceTagName,
  type TraceTags,
} from "@codecaine-ai/agent-kernel-protocol";
import { asc, eq } from "drizzle-orm";
import type { KernelDatabase } from "../client";
import { containerSelection } from "../read-compat";
import { containers, type ContainerStatus } from "../schema/containers";
import type { Container } from "../types";
import { invariant } from "../lib/invariant";

// TODO(port:S-STRUCT) UpsertContainerInput stays a TypeScript type: it uses the imported type ContainerStatus.
export interface UpsertContainerInput {
  /**
   * Caller-derived deterministic id (the kernel derives
   * uuidv5(kernelNamespace(kernelId), `${kind}\n${key.join("\n")}`)).
   * On conflict with an existing (kernelId, kind, appKey) row, the existing
   * row's id wins — the same identity always resolves to the same container.
   */
  id: string;
  kernelId: string;
  kind: string;
  appKey: string[];
  label?: string | undefined;
  status?: ContainerStatus;
  parentContainerId?: string | null | undefined;
  phase?: string | null | undefined;
  phaseVocabulary?: string[] | null | undefined;
  workingDir?: string | null | undefined;
  metadata?: Record<string, unknown> | null | undefined;
  createdAt?: string;
  startedAt?: string | null;
  endedAt?: string | null;
  /**
   * Written to the 6 tag columns, never to metadata. A tag the object omits
   * is written as NULL. Without traceTags, the stored tags stay.
   */
  traceTags?: TraceTags | undefined;
}

function traceTagColumns(tags: TraceTags): Record<TraceTagName, string | null> {
  return Object.fromEntries(
    TRACE_TAGS.map(({ tag }) => [tag, tags[tag] ?? null]),
  ) as Record<TraceTagName, string | null>;
}

// TODO(port:A-FN): upsertContainer: convertible: no await or throw in try, no runner in reach, no returned Promise
/**
 * Idempotent container upsert keyed by (kernel_id, kind, app_key).
 * Identity columns and created_at are never updated on conflict; descriptive
 * fields are refreshed when provided.
 */
export async function upsertContainer(
  db: KernelDatabase,
  input: UpsertContainerInput,
): Promise<Container> {
  const tagColumns = input.traceTags && traceTagColumns(input.traceTags);
  const set = {
    ...(input.label !== undefined && { label: input.label }),
    ...(input.status !== undefined && { status: input.status }),
    ...(input.parentContainerId !== undefined && {
      parentContainerId: input.parentContainerId,
    }),
    ...(input.phase !== undefined && { phase: input.phase }),
    ...(input.phaseVocabulary !== undefined && {
      phaseVocabulary: input.phaseVocabulary,
    }),
    ...(input.workingDir !== undefined && { workingDir: input.workingDir }),
    ...(input.metadata !== undefined && { metadata: input.metadata }),
    ...(input.startedAt !== undefined && { startedAt: input.startedAt }),
    ...(input.endedAt !== undefined && { endedAt: input.endedAt }),
    ...tagColumns,
  };

  const [row] = await db
    .insert(containers)
    .values({
      id: input.id,
      kernelId: input.kernelId,
      kind: input.kind,
      appKey: input.appKey,
      label: input.label,
      status: input.status,
      parentContainerId: input.parentContainerId,
      phase: input.phase,
      phaseVocabulary: input.phaseVocabulary,
      workingDir: input.workingDir,
      metadata: input.metadata,
      createdAt: input.createdAt ?? new Date().toISOString(),
      startedAt: input.startedAt,
      endedAt: input.endedAt,
      ...tagColumns,
    })
    .onConflictDoUpdate({
      target: [containers.kernelId, containers.kind, containers.appKey],
      // DO UPDATE requires a non-empty set; kind = kind is a no-op refresh.
      set: Object.keys(set).length > 0 ? set : { kind: input.kind },
    })
    .returning();
  invariant(row, "an insert with returning() gives back the container row");
  return row;
}

// TODO(port:A-FN): updateContainerStatus: convertible: no await or throw in try, no runner in reach, no returned Promise
export async function updateContainerStatus(
  db: KernelDatabase,
  containerId: string,
  status: ContainerStatus,
  opts?: {
    phase?: string;
    startedAt?: string;
    endedAt?: string;
    metadata?: Record<string, unknown>;
  },
): Promise<Container | undefined> {
  const [row] = await db
    .update(containers)
    .set({
      status,
      ...(opts?.phase !== undefined && { phase: opts.phase }),
      ...(opts?.startedAt !== undefined && { startedAt: opts.startedAt }),
      ...(opts?.endedAt !== undefined && { endedAt: opts.endedAt }),
      ...(opts?.metadata !== undefined && { metadata: opts.metadata }),
    })
    .where(eq(containers.id, containerId))
    .returning();
  invariant(row, "an insert with returning() gives back the container row");
  return row;
}

// TODO(port:A-FN): getContainer: convertible: no await or throw in try, no runner in reach, no returned Promise
export async function getContainer(
  db: KernelDatabase,
  containerId: string,
): Promise<Container | undefined> {
  const [row] = await db
    .select(containerSelection(db))
    .from(containers)
    .where(eq(containers.id, containerId))
    .limit(1);
  return row;
}

// TODO(port:A-FN): listChildContainers: it returns `db .select(containerSelection(db)) .from(cont...`, which may be a Promise
export async function listChildContainers(
  db: KernelDatabase,
  parentContainerId: string,
): Promise<Container[]> {
  return db
    .select(containerSelection(db))
    .from(containers)
    .where(eq(containers.parentContainerId, parentContainerId))
    .orderBy(asc(containers.createdAt));
}

// TODO(port:A-FN): listContainersForKernel: it returns `db .select(containerSelection(db)) .from(cont...`, which may be a Promise
export async function listContainersForKernel(
  db: KernelDatabase,
  kernelId: string,
): Promise<Container[]> {
  return db
    .select(containerSelection(db))
    .from(containers)
    .where(eq(containers.kernelId, kernelId))
    .orderBy(asc(containers.createdAt));
}
