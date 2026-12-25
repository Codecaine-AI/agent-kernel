import { describe, expect, spyOn, test } from "bun:test";

import type { TraceEvent } from "@codecaine-ai/agent-kernel-protocol";

import { AgentManager, type AgentSpawnOptions, type AgentSpawnResult } from "./manager";
import type { KernelExtensionContext, OnAgentComplete, OnAgentStart } from "./types";

const CONTAINER_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const RUN_ID = "99999999-8888-7777-6666-555555555555";

const ctx: KernelExtensionContext = {
	cwd: "/tmp",
	sessionManager: { getSessionId: () => "parent-uuid" },
};

test.each(["completed", "error"] as const)(
	"clearCompleted inside onComplete removes a child with status %s and disposes its session",
	async (status) => {
		let disposals = 0;
		const session: AgentSpawnResult["session"] = {
			sessionId: "child-uuid",
			messages: [],
			async steer() {},
			dispose() { disposals++; },
		};
		const manager = new AgentManager(() => manager.clearCompleted(), 1, undefined, {
			spawnAgent: async (_name, _prompt, _ctx, options) => {
				options.onSessionCreated?.(session);
				if (status === "error") throw new Error("Child run failed");
				return { responseText: "done", session, aborted: false };
			},
		});
		try {
			const id = manager.spawn({ appendEntry() {} }, ctx, "worker", "go", {
				description: "background child",
				containerId: CONTAINER_ID,
				isBackground: true,
			});
			const completion = manager.waitForAgent(id);
			await manager.waitForContainer(CONTAINER_ID);

			expect((await completion).status).toBe(status);
			expect({ record: manager.getRecord(id), disposals }).toEqual({
				record: undefined,
				disposals: 1,
			});
		} finally {
			manager.dispose();
		}
	},
);

test("clearCompleted preserves a stopped child's session and container wait until its run ends", async () => {
	const finish = Promise.withResolvers<void>();
	let disposed = false;
	const session: AgentSpawnResult["session"] = {
		sessionId: "child-uuid",
		messages: [],
		async steer() {},
		dispose() { disposed = true; },
	};
	const manager = new AgentManager(undefined, 1, undefined, {
		spawnAgent: async (_name, _prompt, _ctx, options) => {
			options.onSessionCreated?.(session);
			await finish.promise;
			return { responseText: "", session, aborted: true };
		},
	});
	try {
		const id = manager.spawn({ appendEntry() {} }, ctx, "worker", "go", {
			description: "background child",
			containerId: CONTAINER_ID,
			isBackground: true,
		});
		expect(manager.abort(id)).toBe(true);
		manager.clearCompleted();

		let containerEnded = false;
		const waiting = manager.waitForContainer(CONTAINER_ID).then(() => { containerEnded = true; });
		await Promise.resolve();
		const beforeRunEnd = { containerEnded, disposed };
		finish.resolve();
		await waiting;
		expect(beforeRunEnd).toEqual({ containerEnded: false, disposed: false });
	} finally {
		finish.resolve();
		manager.dispose();
	}
});

/** A manager whose children each run until the test releases or fails them, by prompt. */
function gatedManager(limit: number, onComplete?: OnAgentComplete, onStart?: OnAgentStart) {
	const gates = new Map<string, ReturnType<typeof Promise.withResolvers<void>>>();
	let running = 0;
	const manager = new AgentManager(onComplete, limit, onStart, {
		spawnAgent: async (_name, prompt) => {
			const gate = Promise.withResolvers<void>();
			gates.set(prompt, gate);
			running++;
			try {
				await gate.promise;
			} finally {
				running--;
			}
			const session = { sessionId: `${prompt}-uuid`, messages: [], async steer() {} };
			return { responseText: `${prompt} done`, session, aborted: false };
		},
	});
	return {
		manager,
		gates,
		running: () => running,
		start: (prompt: string, childCtx: KernelExtensionContext = ctx) =>
			manager.spawn({ appendEntry() {} }, childCtx, "worker", prompt, {
				description: prompt,
				containerId: CONTAINER_ID,
				isBackground: true,
			}),
	};
}

