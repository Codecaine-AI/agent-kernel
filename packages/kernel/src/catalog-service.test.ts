/**
 * Service-level tests for the kernel catalog service: disk-freshness of
 * prompt.json (out-of-band rewrites hot-swap in and register "disk-sync"
 * revisions) and the context preview block on agent detail. A real registry
 * over a temp agent-catalog directory + a temp SQLite kernel db, like the
 * catalog API tests; temp dirs live under import.meta.dir so context.ts
 * sidecar fixtures resolve their package imports.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
	ensureKernelObservabilitySchema,
	kernelDatabasePath,
	listPromptRevisionsForAgent,
	openKernelDatabase,
	type KernelDatabaseHandle,
} from "@codecaine-ai/agent-kernel-db";
import {
	canonicalizePrompt,
	hashPrompt,
	PROMPT_KIT_SCHEMA_VERSION,
	type PromptDocument,
} from "@codecaine-ai/prompt-kit";

import {
	buildRegistry,
	registerPromptRevisions,
	syncAgentPromptFromDisk,
	type AgentRegistry,
} from "./agent-registry";
import {
	createKernelCatalogService,
	type KernelCatalogService,
} from "./catalog-service";
import { createDefaultCatalog, type Loader } from "./context";

const AGENT_NAME = "catalog-service-agent";

function makePromptDocument(paragraphs: string[]): PromptDocument {
	return {
		kind: "prompt",
		schemaVersion: PROMPT_KIT_SCHEMA_VERSION,
		id: "catalog-service-prompt",
		title: "Catalog Service Test",
		nodes: [
			{
				type: "section",
				id: "sec-purpose",
				tag: "purpose",
				children: paragraphs.map((text, index) => ({
					type: "paragraph",
					id: `para-${index}`,
					content: [text],
				})),
			},
		],
	} as PromptDocument;
}

const manifest = {
	$schema: "agent-kernel/agent-v1",
	name: AGENT_NAME,
	description: "Agent fixture for catalog service tests.",
	model: "test-model-alias",
	variables: {
		focus: { default: "default-focus", description: "Assigned focus." },
	},
};

/**
 * context.ts sidecar fixture: one static text input plus one custom-kind
 * input whose loader resolves "empty" without live session data. assemble()
 * joins whatever content the builder hands it, so placeholder substitution
 * is directly observable in the rendered preview.
 */
const CONTEXT_TS = `import { defineContext } from "@codecaine-ai/agent-kernel/agent-definition";

export const context = defineContext({
  loaders: [
    { kind: "text", content: "STATIC-PREVIEW-TEXT", label: "static-note" },
    { kind: "session-notes", ref: "notes" }
  ],
  assemble(loaded) {
    return loaded.map((input) => input.content).join("\\n");
  }
});
`;

/**
 * state.ts sidecar fixture: seed answers the explicit prior (the fixture's
 * `state`) verbatim, or an initial state read off ctx.variables — so both the
 * fixture-state seeding path and the variables overlay are observable in the
 * rendered preview.
 */
const STATE_TS = `import { defineState } from "@codecaine-ai/agent-kernel/agent-definition";

export const state = defineState({
  seed: (ctx, prior) => prior ?? { focus: ctx.variables.focus, turns: 0 },
  update: (s) => s,
  render: (s) => ({
    messages: [{ role: "user", content: [{ type: "text", text: "<state focus=\\"" + s.focus + "\\" turns=\\"" + s.turns + "\\"/>" }], timestamp: 1 }],
    stateMessageCount: 1
  })
});
`;

/** A contract-complete state.ts whose render throws (the degrade path). */
const THROWING_STATE_TS = `import { defineState } from "@codecaine-ai/agent-kernel/agent-definition";

export const state = defineState({
  seed: () => ({}),
  update: (s) => s,
  render: () => { throw new Error("render bug"); }
});
`;

/** Custom loader kind: "ok" only when live session data is present. */
const sessionNotesLoader: Loader = {
	kind: "session-notes",
	resolve: async (_decl, ctx) => {
		if (!ctx.sessionData) {
			return { status: "empty", content: "", bytes: 0, hash: "" };
		}
		const content = "live session notes";
		return {
			status: "ok",
			content,
			bytes: Buffer.byteLength(content, "utf8"),
			hash: "",
		};
	},
};

