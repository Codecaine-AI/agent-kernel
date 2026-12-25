/**
 * A real spawn through createKernel's pipeline, driven by Pi's in-memory faux
 * provider (registered into the session through a shared tool factory, the
 * way an app registers a custom provider). No network: fetch throws.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import {
	ensureKernelObservabilitySchema,
	getAgentRun,
	getPiAgentSession,
	openKernelDatabase,
	type KernelDatabaseHandle,
} from "@codecaine-ai/agent-kernel-db";
import { fauxAssistantMessage, fauxProvider } from "@earendil-works/pi-ai";
import { Type } from "typebox";
import type { ExtensionContext, ExtensionFactory } from "@earendil-works/pi-coding-agent";

import { createKernel, type KernelInstance } from "../index";
import {
	realFetch,
	responsesStream,
	startTraceHeaderStub,
	textItem,
	toolCallItem,
	TRACE_HEADERS,
	TRACE_TAGS_FIXTURE,
	type TraceHeaderStub,
} from "../model-nodes/__fixtures__/trace-header-stub";

const originalFetch = globalThis.fetch;
beforeAll(() => {
	globalThis.fetch = (() => {
		throw new Error("network access is disabled in kernel tests");
	}) as unknown as typeof fetch;
});
afterAll(() => {
	globalThis.fetch = originalFetch;
});

const quietLogger = { debug() {}, info() {}, warn() {}, error() {} };

let root: string;
let handle: KernelDatabaseHandle;

beforeEach(async () => {
	root = mkdtempSync(join(tmpdir(), "kernel-spawn-agent-"));
	handle = openKernelDatabase({ path: join(root, "trace.db") });
	await ensureKernelObservabilitySchema(handle.db);
});

afterEach(() => {
	handle.close();
	rmSync(root, { recursive: true, force: true });
});

function writeWorker(catalogRoot: string, model: string, name = "worker"): void {
	const agentDir = join(catalogRoot, name);
	mkdirSync(agentDir, { recursive: true });
	writeFileSync(
		join(agentDir, "agent.json"),
		JSON.stringify({ name, description: "spawn test worker", model }),
	);
	writeFileSync(
		join(agentDir, "prompt.json"),
		JSON.stringify({
			kind: "prompt",
			schemaVersion: "prompt-kit/v1",
			id: "spawnAgentTestPrompt",
			nodes: [
				{
					type: "section",
					tag: "task",
					children: [{ type: "paragraph", content: ["Answer briefly."] }],
				},
			],
		}),
	);
}

describe("spawnAgent", () => {
	test("a context assembly failure closes the persisted run with an error", async () => {
		const faux = fauxProvider({ provider: "spawn-test", models: [{ id: "spawn-model" }] });
		const catalogRoot = join(root, "catalog");
		writeWorker(catalogRoot, "spawn-test/spawn-model");
		writeFileSync(
			join(catalogRoot, "worker", "context.ts"),
			'export default { loaders: [], assemble() { throw new Error("assembly failed"); } };',
		);
		const kernel = createKernel({
			id: "spawn-context-failure",
			db: handle.db,
			catalog: { roots: [catalogRoot] },
			sharedTools: () => [(pi) => pi.registerProvider(faux.provider)],
			piSessionsDir: join(root, "pi-sessions"),
			piAgentDir: join(root, "pi-agent"),
			logger: quietLogger,
		});
		try {
			const container = await kernel.container({ kind: "session", key: ["context-failure"] });
			let runId = "";
			await expect(kernel.spawnAgent("worker", "Say done.", null, {
				workingDir: root,
				containerId: container.id,
				onRunStarted: (info) => { runId = info.runId; },
			})).rejects.toThrow("assembly failed");

			const run = await getAgentRun(handle.db, runId);
			expect(run).toMatchObject({ status: "error", endedAt: expect.any(String) });
		} finally {
			await kernel.traceWriter.flush();
			kernel.dispose();
		}
	});

	test("spawnAgent result carries runId, containerId, piSessionId", async () => {
		const faux = fauxProvider({
			provider: "spawn-test",
			models: [{ id: "spawn-model" }],
		});
		faux.setResponses([fauxAssistantMessage("all done")]);
		const registerFaux: ExtensionFactory = (pi) => {
			pi.registerProvider(faux.provider);
		};
		const catalogRoot = join(root, "catalog");
		writeWorker(catalogRoot, "spawn-test/spawn-model");

		const kernel = createKernel({
			id: "spawn-agent-test",
			db: handle.db,
			catalog: { roots: [catalogRoot] },
			sharedTools: () => [registerFaux],
			piSessionsDir: join(root, "pi-sessions"),
			piAgentDir: join(root, "pi-agent"),
			logger: quietLogger,
		});
		try {
			const container = await kernel.container({ kind: "session", key: ["spawn-ids"] });
			let started: { runId: string; containerId: string } | undefined;
			// Model resolution runs before extensions load, so the session is
			// handed the faux model directly, as an extension host would.
			const ctx = { model: faux.getModel() } as Partial<ExtensionContext> as ExtensionContext;

			const result = await kernel.spawnAgent("worker", "Say done.", ctx, {
				workingDir: root,
				containerId: container.id,
				onRunStarted: (info) => {
					started = info;
				},
			});

			expect(result.responseText).toBe("all done");
			expect(started).toBeDefined();
			expect(result.runId).toBe(started!.runId);
			expect(result.containerId).toBe(started!.containerId);
			expect(result.containerId).toBe(container.id);
			expect(result.piSessionId).toBe(result.session.sessionId);

			const run = await getAgentRun(handle.db, started!.runId);
			expect(run?.piSessionId).toBe(result.piSessionId);
			expect(run?.containerId).toBe(result.containerId);
			expect(run?.status).toBe("done");
		} finally {
			await kernel.traceWriter.flush();
			kernel.dispose();
		}
	});

	test("a pre-aborted child skips the provider and reports the stored abort", async () => {
		const faux = fauxProvider({ provider: "cancel-test", models: [{ id: "worker" }] });
		faux.setResponses([fauxAssistantMessage("done")]);
		const catalogRoot = join(root, "catalog");
		writeWorker(catalogRoot, "cancel-test/worker");
		const kernel = createKernel({
			id: "cancel-test",
			db: handle.db,
			catalog: { roots: [catalogRoot] },
			sharedTools: () => [(pi) => { pi.registerProvider(faux.provider); }],
			piSessionsDir: join(root, "pi-sessions"),
			piAgentDir: join(root, "pi-agent"),
			logger: quietLogger,
		});
		try {
			const container = await kernel.container({ kind: "session", key: ["pre-abort"] });
			const ctx = { model: faux.getModel(), sessionManager: { getSessionId: () => undefined } };
			const child = await kernel.agentManager.spawnAndWait(
				{ appendEntry() {} }, ctx, "worker", "Say done.",
				{ description: "cancelled child", containerId: container.id, workingDir: root, signal: AbortSignal.abort() },
			);
			const run = child.traceIds && await getAgentRun(handle.db, child.traceIds.runId);
			expect({ stored: run?.status, reported: child.status, calls: faux.state.callCount })
				.toEqual({ stored: "aborted", reported: "aborted", calls: 0 });
		} finally {
			await kernel.traceWriter.flush();
			kernel.dispose();
		}
	});

	test("cancellation during async input skips the provider on a reused session", async () => {
		const controller = new AbortController();
		const faux = fauxProvider({ provider: "input-cancel-test", models: [{ id: "worker" }] });
		faux.setResponses([
			fauxAssistantMessage("previous answer"),
			fauxAssistantMessage("next answer"),
		]);
		const catalogRoot = join(root, "catalog");
		writeWorker(catalogRoot, "input-cancel-test/worker");
		const kernel = createKernel({
			id: "input-cancel-test",
			db: handle.db,
			catalog: { roots: [catalogRoot] },
			sharedTools: () => [(pi) => {
				pi.registerProvider(faux.provider);
				pi.on("input", async (event) => {
					if (event.text === "Cancel in input.") {
						await Promise.resolve();
						controller.abort();
					}
					return { action: "continue" };
				});
			}],
			piSessionsDir: join(root, "pi-sessions"),
			piAgentDir: join(root, "pi-agent"),
			logger: quietLogger,
		});
		try {
			const container = await kernel.container({ kind: "session", key: ["input-abort"] });
			// Pi resolves the model before loading the provider extension.
			const ctx = { model: faux.getModel() } as Partial<ExtensionContext> as ExtensionContext;
			const options = {
				workingDir: root,
				sessionDir: root,
				containerId: container.id,
				reuseExistingSession: true,
			};
			const first = await kernel.spawnAgent("worker", "Give the first answer.", ctx, options);
			expect(first).toMatchObject({ aborted: false, responseText: "previous answer" });

			const callsBefore = faux.state.callCount;
			const cancelled = await kernel.spawnAgent("worker", "Cancel in input.", ctx, {
				...options,
				signal: controller.signal,
			});
			expect(faux.state.callCount - callsBefore).toBe(0);
			expect(cancelled).toMatchObject({
				piSessionId: first.piSessionId,
				aborted: true,
				responseText: "",
			});
			expect(await getAgentRun(handle.db, cancelled.runId ?? ""))
				.toMatchObject({ status: "aborted", endedAt: expect.any(String) });
			expect(await getPiAgentSession(handle.db, cancelled.session.sessionId))
				.toMatchObject({ status: "ended", endedAt: expect.any(String) });

			const streaming = new AbortController();
			const last = await kernel.spawnAgent("worker", "Give the next answer.", ctx, {
				...options,
				signal: streaming.signal,
				onTextDelta: () => streaming.abort(),
			});
			expect(faux.state.callCount - callsBefore).toBe(1);
			expect(last).toMatchObject({ piSessionId: first.piSessionId, aborted: true });
			expect(last.responseText).toContain("next");
		} finally {
			await kernel.traceWriter.flush();
			kernel.dispose();
		}
	});

	/** A kernel over the faux provider, and the options of a run that stores its session. */
	async function fauxKernel(provider: string, extension: ExtensionFactory = () => {}) {
		const faux = fauxProvider({ provider, models: [{ id: "worker" }] });
		const catalogRoot = join(root, "catalog");
		writeWorker(catalogRoot, `${provider}/worker`);
		const kernel = createKernel({
			id: provider,
			db: handle.db,
			catalog: { roots: [catalogRoot] },
			sharedTools: () => [(pi) => { pi.registerProvider(faux.provider); }, extension],
			piSessionsDir: join(root, "pi-sessions"),
			piAgentDir: join(root, "pi-agent"),
			logger: quietLogger,
		});
		const container = await kernel.container({ kind: "session", key: [provider] });
		// Pi resolves the model before loading the provider extension.
		const ctx = { model: faux.getModel() } as Partial<ExtensionContext> as ExtensionContext;
		return { faux, kernel, ctx, options: { workingDir: root, sessionDir: root, containerId: container.id } };
	}

	test("a run without text on a reused session does not report the previous run's answer", async () => {
		const { faux, kernel, ctx, options } = await fauxKernel("no-text-test");
		faux.setResponses([
			fauxAssistantMessage("previous answer"),
			fauxAssistantMessage(""),
			fauxAssistantMessage("never read"),
		]);
		try {
			const reuse = { ...options, reuseExistingSession: true };
			const first = await kernel.spawnAgent("worker", "Give the first answer.", ctx, reuse);
			expect(first.responseText).toBe("previous answer");

			const empty = await kernel.spawnAgent("worker", "Say nothing.", ctx, reuse);
			expect({ sameSession: empty.piSessionId === first.piSessionId, aborted: empty.aborted, text: empty.responseText })
				.toEqual({ sameSession: true, aborted: false, text: "" });

			const controller = new AbortController();
			const aborted = await kernel.spawnAgent("worker", "Stop early.", ctx, {
				...reuse,
				signal: controller.signal,
				onSessionCreated: (session) => {
					session.subscribe((event) => { if (event.type === "turn_start") controller.abort(); });
				},
			});
			expect({ sameSession: aborted.piSessionId === first.piSessionId, aborted: aborted.aborted, text: aborted.responseText })
				.toEqual({ sameSession: true, aborted: true, text: "" });
		} finally {
			await kernel.traceWriter.flush();
			kernel.dispose();
		}
	});

	describe("trace headers", () => {
		let stub: TraceHeaderStub;
		let kernel: KernelInstance;
		afterEach(async () => {
			await kernel.traceWriter.flush();
			kernel.dispose();
			stub.stop();
			globalThis.fetch = (() => {
				throw new Error("network access is disabled in kernel tests");
			}) as unknown as typeof fetch;
		});

		/**
		 * A kernel whose agents send through the stub. `parent` has a spawn_child
		 * tool that spawns `worker`, and a spawn_background tool that queues
		 * `worker` on the agent manager as "Child of <label>."
		 */
		async function stubKernel(
			respond: (index: number, body: string) => Response | Promise<Response>,
			maxBackgroundAgents?: number,
		) {
			stub = startTraceHeaderStub(respond);
			globalThis.fetch = realFetch;
			const piAgentDir = join(root, "pi-agent");
			mkdirSync(piAgentDir, { recursive: true });
			writeFileSync(
				join(piAgentDir, "models.json"),
				JSON.stringify({
					providers: {
						stub: {
							baseUrl: stub.url,
							api: "openai-responses",
							apiKey: "sk-stub-key-0123456789",
							models: [{ id: "stub-model", name: "Stub", reasoning: false, input: ["text"], contextWindow: 128000, maxTokens: 4096 }],
						},
					},
				}),
			);
			const catalogRoot = join(root, "catalog");
			writeWorker(catalogRoot, "stub/stub-model");
			writeWorker(catalogRoot, "stub/stub-model", "parent");
			const spawnChild: ExtensionFactory = (pi) => {
				pi.registerTool({
					name: "spawn_child",
					label: "spawn_child",
					description: "Spawn the worker subagent.",
					parameters: Type.Object({}),
					async execute() {
						const child = await kernel.spawnAgent("worker", "Say done.", null, { workingDir: root });
						return { content: [{ type: "text", text: child.responseText }], details: {} };
					},
				});
				pi.registerTool({
					name: "spawn_background",
					label: "spawn_background",
					description: "Start the worker subagent in the background.",
					parameters: Type.Object({ label: Type.String() }),
					async execute(_toolCallId, params, _signal, _onUpdate, ctx) {
						kernel.agentManager.spawn(
							pi as unknown as Parameters<KernelInstance["agentManager"]["spawn"]>[0],
							ctx as unknown as Parameters<KernelInstance["agentManager"]["spawn"]>[1],
							"worker",
							`Child of ${params.label}.`,
							{ description: `child of ${params.label}`, isBackground: true, workingDir: root },
						);
						return { content: [{ type: "text", text: "started" }], details: {} };
					},
				});
			};
			kernel = createKernel({
				id: "spawn-agent-trace-headers",
				db: handle.db,
				catalog: { roots: [catalogRoot] },
				sharedTools: () => [spawnChild],
				piSessionsDir: join(root, "pi-sessions"),
				piAgentDir,
				logger: quietLogger,
				...(maxBackgroundAgents !== undefined && { concurrency: { maxBackgroundAgents } }),
			});
			return (await kernel.container({ kind: "session", key: ["trace-headers"] })).id;
		}

		test("a tagged spawn and its subagent send all 6 X-Trace-* headers on each request", async () => {
			const containerId = await stubKernel((index) =>
				responsesStream([index === 0 ? toolCallItem("spawn_child") : textItem("done")]),
			);
			const result = await kernel.spawnAgent("parent", "Spawn the child.", null, {
				workingDir: root,
				containerId,
				traceTags: TRACE_TAGS_FIXTURE,
			});
			expect(result.responseText).toBe("done");
			// Parent turn 1 (tool call), the subagent's turn, parent turn 2.
			expect(stub.received).toEqual([TRACE_HEADERS, TRACE_HEADERS, TRACE_HEADERS]);
		});

		test("an untagged run sends no X-Trace-* header, and a run outside a loop sends 5", async () => {
			const containerId = await stubKernel(() => responsesStream([textItem("done")]));
			await kernel.spawnAgent("worker", "Say done.", null, { workingDir: root, containerId });
			const { loop_path: _loopPath, ...outsideLoop } = TRACE_TAGS_FIXTURE;
			await kernel.spawnAgent("worker", "Say done.", null, { workingDir: root, containerId, traceTags: outsideLoop });
			const { "x-trace-loop-path": _loopHeader, ...fiveHeaders } = TRACE_HEADERS;
			expect(stub.received).toEqual([{}, fiveHeaders]);
		});

		test("a queued background child sends its own parent's tags, not the tags of the run that drains the queue", async () => {
			// One background slot. Parent A's child takes it and is held open, so
			// the children of B (tagged) and C (untagged) queue. Each queued child
			// then starts from the completion of the child before it.
			let release!: () => void;
			const firstChildHeld = new Promise<void>((resolve) => {
				release = resolve;
			});
			const childHeaders: Record<string, Record<string, string>> = {};
			const containerId = await stubKernel(async (index, body) => {
				const child = /Child of (\w)\./.exec(body)?.[1];
				if (child) {
					childHeaders[child] = stub.received[index]!;
					if (child === "A") await firstChildHeld;
					return responsesStream([textItem("done")]);
				}
				if (body.includes("function_call_output")) return responsesStream([textItem("done")]);
				const parent = /Parent (\w)\./.exec(body)![1]!;
				return responsesStream([toolCallItem("spawn_background", { label: parent })]);
			}, 1);
			const runParent = (label: string, traceTags?: { engine: string }) =>
				kernel.spawnAgent("parent", `Parent ${label}.`, null, {
					workingDir: root,
					containerId,
					...(traceTags && { traceTags }),
				});
			await runParent("A", { engine: "engine-A" });
			await runParent("B", { engine: "engine-B" });
			await runParent("C");
			release();
			await kernel.agentManager.waitForAll();
			expect(childHeaders).toEqual({
				A: { "x-trace-engine": "engine-A" },
				B: { "x-trace-engine": "engine-B" },
				C: {},
			});
		});
	});
});
