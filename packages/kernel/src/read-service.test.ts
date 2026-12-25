import { Database } from "bun:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
	ensureKernelObservabilitySchema,
	insertTraceEventsBatch,
	openKernelDatabase,
	openKernelDatabaseReadOnly,
	upsertContainer,
	upsertPiAgentSession,
	type KernelDatabaseHandle,
} from "@codecaine-ai/agent-kernel-db";
import { createPiTurnStartEvent } from "@codecaine-ai/agent-kernel-protocol";

import { createContainerReadService } from "./read-service";

const NOW = "2026-10-07T12:00:00.000Z";

let dir: string;
let handle: KernelDatabaseHandle;

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), "kernel-read-service-"));
	handle = openKernelDatabase({ path: join(dir, "trace.db") });
	await ensureKernelObservabilitySchema(handle.db);
});

afterEach(() => {
	handle.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("createContainerReadService", () => {
	test("session list and detail use the same subtree activity time on every event page", async () => {
		const containerId = "paged-session";
		const first = "2026-10-07T12:00:01.000Z";
		const childTime = "2026-10-07T12:00:02.000Z";
		const latest = "2026-10-07T12:00:03.000Z";
		const otherTime = "2026-10-07T12:00:04.000Z";
		const startedAt = "2026-10-07T12:00:05.000Z";
		const endedAt = "2026-10-07T12:00:06.000Z";
		const containers = [
			{ id: containerId, kind: "session", endedAt },
			{ id: "child", kind: "session", parentContainerId: containerId },
			{ id: "grandchild", kind: "node", parentContainerId: "child" },
			{ id: "other-root", kind: "session" },
			{ id: "ended", kind: "session", startedAt, endedAt },
			{ id: "started", kind: "session", startedAt },
			{ id: "created", kind: "session" },
			{ id: "silent-child", kind: "node", parentContainerId: "created", endedAt },
		];
		for (const container of containers) {
			await upsertContainer(handle.db, {
				kernelId: "demo",
				appKey: [container.id],
				createdAt: NOW,
				...container,
			});
		}
		await insertTraceEventsBatch(handle.db, [
			createPiTurnStartEvent({ containerId }, { turnNumber: 1, timestamp: first }),
			createPiTurnStartEvent({ containerId: "child" }, { turnNumber: 1, timestamp: childTime }),
			createPiTurnStartEvent({ containerId: "grandchild" }, { turnNumber: 1, timestamp: latest }),
			createPiTurnStartEvent({ containerId: "other-root" }, { turnNumber: 1, timestamp: otherTime }),
		]);

		const service = createContainerReadService({ db: handle.db });
		const list = await service.listSessionContainers();
		const full = await service.getContainerTrace(containerId);
		const partial = await service.getContainerTrace(containerId, { limit: 1 });
		const offset = await service.getContainerTrace(containerId, { after: childTime });
		const empty = await service.getContainerTrace(containerId, { after: latest });

		expect(full?.containers.map((container) => container.id)).toEqual([
			containerId, "child", "grandchild",
		]);
		expect(full?.events.map((event) => [event.containerId, event.timestamp])).toEqual([
			[containerId, first], ["child", childTime], ["grandchild", latest],
		]);
		expect(partial?.events.map((event) => event.timestamp)).toEqual([first]);
		expect(offset?.events.map((event) => event.timestamp)).toEqual([latest]);
		expect(empty?.events).toEqual([]);
		expect({
			list: Object.fromEntries(list.trace_sessions.map((row) => [
				row.id, [row.updatedAt, row.latestEventAt, row.eventCount],
			])),
			detailPages: [full, partial, offset, empty].map((page) => page?.session.updatedAt),
		}).toEqual({
			list: {
				[containerId]: [latest, latest, 1],
				child: [latest, latest, 1],
				"other-root": [otherTime, otherTime, 1],
				ended: [endedAt, null, 0],
				started: [startedAt, null, 0],
				created: [NOW, null, 0],
			},
			detailPages: [latest, latest, latest, latest],
		});
		const otherDetails = await Promise.all(
			["child", "other-root", "ended", "started", "created"].map(
				(id) => service.getContainerTrace(id, { after: endedAt }),
			),
		);
		expect(otherDetails.map((detail) => detail?.session.updatedAt)).toEqual([
			latest, otherTime, endedAt, startedAt, NOW,
		]);
	});

	test("toPiSession passes kind", async () => {
		const db = handle.db;
		await upsertContainer(db, {
			id: "container-1",
			kernelId: "demo",
			kind: "session",
			appKey: ["req-1"],
			createdAt: NOW,
		});
		// Written without a kind: the column default makes it a Pi session.
		await upsertPiAgentSession(db, {
			id: "session-pi",
			containerId: "container-1",
			agentName: "coordinator",
			status: "ended",
			createdAt: NOW,
		});
		await upsertPiAgentSession(db, {
			id: "session-call",
			containerId: "container-1",
			agentName: "ExtractCheckpointKnowledge",
			kind: "call",
			status: "ended",
			createdAt: "2026-10-07T12:00:01.000Z",
		});
		await upsertPiAgentSession(db, {
			id: "session-decision",
			containerId: "container-1",
			agentName: "lint-judge",
			kind: "decision",
			status: "ended",
			createdAt: "2026-10-07T12:00:02.000Z",
		});

		const detail = await createContainerReadService({ db }).getContainerTrace(
			"container-1",
		);

		expect(detail?.pi_sessions.map((s) => [s.id, s.kind])).toEqual([
			["session-pi", "pi"],
			["session-call", "call"],
			["session-decision", "decision"],
		]);
	});

	test("a container and a list summary carry the 6 trace tags", async () => {
		const db = handle.db;
		await upsertContainer(db, {
			id: "node-1",
			kernelId: "demo",
			kind: "archon-node",
			appKey: ["run-a", "plan"],
			createdAt: NOW,
			traceTags: {
				engine: "archon",
				run_id: "run-a",
				node_path: "plan",
				invocation_id: "inv-1",
				attempt_id: "att-1",
				loop_path: "loop/2",
			},
		});
		const service = createContainerReadService({ db });

		const detail = await service.getContainerTrace("node-1");
		const list = await service.listSessionContainers({ runId: "run-a" });

		const expected = {
			engine: "archon",
			runId: "run-a",
			nodePath: "plan",
			invocationId: "inv-1",
			attemptId: "att-1",
			loopPath: "loop/2",
		};
		expect(detail?.container).toMatchObject(expected);
		expect(list.trace_sessions).toHaveLength(1);
		expect(list.trace_sessions[0]).toMatchObject({ id: "node-1", ...expected });
	});

	test("session list and detail agree on a subtree over the 500 container limit", async () => {
		const walked = "2026-10-07T12:00:01.000Z";
		const beyondLimit = "2026-10-07T12:00:02.000Z";
		const child = (index: number) => `child-${String(index).padStart(3, "0")}`;
		await upsertContainer(handle.db, {
			id: "root", kernelId: "demo", kind: "session", appKey: ["root"], createdAt: NOW,
		});
		for (let index = 0; index < 500; index += 1) {
			await upsertContainer(handle.db, {
				id: child(index),
				kernelId: "demo",
				kind: "node",
				appKey: [child(index)],
				parentContainerId: "root",
				createdAt: `2026-10-07T12:00:00.${String(index).padStart(3, "0")}Z`,
			});
		}
		await insertTraceEventsBatch(handle.db, [
			createPiTurnStartEvent({ containerId: child(498) }, { turnNumber: 1, timestamp: walked }),
			createPiTurnStartEvent({ containerId: child(499) }, { turnNumber: 1, timestamp: beyondLimit }),
		]);

		const service = createContainerReadService({ db: handle.db });
		const list = await service.listSessionContainers();
		const detail = await service.getContainerTrace("root");

		expect(detail?.session.updatedAt).toBe(walked);
		expect(list.trace_sessions[0]?.updatedAt).toBe(walked);
	});

	test("listSessionContainers filters by kind, engine and runId", async () => {
		const db = handle.db;
		const rows = [
			{ id: "session-1", kind: "session", engine: undefined, run: undefined },
			{ id: "archon-run", kind: "archon-run", engine: "archon", run: "run-a" },
			{ id: "archon-node", kind: "archon-node", engine: "archon", run: "run-a" },
			{ id: "other-node", kind: "archon-node", engine: "archon", run: "run-b" },
			{ id: "pi-node", kind: "archon-node", engine: "pi", run: "run-a" },
		];
		for (const [i, row] of rows.entries()) {
			await upsertContainer(db, {
				id: row.id,
				kernelId: "demo",
				kind: row.kind,
				appKey: [row.id],
				createdAt: `2026-10-07T12:00:0${i}.000Z`,
				traceTags: {
					...(row.engine !== undefined && { engine: row.engine }),
					...(row.run !== undefined && { run_id: row.run }),
				},
			});
		}
		const service = createContainerReadService({ db });
		const ids = async (query: Parameters<typeof service.listSessionContainers>[0]) =>
			(await service.listSessionContainers(query)).trace_sessions
				.map((s) => s.id)
				.sort();

		expect(await ids({})).toEqual(["session-1"]);
		expect(await ids({ kind: "archon-node" })).toEqual([
			"archon-node",
			"other-node",
			"pi-node",
		]);
		expect(await ids({ runId: "run-a" })).toEqual(["archon-node", "archon-run", "pi-node"]);
		expect(await ids({ engine: "archon", runId: "run-a" })).toEqual([
			"archon-node",
			"archon-run",
		]);
		expect(await ids({ kind: "archon-run", runId: "run-a" })).toEqual(["archon-run"]);
	});

	test("trace tags read as null on a database without the tag columns", async () => {
		await upsertContainer(handle.db, {
			id: "c1",
			kernelId: "demo",
			kind: "session",
			appKey: ["req-1"],
			createdAt: NOW,
		});
		handle.close();
		// Turn it into a database from before the tag columns existed.
		const sqlite = new Database(join(dir, "trace.db"));
		for (const column of [
			"engine",
			"run_id",
			"node_path",
			"invocation_id",
			"attempt_id",
			"loop_path",
		]) {
			sqlite.exec(`ALTER TABLE containers DROP COLUMN ${column}`);
		}
		sqlite.close();
		handle = openKernelDatabaseReadOnly(join(dir, "trace.db"));
		const service = createContainerReadService({ db: handle.db });
		const nullTags = {
			engine: null,
			runId: null,
			nodePath: null,
			invocationId: null,
			attemptId: null,
			loopPath: null,
		};

		const detail = await service.getContainerTrace("c1");
		const list = await service.listSessionContainers();

		expect(detail?.container).toMatchObject(nullTags);
		expect(list.trace_sessions.map((s) => s.id)).toEqual(["c1"]);
		expect(list.trace_sessions[0]).toMatchObject(nullTags);
		expect(
			(await service.listSessionContainers({ runId: "run-a" })).trace_sessions,
		).toEqual([]);
	});
});