let dir: string;
let catalogRoot: string;
let agentDir: string;
let promptFile: string;
let handle: KernelDatabaseHandle;
let registry: AgentRegistry;
let service: KernelCatalogService;
let originalDocument: PromptDocument;
// Monotonic mtime source: mtimeMs granularity can swallow rapid successive
// writes, so every rewrite stamps an explicitly increasing timestamp.
let mtimeTick: number;

function writePromptFile(content: string): void {
	writeFileSync(promptFile, content, "utf8");
	mtimeTick += 1000;
	const stamp = new Date(mtimeTick);
	utimesSync(promptFile, stamp, stamp);
}

async function bootFixture(
	opts: {
		contextTs?: string;
		stateTs?: string;
		/** state/fixtures/<name> → raw file content. */
		fixtures?: Record<string, string>;
	} = {},
): Promise<void> {
	dir = mkdtempSync(join(import.meta.dir, ".catalog-service-test-"));
	catalogRoot = join(dir, "agent-catalog");
	agentDir = join(catalogRoot, AGENT_NAME);
	mkdirSync(agentDir, { recursive: true });

	originalDocument = makePromptDocument(["You are the catalog service test agent."]);
	writeFileSync(join(agentDir, "agent.json"), `${JSON.stringify(manifest, null, "\t")}\n`, "utf8");
	writeFileSync(join(agentDir, "prompt.json"), canonicalizePrompt(originalDocument), "utf8");
	if (opts.contextTs) {
		writeFileSync(join(agentDir, "context.ts"), opts.contextTs, "utf8");
	}
	if (opts.stateTs) {
		writeFileSync(join(agentDir, "state.ts"), opts.stateTs, "utf8");
	}
	if (opts.fixtures) {
		mkdirSync(join(agentDir, "state", "fixtures"), { recursive: true });
		for (const [name, content] of Object.entries(opts.fixtures)) {
			writeFileSync(join(agentDir, "state", "fixtures", name), content, "utf8");
		}
	}
	promptFile = join(agentDir, "prompt.json");
	mtimeTick = Date.now() + 5000;

	handle = openKernelDatabase({ path: kernelDatabasePath(dir) });
	await ensureKernelObservabilitySchema(handle.db);

	registry = await buildRegistry({ roots: [catalogRoot] });
	await registerPromptRevisions(handle.db, registry);

	service = createKernelCatalogService({
		registry: async () => registry,
		db: () => handle.db,
		contextCatalog: () => {
			const catalog = createDefaultCatalog();
			catalog.register(sessionNotesLoader);
			return catalog;
		},
	});
}

afterEach(() => {
	handle.close();
	rmSync(dir, { recursive: true, force: true });
});

