import { expect, spyOn, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate } from "node:timers/promises";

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

test("shutdown leaves an in-flight prompt-edit container with a terminal status and end time", async () => {
	const dir = mkdtempSync(join(tmpdir(), "core-prompt-edit-"));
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
		const release = Promise.withResolvers<void>();
		const spawn = spyOn(trace.kernel, "spawnAgent").mockImplementation(async (name, _prompt, _ctx, options) => {
			promptEditSharedTools({ name, model: "test", description: "", variables: {}, tools: [] });
			if (!options?.containerId) throw new Error("missing trace container");
			entered.resolve(options.containerId);
			await release.promise;
			return {
				responseText: "Finished.", aborted: false,
				get session(): never { throw new Error("No model session in this fixture"); },
			};
		});
		const sessions = createCorePromptEditSessions(owner, {
			workingDir: dir, sessionRoot: join(dir, "sessions"), spawnKernel: trace.kernel,
		});
		let closed = false;
		try {
			const created = await sessions.createSession("prompt-editor", { instruction: "Edit the text." });
			if (!created.ok) throw new Error(created.reason);
			const id = await entered.promise;
			sessions.disposeAll();
			await trace.close();
			closed = true;
			release.resolve();
			await setImmediate();

			const reader = openKernelDatabaseReadOnly(trace.dbPath);
			try {
				const row = await getContainer(reader.db, id);
				expect({ status: row?.status, endedAt: row?.endedAt }).toEqual({
					status: expect.stringMatching(/^(done|error|aborted)$/),
					endedAt: expect.any(String),
				});
			} finally {
				reader.close();
			}
		} finally {
			spawn.mockRestore();
			if (!closed) {
				sessions.disposeAll();
				await trace.close();
			}
		}
	} finally {
		owner.dispose();
		ownerDb.close();
		rmSync(dir, { recursive: true, force: true });
	}
});
