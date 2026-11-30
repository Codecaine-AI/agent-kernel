import { existsSync } from "node:fs";
import { link, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { kernelManifestPath, type KernelManifest } from "@codecaine-ai/agent-kernel-db";
import template from "../../../.agent-kernel/kernel.template.json";

const rootDir = resolve(process.argv[2] ?? join(import.meta.dir, "../../.."));
const path = kernelManifestPath(rootDir);

async function createManifest(): Promise<boolean> {
	if (existsSync(path)) return false;

	const kernelRoot = resolve(rootDir, template.kernelRoot);
	const manifest: KernelManifest = {
		...template,
		manifestVersion: 2,
		kernelRoot,
		dbPath: resolve(kernelRoot, template.dbPath),
		catalogRoots: template.catalogRoots.map((root) => resolve(rootDir, root)),
		piSessionsDir: resolve(rootDir, template.piSessionsDir),
	};

	const directory = dirname(path);
	await mkdir(directory, { recursive: true });
	const stagingDir = await mkdtemp(join(directory, ".manifest-"));
	try {
		const stagedPath = join(stagingDir, "kernel.json");
		await writeFile(stagedPath, `${JSON.stringify(manifest, null, 2)}\n`);
		// Publish the complete manifest without replacing concurrent or authored data.
		await link(stagedPath, path);
		return true;
	} catch (error) {
		if (error instanceof Error && "code" in error && error.code === "EEXIST") return false;
		throw error;
	} finally {
		await rm(stagingDir, { recursive: true, force: true });
	}
}

console.log(await createManifest() ? `Created ${path}` : `Kept existing ${path}`);
