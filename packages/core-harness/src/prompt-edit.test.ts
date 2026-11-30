import { expect, spyOn, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";

import { createKernel } from "@codecaine-ai/agent-kernel";
import {
	ensureKernelObservabilitySchema,
	getContainer,
	listTraceEventsForContainer,
	openKernelDatabase,
	openKernelDatabaseReadOnly,
} from "@codecaine-ai/agent-kernel-db";
import { createToolCallEndEvent } from "@codecaine-ai/agent-kernel-protocol";
import {
	bootPromptEditTraceKernel,
	createCorePromptEditSessions,
	promptEditSharedTools,
} from "./prompt-edit";

test("closing the prompt-edit trace kernel persists a queued tool event", async () => {
	const root = mkdtempSync(join(tmpdir(), "prompt-edit-trace-"));
	try {
		const boot = await bootPromptEditTraceKernel({
			promptKitAgentRoot: root,
			promptEditorCatalogDir: root,
			promptEditorCatalogPresent: true,
			piAgentDir: root,
			promptEditorModel: "test",
		});
		if (!boot) throw new Error("Expected the prompt-edit trace kernel to boot");
		const container = await boot.kernel.container({ kind: "session", key: ["prompt-edit", "1"] });
		const event = createToolCallEndEvent({ containerId: container.id }, "read", "call-1");
		boot.kernel.traceWriter.submit(event);
		await boot.close();

		const reader = openKernelDatabase({ path: boot.dbPath });
		try {
			const events = await listTraceEventsForContainer(reader.db, container.id);
			expect(events.map((row) => row.eventId)).toContain(event.eventId);
		} finally {
			reader.close();
		}
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

function writeEditorCatalog(dir: string): string {
	const catalog = join(dir, "catalog");
	const bundle = join(catalog, "prompt-editor");
	mkdirSync(bundle, { recursive: true });
	writeFileSync(join(bundle, "agent.json"), JSON.stringify({
		$schema: "agent-kernel/agent-v1", name: "prompt-editor", model: "test",
		description: "Fixture editor.", variables: {},
	}));
	writeFileSync(join(bundle, "prompt.json"), JSON.stringify({
		kind: "prompt", schemaVersion: "prompt-kit/v1", id: "editor-prompt",
		nodes: [{ type: "paragraph", id: "goal", content: ["Edit the text."] }],
	}));
	return catalog;
}

test.each([
	["shutdown leaves an in-flight prompt-edit container with a terminal status and end time", false],
	["shutdown leaves the prompt-edit container aborted when the editor later rejects", true],
] as const)(
	"%s",
	async (_name, rejects) => {
		const dir = mkdtempSync(join(tmpdir(), "core-prompt-edit-"));
		const catalog = writeEditorCatalog(dir);

		const ownerDb = openKernelDatabase({ path: join(dir, "owner.db") });
		const owner = createKernel({ catalog: { roots: [catalog] }, db: ownerDb.db });
		try {
			await ensureKernelObservabilitySchema(ownerDb.db);
			const trace = await bootPromptEditTraceKernel({
				promptKitAgentRoot: join(dir, "trace"), promptEditorCatalogDir: catalog,
				promptEditorCatalogPresent: true, piAgentDir: dir, promptEditorModel: "test",
			});
			if (!trace) throw new Error("missing trace kernel");
			const entered = Promise.withResolvers<string>();
			const result = {
				responseText: "Finished.", aborted: false,
				get session(): never { throw new Error("No model session in this fixture"); },
			};
			const editor = Promise.withResolvers<typeof result>();
			const spawn = spyOn(trace.kernel, "spawnAgent").mockImplementation((name, _prompt, _ctx, options) => {
				promptEditSharedTools({ name, model: "test", description: "", variables: {}, tools: [] });
				if (!options?.containerId) throw new Error("missing trace container");
				entered.resolve(options.containerId);
				return editor.promise;
			});
			const sessions = createCorePromptEditSessions(owner, {
				workingDir: dir, sessionRoot: join(dir, "sessions"), spawnKernel: trace.kernel,
			});
			let closed = false;
			try {
				const created = await sessions.createSession("prompt-editor", { instruction: "Edit the text." });
				if (!created.ok) throw new Error(created.reason);
				const id = await entered.promise;
				await sessions.shutdown();
				await trace.close();
				closed = true;
				if (rejects) editor.reject(new Error("Editor failed after shutdown"));
				else editor.resolve(result);
				await editor.promise.catch(() => undefined);

				const reader = openKernelDatabaseReadOnly(trace.dbPath);
				try {
					const row = await getContainer(reader.db, id);
					expect({ status: row?.status, endedAt: row?.endedAt }).toEqual({
						status: "aborted",
						endedAt: expect.any(String),
					});
				} finally {
					reader.close();
				}
			} finally {
				editor.resolve(result);
				spawn.mockRestore();
				if (!closed) {
					try {
						await sessions.shutdown();
					} finally {
						await trace.close();
					}
				}
			}
		} finally {
			owner.dispose();
			ownerDb.close();
			rmSync(dir, { recursive: true, force: true });
		}
	},
);

test.each(["done", "error"] as const)(
	"persists %s when a SQLite writer briefly blocks prompt-edit finalization",
	async (status) => {
		const dir = mkdtempSync(join(tmpdir(), "core-prompt-edit-busy-"));
		const catalog = writeEditorCatalog(dir);
		const path = join(dir, "trace.db");
		const trace = new Database(path);
		trace.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON");
		let onQuery: (() => void) | undefined;
		const db = drizzle(trace, { logger: { logQuery: () => onQuery?.() } });
		const kernel = createKernel({ catalog: { roots: [catalog] }, db });
		const entered = Promise.withResolvers<string>();
		const result = {
			responseText: "Finished.", aborted: false,
			get session(): never { throw new Error("No model session in this fixture"); },
		};
		const editor = Promise.withResolvers<typeof result>();
		const spawn = spyOn(kernel, "spawnAgent").mockImplementation((name, _prompt, _ctx, options) => {
			promptEditSharedTools({ name, model: "test", description: "", variables: {}, tools: [] });
			if (!options?.containerId) throw new Error("missing trace container");
			entered.resolve(options.containerId);
			return editor.promise;
		});
		const sessions = createCorePromptEditSessions(kernel, {
			workingDir: dir, sessionRoot: join(dir, "sessions"),
		});
		const editorError = new Error("Fixture editor failed");
		try {
			await ensureKernelObservabilitySchema(db);
			const created = await sessions.createSession("prompt-editor", { instruction: "Edit the text." });
			if (!created.ok) throw new Error(created.reason);
			const id = await entered.promise;
			const settled = Promise.withResolvers<string | undefined>();
			sessions.subscribe(created.state.sessionId, (event) => {
				if (event.type === "agent-turn" && event.phase !== "started") {
					settled.resolve(event.error);
				}
			});
			const writer = new Database(path);
			try {
				writer.exec("BEGIN IMMEDIATE");
				const attempted = Promise.withResolvers<void>();
				onQuery = attempted.resolve;
				if (status === "error") editor.reject(editorError);
				else editor.resolve(result);
				// Drizzle executes the SQLite statement synchronously after logging.
				// The writer lock is still held when that first statement runs.
				await attempted.promise;
			} finally {
				onQuery = undefined;
				writer.close();
			}
			const turnError = await settled.promise;
			const reader = openKernelDatabaseReadOnly(path);
			try {
				const row = await getContainer(reader.db, id);
				expect({ status: row?.status, endedAt: row?.endedAt, turnError }).toEqual({
					status,
					endedAt: expect.any(String),
					turnError: status === "error" ? editorError.message : undefined,
				});
				await sessions.shutdown();
				expect(await getContainer(reader.db, id)).toEqual(row);
			} finally {
				reader.close();
			}
		} finally {
			editor.resolve(result);
			spawn.mockRestore();
			try {
				await sessions.shutdown();
			} finally {
				kernel.dispose();
				await kernel.traceWriter.flush();
				trace.close();
				rmSync(dir, { recursive: true, force: true });
			}
		}
	},
);