describe("catalog service disk-freshness (prompt.json rewritten out-of-band)", () => {
	beforeEach(() => bootFixture());

	test("getAgentDetail / listAgents serve the rewritten prompt and record a disk-sync revision", async () => {
		const edited = makePromptDocument([
			"You are the catalog service test agent.",
			"Prefer terse answers.",
		]);
		writePromptFile(canonicalizePrompt(edited));

		const detail = await service.getAgentDetail(AGENT_NAME);
		expect(detail?.promptHash).toBe(hashPrompt(edited));
		expect(detail?.rendered).toContain("Prefer terse answers.");

		// The registry entry was hot-swapped: the next spawn freezes this prompt.
		expect(registry.get(AGENT_NAME).promptHash).toBe(hashPrompt(edited));

		const revisions = await service.listRevisions(AGENT_NAME);
		const sources = (revisions ?? []).map((row) => [row.hash, row.source]);
		expect(sources).toContainEqual([hashPrompt(originalDocument), "registry-boot"]);
		expect(sources).toContainEqual([hashPrompt(edited), "disk-sync"]);

		const listed = await service.listAgents();
		expect(listed).toHaveLength(1);
		expect(listed[0]!.promptHash).toBe(hashPrompt(edited));
	});

	test("revision history recovers a disk edit after a failed revision write", async () => {
		const edited = makePromptDocument(["Edited outside the catalog."]);
		const hash = hashPrompt(edited);
		writePromptFile(canonicalizePrompt(edited));

		handle.db.run("PRAGMA query_only = ON");
		// The first read can surface the write error. Recovery must not need another edit.
		await service.getAgentDetail(AGENT_NAME).catch(() => undefined);
		expect((await service.getAgentDetail(AGENT_NAME))?.promptHash).toBe(hash);
		expect(await service.listRevisions(AGENT_NAME)).toEqual([
			expect.objectContaining({ hash: hashPrompt(originalDocument), source: "registry-boot" }),
		]);
		handle.db.run("PRAGMA query_only = OFF");

		const [firstRead, secondRead] = await Promise.all([
			service.listRevisions(AGENT_NAME),
			service.listRevisions(AGENT_NAME),
		]);
		expect(firstRead?.filter((row) => row.hash === hash)).toEqual([
			expect.objectContaining({ hash, source: "disk-sync" }),
		]);
		expect(secondRead).toEqual(firstRead);
	});

	test("a rejected disk revision does not block a later edit or change history order after recovery", async () => {
		const first = makePromptDocument(["First external edit."]);
		const second = makePromptDocument(["Second external edit."]);
		const firstHash = hashPrompt(first);
		const secondHash = hashPrompt(second);
		handle.db.run(`
			CREATE TRIGGER reject_first_revision BEFORE INSERT ON prompt_revisions
			WHEN NEW.hash = '${firstHash}'
			BEGIN SELECT RAISE(ABORT, 'first revision rejected'); END
		`);

		writePromptFile(canonicalizePrompt(first));
		await expect(service.getAgentDetail(AGENT_NAME)).rejects.toThrow();
		expect((await service.listAgents())[0]!.promptHash).toBe(firstHash);

		writePromptFile(canonicalizePrompt(second));
		expect((await service.getAgentDetail(AGENT_NAME))?.promptHash).toBe(secondHash);
		const partial = await service.listRevisions(AGENT_NAME);
		expect(partial?.map((row) => row.hash)).toContain(secondHash);
		expect(partial?.map((row) => row.hash)).not.toContain(firstHash);

		handle.db.run("DROP TRIGGER reject_first_revision");
		const recovered = await service.listRevisions(AGENT_NAME);
		expect(recovered?.filter((row) => row.source === "disk-sync").map((row) => row.hash))
			.toEqual([secondHash, firstHash]);
		expect(await service.listRevisions(AGENT_NAME)).toEqual(recovered);
	});

	test("a mid-edit invalid file serves the cached prompt without throwing, then recovers", async () => {
		writePromptFile("{ half-written garbag");

		const detail = await service.getAgentDetail(AGENT_NAME);
		expect(detail?.promptHash).toBe(hashPrompt(originalDocument));
		expect((await service.listAgents())[0]!.promptHash).toBe(hashPrompt(originalDocument));
		const revisions = await listPromptRevisionsForAgent(handle.db, AGENT_NAME);
		expect(revisions.map((row) => row.source)).toEqual(["registry-boot"]);

		// The edit completes: the next read picks up the finished document.
		const finished = makePromptDocument(["Finished edit."]);
		writePromptFile(canonicalizePrompt(finished));
		const fresh = await service.getAgentDetail(AGENT_NAME);
		expect(fresh?.promptHash).toBe(hashPrompt(finished));
	});

	test("a formatting-only rewrite keeps the hash and adds no disk-sync revision", async () => {
		// Same canonical document, different bytes on disk.
		writePromptFile(`${JSON.stringify(originalDocument, null, 2)}\n`);

		const detail = await service.getAgentDetail(AGENT_NAME);
		expect(detail?.promptHash).toBe(hashPrompt(originalDocument));

		const revisions = await listPromptRevisionsForAgent(handle.db, AGENT_NAME);
		expect(revisions.map((row) => row.source)).toEqual(["registry-boot"]);
	});

	test("syncAgentPromptFromDisk: change upserts a disk-sync row; failure returns the cached def", async () => {
		const edited = makePromptDocument(["Synced from disk."]);
		writePromptFile(canonicalizePrompt(edited));

		const synced = await syncAgentPromptFromDisk(handle.db, registry, AGENT_NAME);
		expect(synced.promptHash).toBe(hashPrompt(edited));
		const revisions = await listPromptRevisionsForAgent(handle.db, AGENT_NAME);
		expect(revisions.map((row) => [row.hash, row.source])).toContainEqual([
			hashPrompt(edited),
			"disk-sync",
		]);

		// A failing read serves the cached definition and adds nothing.
		writePromptFile("{ half-written garbag");
		const cached = await syncAgentPromptFromDisk(handle.db, registry, AGENT_NAME);
		expect(cached.promptHash).toBe(hashPrompt(edited));
		expect(await listPromptRevisionsForAgent(handle.db, AGENT_NAME)).toHaveLength(
			revisions.length,
		);
	});
});