/** Lets every settled promise chain finish. */
async function flush(): Promise<void> {
	for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** The context of a parent whose Pi session was disposed: reading it throws. */
const staleCtx: KernelExtensionContext = {
	get sessionManager(): KernelExtensionContext["sessionManager"] {
		throw new Error("stale context");
	},
};

test("a throwing onComplete leaves its child completed, runs once per child and keeps the concurrency limit", async () => {
	const completions: string[] = [];
	const logged = spyOn(console, "error").mockImplementation(() => {});
	const { manager, gates, running, start } = gatedManager(2, (record) => {
		completions.push(record.description);
		throw new Error("callback failed");
	});
	try {
		const ids = ["a", "b", "c", "d", "e"].map((prompt) => start(prompt));
		// Two children end at the same time; two queued ones take their slots.
		gates.get("a")!.resolve();
		gates.get("b")!.reject(new Error("run failed"));
		await flush();
		expect([...completions].sort()).toEqual(["a", "b"]);
		expect(ids.map((id) => manager.getRecord(id)?.status)).toEqual([
			"completed", "error", "running", "running", "queued",
		]);
		expect(running()).toBe(2);

		gates.get("c")!.resolve();
		gates.get("d")!.resolve();
		await flush();
		gates.get("e")!.resolve();
		await manager.waitForContainer(CONTAINER_ID);
		expect([...completions].sort()).toEqual(["a", "b", "c", "d", "e"]);
		expect(ids.map((id) => manager.getRecord(id)?.error)).toEqual([
			undefined, "run failed", undefined, undefined, undefined,
		]);
	} finally {
		logged.mockRestore();
		manager.dispose();
	}
});

test("a queued child that throws while it starts ends as an error and does not touch the child that drained the queue", async () => {
	const completions: string[] = [];
	const { manager, gates, running, start } = gatedManager(1, (record) => {
		completions.push(record.description);
	});
	try {
		const a = start("a");
		const broken = [start("b", staleCtx), start("c", staleCtx)];
		const d = start("d");
		const e = start("e");
		const settled: string[] = [];
		for (const id of broken) void manager.waitForAgent(id).then((record) => settled.push(record.status));
		gates.get("a")!.resolve();
		await flush();

		expect(manager.getRecord(a)).toMatchObject({ status: "completed", result: "a done" });
		expect(manager.getRecord(a)?.error).toBeUndefined();
		expect(settled).toEqual(["error", "error"]);
		expect(manager.getRecord(broken[0]!)?.error).toBe("stale context");
		// The queue goes on, still one child at a time.
		expect([d, e].map((id) => manager.getRecord(id)?.status)).toEqual(["running", "queued"]);
		expect(running()).toBe(1);
		gates.get("d")!.resolve();
		await flush();
		gates.get("e")!.resolve();
		await manager.waitForContainer(CONTAINER_ID);
		expect([...completions].sort()).toEqual(["a", "b", "c", "d", "e"]);
	} finally {
		manager.dispose();
	}
});

test("a background spawn that throws while it starts gives its slot back and settles its waiters", async () => {
	let failStart = true;
	const completions: string[] = [];
	const { manager, gates, running, start } = gatedManager(
		1,
		(record) => completions.push(`${record.description}: ${record.status}`),
		() => {
			if (failStart) throw new Error("start hook failed");
		},
	);
	try {
		expect(() => start("a")).toThrow("start hook failed");
		failStart = false;
		expect(() => start("b", staleCtx)).toThrow("stale context");
		expect(manager.hasRunning()).toBe(false);
		expect(completions).toEqual(["a: error", "b: error"]);

		const c = start("c");
		const d = start("d");
		expect([c, d].map((id) => manager.getRecord(id)?.status)).toEqual(["running", "queued"]);
		expect(running()).toBe(1);
		gates.get("c")!.resolve();
		await flush();
		gates.get("d")!.resolve();
		await manager.waitForContainer(CONTAINER_ID);
		expect(manager.getRecord(d)?.status).toBe("completed");
	} finally {
		manager.dispose();
	}
});

test("waitForAll waits for a queued child while an aborted child still holds the slot", async () => {
	const { manager, gates, start } = gatedManager(1);
	try {
		const a = start("a");
		const b = start("b");
		const c = start("c");
		manager.abort(a);
		manager.abort(b);
		let ended = false;
		const waiting = manager.waitForAll().then(() => { ended = true; });
		await flush();
		expect({ ended, queued: manager.getRecord(c)?.status }).toEqual({ ended: false, queued: "queued" });

		gates.get("a")!.reject(new Error("aborted"));
		await flush();
		expect({ ended, started: manager.getRecord(c)?.status }).toEqual({ ended: false, started: "running" });
		gates.get("c")!.resolve();
		await waiting;
		expect([a, b, c].map((id) => manager.getRecord(id)?.status)).toEqual(["stopped", "stopped", "completed"]);
		expect(gates.has("b")).toBe(false);
	} finally {
		manager.dispose();
	}
});

test.each([[0, 1], [-2, 1], [0.5, 1], [2.7, 2], [Number.NaN, 4]])(
	"a limit of %p runs %p background children at a time and waitForAll ends",
	async (limit, expected) => {
		const { manager, gates, running, start } = gatedManager(limit);
		try {
			const prompts = ["a", "b", "c", "d", "e"];
			for (const prompt of prompts) start(prompt);
			expect({ limit: manager.getMaxConcurrent(), running: running() }).toEqual({ limit: expected, running: expected });

			let ended = false;
			void manager.waitForAll().then(() => { ended = true; });
			for (const prompt of prompts) {
				gates.get(prompt)!.resolve();
				await flush();
			}
			expect(ended).toBe(true);
			manager.setMaxConcurrent(limit);
			expect(manager.getMaxConcurrent()).toBe(expected);
		} finally {
			manager.dispose();
		}
	},
);

describe("AgentManager.steer", () => {
	test("emits exactly one run_steered event per steering message, store or flush", async () => {
		const submitted: TraceEvent[] = [];
		const steered: string[] = [];
		let captured: AgentSpawnOptions | undefined;
		let finishRun!: () => void;
		const runGate = new Promise<void>((r) => {
			finishRun = r;
		});
		const session: AgentSpawnResult["session"] = {
			messages: [],
			sessionId: "child-uuid",
			steer: async (message: string) => {
				steered.push(message);
			},
		};

		const manager = new AgentManager(undefined, 4, undefined, {
			spawnAgent: async (_name, _prompt, _ctx, options) => {
				captured = options;
				await runGate;
				return { responseText: "done", session, aborted: false };
			},
			traceWriter: { submit: (e) => submitted.push(e) },
		});

		const id = manager.spawn({ appendEntry: () => {} }, ctx, "researcher", "go", {
			description: "steer test",
			containerId: CONTAINER_ID,
		});

		// Steer before the run identity exists: stored, emission deferred.
		expect(manager.steer(id, "focus on auth")).toBe(true);
		expect(submitted).toHaveLength(0);
		expect(manager.getRecord(id)?.pendingSteers).toEqual(["focus on auth"]);

		// The pipeline reports the run identity; the deferred event flushes.
		captured!.onRunStarted!({ runId: RUN_ID, containerId: CONTAINER_ID });
		expect(submitted).toHaveLength(1);
		expect(submitted[0]!.type).toBe("run_steered");
		expect(submitted[0]!.containerId).toBe(CONTAINER_ID);
		expect(submitted[0]!.runId).toBe(RUN_ID);
		expect(submitted[0]!.eventData).toMatchObject({
			run_id: RUN_ID,
			agent_name: "researcher",
			message: "focus on auth",
			delivery: "queued",
		});

		// Session appears: pending steers are delivered without re-emitting.
		captured!.onSessionCreated!(session);
		await Promise.resolve();
		expect(steered).toEqual(["focus on auth"]);
		expect(submitted).toHaveLength(1);

		// Live steer: delivered immediately, one event with pi session identity.
		expect(manager.steer(id, "also check tests")).toBe(true);
		expect(steered).toEqual(["focus on auth", "also check tests"]);
		expect(submitted).toHaveLength(2);
		expect(submitted[1]!.eventData).toMatchObject({
			message: "also check tests",
			delivery: "delivered",
		});
		expect(submitted[1]!.piSessionUuid).toBe("child-uuid");

		expect(manager.steer("nope", "x")).toBe(false);

		finishRun();
		await manager.getRecord(id)?.promise;
		// Completed agents no longer accept steers.
		expect(manager.steer(id, "too late")).toBe(false);
		manager.dispose();
	});

	test("without a traceWriter steering still works, silently", async () => {
		const steered: string[] = [];
		const session: AgentSpawnResult["session"] = {
			messages: [],
			sessionId: "child-uuid",
			steer: async (message: string) => {
				steered.push(message);
			},
		};
		let captured: AgentSpawnOptions | undefined;
		const manager = new AgentManager(undefined, 4, undefined, {
			spawnAgent: async (_name, _prompt, _ctx, options) => {
				captured = options;
				await new Promise(() => {}); // never resolves
				return { responseText: "", session, aborted: false };
			},
		});
		const id = manager.spawn({ appendEntry: () => {} }, ctx, "researcher", "go", {
			description: "no writer",
			containerId: CONTAINER_ID,
		});
		captured!.onRunStarted!({ runId: RUN_ID, containerId: CONTAINER_ID });
		captured!.onSessionCreated!(session);
		expect(manager.steer(id, "hello")).toBe(true);
		expect(steered).toEqual(["hello"]);
		manager.dispose();
	});
});
