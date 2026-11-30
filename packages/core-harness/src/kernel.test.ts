import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bootCoreKernel, REPO_ROOT } from "./kernel";

test("a relocated checkout boots with its own catalog", async () => {
	const rootDir = mkdtempSync(join(tmpdir(), "core-checkout-"));
	try {
		symlinkSync(join(REPO_ROOT, "catalog"), join(rootDir, "catalog"), "dir");
		const init = () => Bun.spawnSync(
			[process.execPath, join(import.meta.dir, "init-manifest.ts"), rootDir],
			{ cwd: tmpdir() },
		);
		expect(init().exitCode).toBe(0);

		const boot = await bootCoreKernel({
			rootDir,
			piAgentDir: join(rootDir, "pi-agent"),
		});
		try {
			expect(boot.catalogRoots).toEqual([join(rootDir, "catalog")]);
			expect((await boot.kernel.registry()).get("context-editor").name).toBe("context-editor");
			expect(boot.dbPath).toBe(join(rootDir, ".agent-kernel", "trace.db"));
		} finally {
			boot.kernel.dispose();
			boot.closeDatabase();
		}

		const manifestPath = join(rootDir, ".agent-kernel", "kernel.json");
		const authored = '{"kernelId":"custom","displayName":"Custom","piSessionsDir":"sessions"}\n';
		writeFileSync(manifestPath, authored);
		expect(init().exitCode).toBe(0);
		expect(readFileSync(manifestPath, "utf8")).toBe(authored);
	} finally {
		rmSync(rootDir, { recursive: true, force: true });
	}
});