describe("catalog service context preview", () => {
	test('named context fixtures pass isolated session inputs through the real resolver and tool preview', async () => {
		await bootFixture({ contextTs: `export default { loaders: [], assemble: (_loaded, ctx) => JSON.stringify({criterion:ctx.sessionData?.criterion,market:ctx.variables.market,caller:ctx.caller.id}) };` });
		const dir=join(agentDir,'context/fixtures'); mkdirSync(dir,{recursive:true});
		for (const code of ['B1','B2']) writeFileSync(join(dir,`${code}.json`),JSON.stringify({label:code,sessionData:{criterion:code},variables:{market:'US'}}));
		const previewService=createKernelCatalogService({registry:async()=>registry,db:()=>handle.db,contextCatalog:()=>createDefaultCatalog(),
			toolsPreview:(_name,session)=>session ? [{name:String(session.criterion),label:'submit',description:'fixture tool',parameters:{}}] : null});
		const detail=await previewService.getAgentDetail(AGENT_NAME);
		expect(detail!.contextFixtures!.map(f=>f.id)).toEqual(['B1','B2']);
		for(const fixture of detail!.contextFixtures!) {
			expect(fixture.context!.renderedContext).toContain(`"criterion":"${fixture.id}"`);
			expect(fixture.context!.renderedContext).toContain('"market":"US"');
			expect(fixture.context!.renderedContext).toContain('catalog-preview');
			expect(fixture.tools![0]!.name).toBe(fixture.id);
		}
		expect(detail!.fixtures).toEqual([]);
		expect(detail!.context).toEqual(detail!.contextFixtures![0]!.context);
		writeFileSync(join(dir,'B1.json'),JSON.stringify({sessionData:{criterion:'B1-updated'}}));
		expect((await previewService.getAgentDetail(AGENT_NAME))!.context!.renderedContext).toContain('B1-updated');
	});
	test("agent without a context.ts sidecar answers context: null", async () => {
		await bootFixture();

		const detail = await service.getAgentDetail(AGENT_NAME);
		expect(detail).not.toBeNull();
		expect(detail?.context).toBeNull();
	});

	test("sidecar preview renders static inputs, placeholders for session inputs, true statuses", async () => {
		await bootFixture({ contextTs: CONTEXT_TS });

		const detail = await service.getAgentDetail(AGENT_NAME);
		expect(detail?.context).not.toBeNull();
		const context = detail!.context!;

		expect(context.modulePath).toBe(join(agentDir, "context.ts"));
		expect(context.renderedContext).toContain("STATIC-PREVIEW-TEXT");
		expect(context.renderedContext).toContain(
			"(assembled per spawn from live session data)",
		);
		// The reported statuses are the build's own, not the placeholder view.
		expect(context.inputs).toEqual([
			{ loaderKind: "text", inputRef: "static-note", status: "ok", bytes: 19 },
			{ loaderKind: "session-notes", inputRef: "notes", status: "empty", bytes: 0 },
		]);
	});

	test("without a contextCatalog the preview degrades to declaration metadata", async () => {
		await bootFixture({ contextTs: CONTEXT_TS });
		const bare = createKernelCatalogService({
			registry: async () => registry,
			db: () => handle.db,
		});

		const detail = await bare.getAgentDetail(AGENT_NAME);
		expect(detail?.context).toEqual({
			modulePath: join(agentDir, "context.ts"),
			inputs: [],
			renderedContext: null,
		});
	});
});

