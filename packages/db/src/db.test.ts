import { afterEach, beforeEach, describe, expect, jest, test } from "bun:test";
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";

import { createUserMessageEvent } from "@codecaine-ai/agent-kernel-protocol";

import {
  createAgentRun,
  deleteKernelTraceRows,
  getAgentRun,
  getContainer,
  getKernelTraceReadRows,
  insertTraceEventsBatch,
  listContainerTree,
  listTraceEventsForContainer,
  upsertContainer,
  upsertPiAgentSession,
} from "./actions";
import { ensureKernelObservabilitySchema } from "./bootstrap";
import {
  kernelDatabasePath,
  openKernelDatabase,
  type KernelDatabaseHandle,
} from "./client";
import {
  kernelManifestPath,
  readKernelManifest,
  writeKernelManifest,
} from "./manifest";
import { RUN_STATUS, RUN_TRIGGER, SESSION_STATUS } from "./schema";

let dir: string;
let handle: KernelDatabaseHandle;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "agent-kernel-db-test-"));
  handle = openKernelDatabase({ path: kernelDatabasePath(dir) });
  await ensureKernelObservabilitySchema(handle.db);
});

afterEach(() => {
  handle.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("openKernelDatabase", () => {
  test("creates the .agent-kernel directory and enables WAL", () => {
    expect(handle.path).toBe(join(dir, ".agent-kernel", "trace.db"));
    const rows = handle.db.all<{ journal_mode: string }>("PRAGMA journal_mode;");
    expect(rows[0]?.journal_mode).toBe("wal");
  });
});

describe("trace session event counts", () => {
  test("bootstrap upgrades existing databases to indexed session counts", async () => {
    handle.db.run("DROP INDEX idx_events_pi_session");
    await ensureKernelObservabilitySchema(handle.db);
    await ensureKernelObservabilitySchema(handle.db);

    const plan = handle.db.all<{ detail: string }>(
      "EXPLAIN QUERY PLAN SELECT pi_session_id, count(*) FROM trace_events WHERE pi_session_id IN ('session-1', 'session-2') GROUP BY pi_session_id",
    );
    expect(plan.some((row) => row.detail.includes("USING COVERING INDEX idx_events_pi_session"))).toBe(true);
    expect(plan.some((row) => row.detail.includes("SCAN trace_events"))).toBe(false);
  });
});

describe("container upsert determinism", () => {
  test("same (kernelId, kind, appKey) resolves to the same row", async () => {
    const first = await upsertContainer(handle.db, {
      id: "candidate-id-1",
      kernelId: "kern-1",
      kind: "session",
      appKey: ["req-42"],
      label: "Request 42",
    });
    const second = await upsertContainer(handle.db, {
      id: "candidate-id-2", // different candidate id, same identity
      kernelId: "kern-1",
      kind: "session",
      appKey: ["req-42"],
      label: "Request 42 (updated)",
      phase: "build",
    });

    expect(second.id).toBe(first.id);
    expect(second.label).toBe("Request 42 (updated)");
    expect(second.phase).toBe("build");
    expect(second.createdAt).toBe(first.createdAt);

    const tree = await listContainerTree(handle.db, first.id);
    expect(tree).toHaveLength(1);
  });

  test("different kind or key creates distinct rows", async () => {
    const a = await upsertContainer(handle.db, {
      id: "id-a",
      kernelId: "kern-1",
      kind: "session",
      appKey: ["req-1"],
    });
    const b = await upsertContainer(handle.db, {
      id: "id-b",
      kernelId: "kern-1",
      kind: "worker",
      appKey: ["req-1"],
    });
    const c = await upsertContainer(handle.db, {
      id: "id-c",
      kernelId: "kern-1",
      kind: "session",
      appKey: ["req-2"],
    });
    expect(new Set([a.id, b.id, c.id]).size).toBe(3);
  });

  test("child containers link into a tree", async () => {
    const root = await upsertContainer(handle.db, {
      id: "root",
      kernelId: "kern-1",
      kind: "session",
      appKey: ["req-1"],
    });
    await upsertContainer(handle.db, {
      id: "child",
      kernelId: "kern-1",
      kind: "worker",
      appKey: ["req-1", "worker-1"],
      parentContainerId: root.id,
    });

    const tree = await listContainerTree(handle.db, root.id);
    expect(tree.map((c) => c.id)).toEqual(["root", "child"]);
  });
});

describe("idempotent event insert", () => {
  test("replaying a batch never duplicates rows", async () => {
    await upsertContainer(handle.db, {
      id: "c1",
      kernelId: "kern-1",
      kind: "session",
      appKey: ["req-1"],
    });

    const events = [
      createUserMessageEvent({ containerId: "c1", runId: "r1" }, "hello", "build"),
      createUserMessageEvent({ containerId: "c1", runId: "r1" }, "again", "build"),
    ];

    const firstInsert = await insertTraceEventsBatch(handle.db, events);
    expect(firstInsert).toBe(2);

    const secondInsert = await insertTraceEventsBatch(handle.db, events);
    expect(secondInsert).toBe(0);

    const rows = await listTraceEventsForContainer(handle.db, "c1");
    expect(rows).toHaveLength(2);
    expect(rows[0]?.runId).toBe("r1");
    expect(rows[0]?.userId).toBeNull();
  });
});

describe("manifest read/write", () => {
  test("round-trips a v2 manifest through .agent-kernel/kernel.json", async () => {
    const kernelRoot = join(dir, ".agent-kernel");
    const catalogRoot = join(dir, "src", "agent-catalog");
    const written = await writeKernelManifest(dir, {
      manifestVersion: 2,
      kernelId: "kern-1",
      displayName: "Test Kernel",
      piSessionsDir: join(dir, "pi-sessions"),
      kernelRoot,
      dbPath: kernelDatabasePath(dir),
      catalogRoots: [catalogRoot],
      readApiBaseUrl: "http://127.0.0.1:8788",
      viewerBaseUrl: "http://localhost:4000",
    });
    expect(written).toBe(kernelManifestPath(dir));

    const manifest = await readKernelManifest(dir);
    expect(manifest).toEqual({
      manifestVersion: 2,
      kernelId: "kern-1",
      displayName: "Test Kernel",
      piSessionsDir: join(dir, "pi-sessions"),
      kernelRoot,
      dbPath: kernelDatabasePath(dir),
      catalogRoots: [catalogRoot],
      readApiBaseUrl: "http://127.0.0.1:8788",
      viewerBaseUrl: "http://localhost:4000",
    });
  });

  test("reads a v1 manifest with v2 fields left undefined", async () => {
    writeFileSync(
      kernelManifestPath(dir),
      `${JSON.stringify({
        kernelId: "legacy-kernel",
        displayName: "Legacy Kernel",
        piSessionsDir: join(dir, "legacy-pi-sessions"),
        viewerBaseUrl: "http://localhost:3999",
      })}\n`,
      "utf-8",
    );

    const manifest = await readKernelManifest(dir);
    expect(manifest?.kernelId).toBe("legacy-kernel");
    expect(manifest?.manifestVersion).toBeUndefined();
    expect(manifest?.kernelRoot).toBeUndefined();
    expect(manifest?.dbPath).toBeUndefined();
    expect(manifest?.catalogRoots).toBeUndefined();
    expect(manifest?.readApiBaseUrl).toBeUndefined();
  });

  test("atomically replaces an existing manifest without temp artifacts", async () => {
    const baseManifest = {
      manifestVersion: 2 as const,
      kernelId: "kern-1",
      displayName: "Before",
      piSessionsDir: join(dir, "pi-sessions"),
      kernelRoot: join(dir, ".agent-kernel"),
      dbPath: kernelDatabasePath(dir),
      catalogRoots: [join(dir, "src", "agent-catalog")],
    };
    const written = await writeKernelManifest(dir, baseManifest);
    const inodeBefore = statSync(written).ino;

    await writeKernelManifest(dir, {
      ...baseManifest,
      displayName: "After",
    });

    expect(statSync(written).ino).not.toBe(inodeBefore);
    expect((await readKernelManifest(dir))?.displayName).toBe("After");
    const manifestFiles = readdirSync(join(dir, ".agent-kernel")).filter(
      (name) => name.includes("kernel.json"),
    );
    expect(manifestFiles).toEqual(["kernel.json"]);
  });

  test("returns undefined when no manifest exists", async () => {
    const missing = mkdtempSync(join(tmpdir(), "agent-kernel-empty-"));
    try {
      expect(await readKernelManifest(missing)).toBeUndefined();
    } finally {
      rmSync(missing, { recursive: true, force: true });
    }
  });
});

describe("container-first read api", () => {
  test("collects sessions, runs, and events for a container subtree", async () => {
    await upsertContainer(handle.db, {
      id: "c1",
      kernelId: "kern-1",
      kind: "session",
      appKey: ["req-1"],
    });
    await upsertPiAgentSession(handle.db, {
      id: "s1",
      containerId: "c1",
      agentName: "coordinator",
      status: SESSION_STATUS.ACTIVE,
      createdAt: new Date().toISOString(),
    });
    await createAgentRun(handle.db, {
      id: "r1",
      piSessionId: "s1",
      containerId: "c1",
      agentName: "coordinator",
      trigger: RUN_TRIGGER.OPERATOR,
      inboundEventId: "e-in",
      status: RUN_STATUS.RUNNING,
      startedAt: new Date().toISOString(),
    });
    await insertTraceEventsBatch(handle.db, [
      createUserMessageEvent(
        { containerId: "c1", runId: "r1", piSessionUuid: "s1" },
        "hello",
        "build",
      ),
    ]);

    const rows = await getKernelTraceReadRows(handle.db, "c1");
    expect(rows?.rootContainer.id).toBe("c1");
    expect(rows?.piSessions).toHaveLength(1);
    expect(rows?.piSessions[0]?.eventCount).toBe(1);
    expect(rows?.agentRuns).toHaveLength(1);
    expect(rows?.agentRuns[0]?.trigger).toBe("operator");
    expect(rows?.agentRuns[0]?.inboundEventId).toBe("e-in");
    expect(rows?.events).toHaveLength(1);
    expect(rows?.events[0]?.runId).toBe("r1");

    const run = await getAgentRun(handle.db, "r1");
    expect(run?.status).toBe("running");
    const container = await getContainer(handle.db, "c1");
    expect(container?.status).toBe("active");
  });
});

test("a rejected subtree deletion preserves the root trace", async () => {
  const db = handle.db;
  await upsertContainer(db, {
    id: "root", kernelId: "kernel", kind: "session", appKey: ["root"],
  });
  await upsertContainer(db, {
    id: "child", kernelId: "kernel", kind: "worker", appKey: ["child"], parentContainerId: "root",
  });
  await insertTraceEventsBatch(db, [
    createUserMessageEvent({ containerId: "root", runId: "run" }, "keep this event", "build"),
  ]);
  const before = await listTraceEventsForContainer(db, "root");
  expect(before).toHaveLength(1);

  await expect(deleteKernelTraceRows(db, "root", { maxContainers: 1 })).rejects.toThrow();
  expect(await listTraceEventsForContainer(db, "root")).toEqual(before);
});

test("retrying a completed subtree deletion succeeds while another writer holds the lock", async () => {
  const db = handle.db;
  await upsertContainer(db, {
    id: "root", kernelId: "kernel", kind: "session", appKey: ["root"],
  });
  expect((await deleteKernelTraceRows(db, "root"))?.deleted.containers).toBe(1);

  const writer = openKernelDatabase({ path: handle.path });
  db.run("PRAGMA busy_timeout=0");
  writer.db.run("BEGIN IMMEDIATE");
  try {
    expect(await deleteKernelTraceRows(db, "root")).toBeUndefined();
  } finally {
    writer.close();
  }
});

test("subtree deletion preserves a child moved by a concurrent writer", async () => {
  const db = handle.db;
  const timestamp = "2026-01-01T00:00:00.000Z";
  for (const id of ["root", "child", "outside"]) {
    const sessionId = `session-${id}`;
    const runId = `run-${id}`;
    await upsertContainer(db, {
      id,
      kernelId: "kernel",
      kind: "session",
      appKey: [id],
      parentContainerId: id === "child" ? "root" : null,
      createdAt: timestamp,
    });
    await upsertPiAgentSession(db, {
      id: sessionId,
      containerId: id,
      agentName: "agent",
      status: SESSION_STATUS.ACTIVE,
      createdAt: timestamp,
    });
    await createAgentRun(db, {
      id: runId,
      containerId: id,
      piSessionId: sessionId,
      agentName: "agent",
      status: RUN_STATUS.RUNNING,
      trigger: RUN_TRIGGER.OPERATOR,
      startedAt: timestamp,
    });
    await insertTraceEventsBatch(db, [
      createUserMessageEvent(
        { containerId: id, runId, piSessionUuid: sessionId },
        `message-${id}`,
        "build",
      ),
    ]);
  }

  const writer = openKernelDatabase({ path: handle.path });
  jest.useFakeTimers();
  try {
    writer.db.run("BEGIN IMMEDIATE");
    await upsertContainer(writer.db, {
      id: "child",
      kernelId: "kernel",
      kind: "session",
      appKey: ["child"],
      parentContainerId: "outside",
    });
    const movedTrace = await getKernelTraceReadRows(writer.db, "outside");

    const deletion = deleteKernelTraceRows(db, "root");
    // Let the delete attempt reach the write lock before publishing the move.
    await setImmediate();
    writer.db.run("COMMIT");
    jest.runOnlyPendingTimers();

    expect(await deletion).toEqual({
      containerIds: ["root"],
      piSessionIds: ["session-root"],
      deleted: { traceEvents: 1, agentRuns: 1, piAgentSessions: 1, containers: 1 },
    });
    expect(await getKernelTraceReadRows(db, "outside")).toEqual(movedTrace);
    expect(await deleteKernelTraceRows(db, "root")).toBeUndefined();
  } finally {
    jest.useRealTimers();
    writer.close();
  }
});
