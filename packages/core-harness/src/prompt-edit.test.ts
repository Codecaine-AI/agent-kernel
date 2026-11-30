import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, test } from "bun:test";
import { listTraceEventsForContainer, openKernelDatabase } from "@codecaine-ai/agent-kernel-db";
import { createToolCallEndEvent } from "@codecaine-ai/agent-kernel-protocol";

import { bootPromptEditTraceKernel } from "./prompt-edit";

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
