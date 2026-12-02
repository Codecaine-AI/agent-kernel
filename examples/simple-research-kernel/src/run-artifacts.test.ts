import { expect, it } from "@effect/vitest"
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { ensureKernelObservabilitySchema, openKernelDatabase } from "@codecaine-ai/agent-kernel-db";
import { RunDetails } from "./_components/ResearchWorkspace/_components/RunDetails";
import type { KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";
import type { ResearchRunSummary } from "./shared/types";

function session(root: string, id: string, updatedAt: string): KernelTraceSessionSummary {
	return {
		id, containerId: id, kind: "session", label: id, topic: null, status: "active",
		phase: "research", createdAt: null, updatedAt, piSessionCount: 0, eventCount: 1,
		latestEventAt: updatedAt, metadata: { sessionDir: join(root, id) },
	};
}

it("the active run keeps its scout report count when another session updates", async () => {
	const root = mkdtempSync(join(tmpdir(), "research-artifacts-"));
	const database = openKernelDatabase({ path: ":memory:" });
	try {
		// The store locates seed and session data relative to its module.
		const src = join(root, "src");
		mkdirSync(src);
		const storeFile = "simple-research-kernel-store.ts";
		copyFileSync(join(import.meta.dir, storeFile), join(src, storeFile));
		symlinkSync(join(import.meta.dir, "agent-catalog"), join(src, "agent-catalog"), "dir");
		symlinkSync(resolve(import.meta.dir, "../../../node_modules"), join(root, "node_modules"), "dir");
		const { SimpleResearchKernelStore }: typeof import("./simple-research-kernel-store") =
			await import(join(src, storeFile));
		await ensureKernelObservabilitySchema(database.db);
		const store = new SimpleResearchKernelStore({ db: database.db });
		try {
			const a = session(root, "A", "2026-01-01T00:00:00Z");
			const b = session(root, "B", "2026-01-02T00:00:00Z");
			const scouts = join(root, "A", "research-memory", "scout-reports");
			mkdirSync(scouts, { recursive: true });
			for (const file of ["alpha.md", "beta.md"]) writeFileSync(join(scouts, file), file);

			const activeRun: ResearchRunSummary = {
				id: "run-A", containerId: a.containerId, sessionSlug: "A", prompt: "Research A",
				status: "running", startedAt: "2026-01-01T00:00:00Z", completedAt: null, error: null,
			};
			for (const traces of [[a, b], [b, a]]) {
				const info = await store.getResearchInfo(traces);
				const html = renderToStaticMarkup(
					<RunDetails info={info} selectedTrace={a} activeRun={activeRun}
						activeRunError={null} canOpenTrace={false} onOpenTrace={() => {}} />
				);
				const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
				expect(text).toContain("2 scout reports");
			}

			const { scoutReportCounts: _counts, ...legacyInfo } = await store.getResearchInfo([a, b]);
			const legacyPanel = renderToStaticMarkup(
				<RunDetails info={legacyInfo} selectedTrace={b} activeRun={null}
					activeRunError={null} canOpenTrace={false} onOpenTrace={() => {}} />
			);
			expect(legacyPanel.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain("Unavailable scout reports");

			const historicalMemory = join(root, "B", "research-memory");
			mkdirSync(historicalMemory, { recursive: true });
			writeFileSync(join(historicalMemory, "scout-reports"), "not a directory");

			const info = await store.getResearchInfo([a, b]);
			expect(info.artifacts.scoutReports).toHaveLength(2);
			expect(info.scoutReportCounts).toEqual([{ containerId: "A", count: 2 }]);
			await expect(store.getResearchInfo([b, a])).rejects.toMatchObject({ code: "ENOTDIR" });
		} finally {
			store.kernel.dispose();
		}
	} finally {
		database.close();
		rmSync(root, { recursive: true, force: true });
	}
});
