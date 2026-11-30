import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootCoreKernel, REPO_ROOT } from "./kernel";

test("a relocated checkout boots with its own catalog", async () => {
	const rootDir = mkdtempSync(join(tmpdir(), "core-checkout-"));
	try {
		const manifestPath = ".agent-kernel/kernel.json";
		const manifest = JSON.parse(readFileSync(join(REPO_ROOT, manifestPath), "utf8"));
		mkdirSync(join(rootDir, ".agent-kernel"));
		symlinkSync(join(REPO_ROOT, "catalog"), join(rootDir, "catalog"), "dir");
		writeFileSync(join(rootDir, manifestPath), JSON.stringify({
			...manifest,
			piSessionsDir: join(rootDir, "pi-sessions"),
		}));

		const boot = await bootCoreKernel({
			rootDir,
			dbPath: join(rootDir, "trace.db"),
			piAgentDir: join(rootDir, "pi-agent"),
		});
		try {
			expect(boot.catalogRoots).toContain(join(rootDir, "catalog"));
		} finally {
			boot.kernel.dispose();
			boot.closeDatabase();
		}
	} finally {
		rmSync(rootDir, { recursive: true, force: true });
	}
});
