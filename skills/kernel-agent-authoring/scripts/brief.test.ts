import { expect, test } from "bun:test";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

test("the authoring brief resolves legacy relative roots from the requested project", () => {
	const root = mkdtempSync(join(tmpdir(), "authoring-brief-"));
	try {
		const project = join(root, "project");
		const cwd = join(root, "decoy");
		const fixture = resolve(import.meta.dir, "../../../packages/tui/test-fixtures/catalog/state-echo");
		for (const dir of [project, cwd]) {
			const bundle = join(dir, "catalog", "state-echo");
			mkdirSync(bundle, { recursive: true });
			cpSync(join(fixture, "prompt.json"), join(bundle, "prompt.json"));
			writeFileSync(join(bundle, "agent.json"), JSON.stringify({
				name: "state-echo",
				description: dir === project ? "Requested project bundle" : "Decoy bundle",
				model: "mock/brief-test",
			}));
		}
		mkdirSync(join(project, ".agent-kernel"));
		writeFileSync(join(project, ".agent-kernel", "kernel.json"), JSON.stringify({
			kernelId: "brief-test",
			catalogRoots: ["catalog"],
		}));

		const result = Bun.spawnSync({
			cmd: [process.execPath, join(import.meta.dir, "brief.ts"), project, "state-echo"],
			cwd,
		});
		expect(result.exitCode).toBe(0);
		expect(result.stdout.toString()).toContain("Requested project bundle");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
