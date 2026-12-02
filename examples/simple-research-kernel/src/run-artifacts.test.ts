// A bun test: the store opens its database with bun:sqlite, which vitest cannot load.
import { expect, spyOn, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ensureKernelObservabilitySchema, openKernelDatabase } from "@codecaine-ai/agent-kernel-db";
import { RunDetails } from "./_components/ResearchWorkspace/_components/RunDetails";
import { viewMarkup } from "./testing/markup";
import type { KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";
import type { ResearchRunSummary } from "./shared/types";

/** The nearest node_modules above this file that holds the kernel: the repo's, or a core workspace root's. */
function kernelNodeModules(): string {
	for (let dir = import.meta.dir; dir !== dirname(dir); dir = dirname(dir)) {
		if (existsSync(join(dir, "node_modules", "@codecaine-ai", "agent-kernel"))) return join(dir, "node_modules");
	}
	throw new Error("No node_modules holds @codecaine-ai/agent-kernel");
}

function session(root: string, id: string, updatedAt: string): KernelTraceSessionSummary {
	return {
		id, containerId: id, kind: "session", label: id, topic: null, status: "active",
		phase: "research", createdAt: null, updatedAt, piSessionCount: 0, eventCount: 1,
		latestEventAt: updatedAt, metadata: { sessionDir: join(root, id) },
	};
}

type Store = InstanceType<typeof import("./simple-research-kernel-store").SimpleResearchKernelStore>;

/** Runs `body` with a store whose module sits in a fresh temp root, then removes the root. */
async function withStore(body: (store: Store, root: string) => Promise<void>): Promise<void> {
	const root = mkdtempSync(join(tmpdir(), "research-artifacts-"));
	const database = openKernelDatabase({ path: ":memory:" });
	try {
		// The store locates seed and session data relative to its module.
		const src = join(root, "src");
		mkdirSync(src);
		const storeFile = "simple-research-kernel-store.ts";
		copyFileSync(join(import.meta.dir, storeFile), join(src, storeFile));
		symlinkSync(join(import.meta.dir, "agent-catalog"), join(src, "agent-catalog"), "dir");
		symlinkSync(join(import.meta.dir, "lib"), join(src, "lib"), "dir");
		symlinkSync(kernelNodeModules(), join(root, "node_modules"), "dir");
		const { SimpleResearchKernelStore }: typeof import("./simple-research-kernel-store") =
			await import(join(src, storeFile));
		await ensureKernelObservabilitySchema(database.db);
		const store = new SimpleResearchKernelStore({ db: database.db });
		try {
			await body(store, root);
		} finally {
			store.kernel.dispose();
		}
	} finally {
		database.close();
		rmSync(root, { recursive: true, force: true });
	}
}

function writeScoutReports(root: string, id: string, files: string[]): void {
	const scouts = join(root, id, "research-memory", "scout-reports");
	mkdirSync(scouts, { recursive: true });
	for (const file of files) writeFileSync(join(scouts, file), file);
}

test("the active run keeps its scout report count when another session updates", () =>
	withStore(async (store, root) => {
		const a = session(root, "A", "2026-01-01T00:00:00Z");
		const b = session(root, "B", "2026-01-02T00:00:00Z");
		writeScoutReports(root, "A", ["alpha.md", "beta.md"]);

		const activeRun: ResearchRunSummary = {
			id: "run-A", containerId: a.containerId, sessionSlug: "A", prompt: "Research A",
			status: "running", startedAt: "2026-01-01T00:00:00Z", completedAt: null, error: null,
		};
		for (const traces of [[a, b], [b, a]]) {
			const info = await store.getResearchInfo(traces);
			const html = await viewMarkup((h) =>
				RunDetails(h, { info, selectedTrace: a, activeRun, activeRunError: null, canOpenTrace: false, onOpenTrace: "ClickedOpenTrace" })
			);
			const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
			expect(text).toContain("2 scout reports");
		}

		const { scoutReportCounts: _counts, ...legacyInfo } = await store.getResearchInfo([a, b]);
		const legacyPanel = await viewMarkup((h) =>
			RunDetails(h, { info: legacyInfo, selectedTrace: b, activeRun: null, activeRunError: null, canOpenTrace: false, onOpenTrace: "ClickedOpenTrace" })
		);
		expect(legacyPanel.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")).toContain("Unavailable scout reports");

		const historicalMemory = join(root, "B", "research-memory");
		mkdirSync(historicalMemory, { recursive: true });
		writeFileSync(join(historicalMemory, "scout-reports"), "not a directory");

		const info = await store.getResearchInfo([a, b]);
		expect(info.artifacts.scoutReports).toHaveLength(2);
		expect(info.scoutReportCounts).toEqual([{ containerId: "A", count: 2 }]);
		await expect(store.getResearchInfo([b, a])).rejects.toMatchObject({ code: "ENOTDIR" });
	}));

test("scout report counts keep the trace order and skip only an unreadable historical folder", () =>
	withStore(async (store, root) => {
		const traces = ["A", "B", "C", "D"].map((id, i) => session(root, id, `2026-01-0${i + 1}T00:00:00Z`));
		writeScoutReports(root, "A", ["alpha.md", "beta.md"]);
		writeScoutReports(root, "C", ["gamma.md", "README.md", "notes.txt"]);
		mkdirSync(join(root, "B", "research-memory"), { recursive: true });
		writeFileSync(join(root, "B", "research-memory", "scout-reports"), "not a directory");
		const warn = spyOn(console, "warn").mockImplementation(() => {});
		try {
			const info = await store.getResearchInfo(traces);
			expect(info.scoutReportCounts).toEqual([
				{ containerId: "A", count: 2 },
				{ containerId: "C", count: 1 },
				{ containerId: "D", count: 0 },
			]);
			expect(warn).toHaveBeenCalledTimes(1);
			expect(String(warn.mock.calls[0]?.[0])).toMatch(/^Could not count scout reports for research session B: ENOTDIR/);
		} finally {
			warn.mockRestore();
		}
	}));