describe("catalog service state fixtures + preview", () => {
	test("detail lists fixtures sorted with defaulted labels; malformed files are skipped", async () => {
		// carried: catalog service state fixtures + preview > a bundle without a state/fixtures/ directory answers fixtures: []
		await bootFixture();
		expect((await service.getAgentDetail(AGENT_NAME))?.fixtures).toEqual([]);

		const fixturesDir = join(agentDir, "state", "fixtures");
		mkdirSync(fixturesDir, { recursive: true });
		writeFileSync(join(fixturesDir, "mid-session.json"), JSON.stringify({ label: "Mid session", state: { turns: 7 } }), "utf8");
		writeFileSync(join(fixturesDir, "empty-run.json"), JSON.stringify({}), "utf8");
		writeFileSync(join(fixturesDir, "broken.json"), "{ not json", "utf8");

		const detail = await service.getAgentDetail(AGENT_NAME);
		expect(detail?.fixtures).toEqual([
			{ id: "empty-run", label: "empty-run" },
			{ id: "mid-session", label: "Mid session" },
		]);
	});

	test("state module preview: the fixture's state seeds render; fixture variables overlay manifest defaults", async () => {
		await bootFixture({
			stateTs: STATE_TS,
			fixtures: {
				"mid-session.json": JSON.stringify({ state: { focus: "seeded", turns: 7 } }),
				"empty-run.json": JSON.stringify({ variables: { focus: "fixture-focus" } }),
				"default-run.json": JSON.stringify({}),
			},
		});

		// The fixture's state is the seed's explicit prior.
		const seeded = await service.getStatePreview(AGENT_NAME, "mid-session");
		expect(seeded).toEqual({
			fixtureId: "mid-session",
			source: "state-module",
			renderedState: '<state focus="seeded" turns="7"/>',
		});

		// No fixture state → initial seed, with fixture variables winning over
		// the manifest default ("default-focus").
		const overlaid = await service.getStatePreview(AGENT_NAME, "empty-run");
		expect(overlaid?.renderedState).toBe('<state focus="fixture-focus" turns="0"/>');

		const defaults = await service.getStatePreview(AGENT_NAME, "default-run");
		expect(defaults?.renderedState).toBe('<state focus="default-focus" turns="0"/>');
	});

	test("without a state module the preview falls back to a pseudo-XML pretty-print", async () => {
		await bootFixture({
			fixtures: {
				"mid-session.json": JSON.stringify({ state: { turns: 7 } }),
				"empty-run.json": JSON.stringify({}),
			},
		});

		const preview = await service.getStatePreview(AGENT_NAME, "mid-session");
		expect(preview?.source).toBe("fallback");
		expect(preview?.renderedState).toBe('<state>\n{\n  "turns": 7\n}\n</state>');

		// A fixture carrying no state at all still previews readably.
		const empty = await service.getStatePreview(AGENT_NAME, "empty-run");
		expect(empty?.renderedState).toBe("<state>\nnull\n</state>");
	});

	test("a throwing state module degrades to the fallback instead of failing", async () => {
		await bootFixture({
			stateTs: THROWING_STATE_TS,
			fixtures: {
				"mid-session.json": JSON.stringify({ state: { turns: 7 } }),
			},
		});

		const preview = await service.getStatePreview(AGENT_NAME, "mid-session");
		expect(preview?.source).toBe("fallback");
		expect(preview?.renderedState).toContain('"turns": 7');
	});

	test("unknown fixture or agent answers null", async () => {
		await bootFixture({
			fixtures: { "empty-run.json": JSON.stringify({}) },
		});

		expect(await service.getStatePreview(AGENT_NAME, "no-such-fixture")).toBeNull();
		expect(await service.getStatePreview("no-such-agent", "empty-run")).toBeNull();
	});
});
