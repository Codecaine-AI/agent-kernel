/**
 * Kernel catalog service (Phase 5) — the read/write surface behind
 * createKernelCatalogApi: registry listing, agent detail (manifest + prompt
 * + validation products), the prompt save flow, revision history, and
 * per-revision run stats.
 *
 * Payload shapes are plain data mirroring the viewer catalog contract
 * (structurally compatible with @codecaine-ai/agent-kernel-viewer-core's catalog-types)
 * without a viewer dependency.
 *
 * Save flow (PUT .../prompt):
 *   PromptDocument from the lab
 *     -> shape check + validatePrompt against declared variables (errors out)
 *     -> canonicalize + hash
 *     -> write prompt.json + regenerate its markdown render
 *        (prompt.rendered.md, or prompt/system.md for a folder-form bundle)
 *     -> upsert prompt_revisions (source: "lab-save")
 *     -> hot-swap the in-memory registry entry (next spawn uses the new
 *        prompt, no restart)
 *
 * Local-dev trust model: the save path mutates catalog files on disk, so a
 * service is read-only unless created with `allowWrites: true`.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, sep } from "node:path";
import { discoverContextFixtures, type ContextFixture } from './context-fixtures';

import {
	getPromptRevision,
	getPromptRevisionStats,
	listPromptRevisionsForAgent,
	PROMPT_REVISION_SOURCE,
	type KernelDatabase,
	type PromptRevision,
	type PromptRevisionSource,
	type PromptRevisionStats,
} from "@codecaine-ai/agent-kernel-db";
import {
	canonicalizePrompt,
	validatePromptDocumentShape,
	type PromptDocument,
} from "@codecaine-ai/prompt-kit";
import { createPromptStore } from "@codecaine-ai/prompt-kit-server";

import {
	agentPromptState,
	discoverStateFixtures,
	RegistryError,
	syncAgentPromptFromDisk,
	type AgentDefinition,
	type AgentRegistry,
	type AgentStateFixture,
} from "./agent-registry";
import {
	RENDERED_SNAPSHOT_HEADER,
	renderedPromptSnapshot,
} from "./agent-registry/prompt-snapshot";
import {
	normalizeAgentManifest,
	validateAgentManifestShape,
	type AgentManifest,
} from "./agent-definition";
import {
	createCatalogAnnotationOps,
	type KernelCatalogAnnotationOps,
} from "./catalog-annotations";
import {
	buildContext,
	createSpawnContext,
	type AgentContextResolver,
	type LoaderCatalog,
} from "./context";
import { flushPromptRevisions } from "./pending-prompt-revisions";
import {
	messageText,
	normalizeRenderOutput,
	resolveWindowPolicy,
	type RenderContext,
} from "./state";
import { Data, Effect, Schema } from "effect";

import { attempt, fromPromise, runPromise, runSync } from "./lib/run";

/** A stored prompt revision row whose document is not a valid PromptDocument. */
export class PromptRevisionError extends Data.TaggedError("PromptRevisionError")<{
	readonly hash: string;
	readonly message: string;
}> {}

/** One row of `GET .../catalog/agents`. */
export const KernelCatalogAgentSummary = Schema.Struct({
  name: Schema.mutableKey(Schema.String),
  description: Schema.mutableKey(Schema.String),
  /** The manifest model string, pre-alias (aliases resolve at spawn). */
  model: Schema.mutableKey(Schema.String),
  promptHash: Schema.mutableKey(Schema.String),
  valid: Schema.mutableKey(Schema.Boolean)
})
export type KernelCatalogAgentSummary = typeof KernelCatalogAgentSummary.Type

/** One declared context input with its preview-resolution outcome. */
export const KernelCatalogContextInput = Schema.Struct({
  loaderKind: Schema.mutableKey(Schema.String),
  inputRef: Schema.mutableKey(Schema.String),
  status: Schema.mutableKey(Schema.Literals(["ok", "empty", "error"])),
  bytes: Schema.mutableKey(Schema.Number)
})
export type KernelCatalogContextInput = typeof KernelCatalogContextInput.Type

/**
 * Preview of an agent's assembled context, built from the context.ts sidecar
 * against manifest defaults or a named fictional context fixture. Without a
 * fixture, session-dependent inputs render as placeholders in `renderedContext`; `inputs` carries the
 * true per-loader statuses. `renderedContext` is null when the preview cannot
 * be built (no loader catalog wired, or the resolver throws).
 */
export const KernelCatalogContextPreview = Schema.Struct({
  modulePath: Schema.mutableKey(Schema.NullOr(Schema.String)),
  inputs: Schema.mutableKey(Schema.mutable(Schema.Array(KernelCatalogContextInput))),
  renderedContext: Schema.mutableKey(Schema.NullOr(Schema.String))
})
export type KernelCatalogContextPreview = typeof KernelCatalogContextPreview.Type

/** One named state fixture (`state/fixtures/<id>.json` in the bundle). */
export const KernelCatalogFixtureSummary = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  label: Schema.mutableKey(Schema.String)
})
export type KernelCatalogFixtureSummary = typeof KernelCatalogFixtureSummary.Type

/**
 * Rendered state document for one agent + fixture — the lab's State view.
 * Built through the bundle's state module (`seed` from the fixture's state,
 * then `render` against an empty transcript) when the bundle ships one;
 * otherwise a pseudo-XML fallback pretty-printing the fixture's state value.
 */
export const KernelCatalogStatePreview = Schema.Struct({
  fixtureId: Schema.mutableKey(Schema.String),
  /** "state-module" when render() produced it; "fallback" is the pretty-print. */
  source: Schema.mutableKey(Schema.Literals(["state-module", "fallback"])),
  renderedState: Schema.mutableKey(Schema.String)
})
export type KernelCatalogStatePreview = typeof KernelCatalogStatePreview.Type

/** One tool of an agent's runtime tool surface, as shown in the lab. */
export const KernelCatalogToolPreview = Schema.Struct({
  name: Schema.mutableKey(Schema.String),
  label: Schema.mutableKey(Schema.String),
  description: Schema.mutableKey(Schema.String),
  /** JSON-schema parameters object, as registered with the provider. */
  parameters: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)))
})
export type KernelCatalogToolPreview = typeof KernelCatalogToolPreview.Type

/** Response body of `GET .../catalog/agents/:name`. */
export interface KernelCatalogAgentDetail {
	contextFixtures?: Array<{ id: string; label: string; context: KernelCatalogContextPreview | null; tools?: KernelCatalogToolPreview[] | null }>;
	manifest: Record<string, unknown>;
	prompt: PromptDocument;
	promptHash: string;
	rendered: string;
	declaredVariables: string[];
	/** Model alias keys from the kernel's models.aliases config (datalist suggestions). */
	modelAliases: string[];
	/** null when the agent has no context.ts sidecar. */
	context: KernelCatalogContextPreview | null;
	/** Named state fixtures of the bundle. Empty when it ships none. */
	fixtures: KernelCatalogFixtureSummary[];
	/**
	 * The agent's tool surface, when the host supplies a preview (session
	 * tools are bound at spawn, so only the host knows them statically).
	 * null when no preview is available for this agent.
	 */
	tools: KernelCatalogToolPreview[] | null;
}

/** Partial manifest patch accepted by `PUT .../catalog/agents/:name/manifest`. */
export const KernelCatalogManifestPatch = Schema.Struct({
  description: Schema.mutableKey(Schema.optional(Schema.String)),
  model: Schema.mutableKey(Schema.optional(Schema.String))
})
export type KernelCatalogManifestPatch = typeof KernelCatalogManifestPatch.Type

/** One row of `GET .../catalog/agents/:name/revisions`. */
export const KernelCatalogRevisionSummary = Schema.Struct({
  hash: Schema.mutableKey(Schema.String),
  source: Schema.mutableKey(Schema.String),
  createdAt: Schema.mutableKey(Schema.String)
})
export type KernelCatalogRevisionSummary = typeof KernelCatalogRevisionSummary.Type

/** Response body of `GET .../revisions/:hash/document`. */
export interface KernelCatalogRevisionDocument {
	hash: string;
	createdAt: string;
	document: PromptDocument;
}

export const KernelCatalogPromptSaveResult = Schema.Union([Schema.Struct({ ok: Schema.mutableKey(Schema.Literal(true)), hash: Schema.mutableKey(Schema.String) }), Schema.Struct({ ok: Schema.mutableKey(Schema.Literal(false)), currentHash: Schema.mutableKey(Schema.String) }), Schema.Struct({ ok: Schema.mutableKey(Schema.Literal(false)), errors: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))), committed: Schema.mutableKey(Schema.optional(Schema.Boolean)), hash: Schema.mutableKey(Schema.optional(Schema.String)) })])
export type KernelCatalogPromptSaveResult = typeof KernelCatalogPromptSaveResult.Type

export const KernelCatalogManifestSaveResult = Schema.Union([Schema.Struct({ ok: Schema.mutableKey(Schema.Literal(true)), manifest: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown))) }), Schema.Struct({ ok: Schema.mutableKey(Schema.Literal(false)), errors: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))) })])
export type KernelCatalogManifestSaveResult = typeof KernelCatalogManifestSaveResult.Type

export interface KernelCatalogService extends KernelCatalogAnnotationOps {
	/** Dev-mode write gate: the PUT route answers 403 when false. */
	readonly allowWrites: boolean;
	listAgents(): Promise<KernelCatalogAgentSummary[]>;
	/**
	 * null when the agent is not in the registry. Agents from unlisted roots
	 * remain directly detail-fetchable; unlisted controls browsing, not access.
	 */
	getAgentDetail(name: string): Promise<KernelCatalogAgentDetail | null>;
	/** null when the agent or the fixture is not found. */
	getStatePreview(
		name: string,
		fixtureId: string,
	): Promise<KernelCatalogStatePreview | null>;
	/** null when the agent is not in the registry.
	 * `source` labels the prompt_revisions row; defaults to "lab-save" (the
	 * Phase 2 apply path passes "agent-run"). */
	savePrompt(
		name: string,
		document: unknown,
		expectedHash?: string,
		source?: PromptRevisionSource,
	): Promise<KernelCatalogPromptSaveResult | null>;
	/** null when the agent is not in the registry. */
	saveManifest(
		name: string,
		patch: unknown,
	): Promise<KernelCatalogManifestSaveResult | null>;
	/** null when the agent is not in the registry. */
	listRevisions(name: string): Promise<KernelCatalogRevisionSummary[] | null>;
	/** null when the agent or requested revision is not found. */
	getRevisionDocument(
		name: string,
		hash: string,
	): Promise<KernelCatalogRevisionDocument | null>;
	/** null when the agent is not in the registry. */
	getRevisionStats(
		name: string,
		hash: string,
	): Promise<PromptRevisionStats | null>;
}

export interface CreateKernelCatalogServiceOptions {
	/** The kernel's agent registry (built lazily, hence the accessor). */
	registry: () => Promise<AgentRegistry>;
	/** The kernel trace db (revisions + stats live there). */
	db: () => KernelDatabase;
	/** Enable the prompt save path (mutates catalog files). Default false. */
	allowWrites?: boolean;
	/**
	 * Model alias keys from the kernel's models.aliases config — surfaced on
	 * agent detail as datalist suggestions for the manifest model field. The
	 * accessor lets the kernel thread its live config without a dependency.
	 */
	modelAliases?: () => string[];
	/**
	 * Loader catalog used to resolve context.ts declarations for the agent
	 * detail preview — the same catalog the spawn pipeline uses, so preview
	 * and spawn resolve loaders identically. Absent: detail answers with a
	 * context block whose renderedContext is null.
	 */
	contextCatalog?: () => LoaderCatalog;
	/**
	 * Host-supplied tool-surface preview per agent, for tools the kernel
	 * cannot enumerate itself (session-bound shared tools bind at spawn).
	 * Bundle tools.ts registrations need no hook — the registry harvests
	 * their full declarations at boot and agent detail falls back to those
	 * when this returns null.
	 */
	toolsPreview?: (
		agentName: string,
		sessionData?: Record<string, unknown>,
	) => KernelCatalogToolPreview[] | null | Promise<KernelCatalogToolPreview[] | null>;
}

/**
 * Derived prompt markdown content. Re-exported from the single
 * implementation in agent-registry/prompt-snapshot.ts so the lab save path,
 * the regeneration CLI and the catalog snapshot test all emit identical bytes.
 */
export { RENDERED_SNAPSHOT_HEADER, renderedPromptSnapshot };

// Annotation sidecar ops surface (additive; wire results + the ops interface
// mixed into KernelCatalogService above).
export * from "./catalog-annotations";

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The state preview when the bundle ships no state module (or its module
 * throws): a pseudo-XML block pretty-printing the fixture's state value, so
 * the State view shows *something* readable for any fixture.
 */
function fallbackStatePreview(
	fixture: AgentStateFixture,
): KernelCatalogStatePreview {
	const value = fixture.hasState ? fixture.state : null;
	return {
		fixtureId: fixture.id,
		source: "fallback",
		renderedState: `<state>\n${JSON.stringify(value, null, 2) ?? "null"}\n</state>`,
	};
}

/**
 * Assemble the rendered state document for one agent + fixture. Mirrors
 * buildContextPreview's stance: manifest variable defaults (overlaid with the
 * fixture's variables), no session data, and a module bug degrades — here to
 * the pseudo-XML fallback — instead of failing the route.
 */
function buildStatePreview(
	def: AgentDefinition,
	fixture: AgentStateFixture,
): KernelCatalogStatePreview {
	const module = def.stateModule;
	if (!module) return fallbackStatePreview(fixture);

	const variables: Record<string, unknown> = {};
	for (const [name, declaration] of Object.entries(def.manifest.variables)) {
		variables[name] = declaration.default;
	}
	Object.assign(variables, fixture.variables);
	const spawnContext = createSpawnContext({
		agentName: def.name,
		runtime: { cwd: dirname(def.manifestFile) },
		variables,
		caller: { kind: "system", id: "catalog-preview" },
		sessionData: null,
	});

	try {
		// A fixture's `state` IS the previewed state — a fixture names a
		// hypothetical run, and "state feeds the state render" (the lab design
		// record). Routing it through seed as a prior lets seeds that re-derive
		// from session data (which a preview never has) hollow the fixture out.
		// A fixture without a state previews the agent's initial state; a state
		// the render cannot digest degrades to the pseudo-XML fallback below.
		const state = fixture.hasState
			? (fixture.state as Parameters<typeof module.render>[0])
			: module.seed(spawnContext);
		const renderCtx: RenderContext = {
			agentName: def.name,
			messages: [],
			turnIndex: 0,
			window: resolveWindowPolicy(def.stateConfig?.window ?? module.window ?? null),
		};
		const rendered = normalizeRenderOutput(module.render(state, renderCtx));
		return {
			fixtureId: fixture.id,
			source: "state-module",
			renderedState: rendered.messages
				.map((message) => messageText(message))
				.join("\n\n"),
		};
	} catch {
		return fallbackStatePreview(fixture);
	}
}

export function createKernelCatalogService(
	opts: CreateKernelCatalogServiceOptions,
): KernelCatalogService {
	const allowWrites = opts.allowWrites ?? false;
	const modelAliases = opts.modelAliases ?? (() => []);
	const pendingRevisions = new Map<string, Map<string, PromptRevision>>();
	const lastSaveTimes = new Map<string, number>();

	// Revisions + stats live in the db, but the read surface must keep
	// answering (from the cached registry) when no db was configured — the
	// accessor throws in that case, so disk-sync degrades to registry-only.
	function tryDb(): KernelDatabase | null {
		try {
			return opts.db();
		} catch {
			return null;
		}
	}

	// TODO(port:A-CALLBACK): flushPendingRevisions: convertible: no await or throw in try, no runner in reach, no returned Promise
	async function flushPendingRevisions(name: string, db: KernelDatabase, currentHash?: string): Promise<void> {
		const pending = pendingRevisions.get(name);
		if (!pending) return;
		await flushPromptRevisions(db, pending, currentHash);
		if (pending.size === 0 && pendingRevisions.get(name) === pending) {
			pendingRevisions.delete(name);
		}
	}

	// TODO(port:A-CALLBACK): retryPendingRevisions: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
	/** Retry post-commit revision writes without making catalog reads fail. */
	async function retryPendingRevisions(name: string): Promise<void> {
		if (!pendingRevisions.has(name)) return;
		try {
			await flushPendingRevisions(name, opts.db());
		} catch {
			// The committed prompt stays authoritative. A later catalog operation
			// retries this content-addressed, idempotent upsert.
		}
	}

	// TODO(port:A-CALLBACK): buildContextPreview: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
	/**
	 * Assemble the agent's context.ts against defaults or a named fixture.
	 * Without fixture session data, session-dependent loaders resolve "empty"/"error";
	 * assemble() sees placeholder content for those inputs while the reported
	 * input statuses stay true to the build.
	 */
	async function buildContextPreview(
		def: AgentDefinition,
		fixture?: ContextFixture,
	): Promise<KernelCatalogContextPreview | null> {
		const resolver = def.contextResolver;
		if (!resolver) return null;
		const catalog = opts.contextCatalog?.();
		if (!catalog) {
			return { modulePath: def.contextModulePath, inputs: [], renderedContext: null };
		}

		const variables: Record<string, unknown> = {};
		for (const [name, declaration] of Object.entries(def.manifest.variables)) {
			variables[name] = declaration.default;
		}
		Object.assign(variables, fixture?.variables);
		const spawnContext = createSpawnContext({
			agentName: def.name,
			runtime: { cwd: dirname(def.manifestFile) },
			variables,
			caller: { kind: "system", id: "catalog-preview" },
			sessionData: fixture?.sessionData ?? null,
		});
		// Text-only preview: assembleImages is deliberately not forwarded.
		const previewResolver: AgentContextResolver = {
			loaders: resolver.loaders,
			assemble: (loaded, ctx) =>
				resolver.assemble(
					loaded.map((input) =>
						input.status === "ok"
							? input
							: {
									...input,
									content:
										input.status === "error"
											? `(unavailable in preview: ${input.error ?? "loader error"})`
											: "(assembled per spawn from live session data)",
								},
					),
					ctx,
				),
		};

		try {
			const result = await buildContext({
				resolver: previewResolver,
				spawnContext,
				catalog,
				emitter: null,
			});
			return {
				modulePath: def.contextModulePath,
				inputs: result.inputsSummary.map((entry) => ({
					loaderKind: entry.loader_kind,
					inputRef: entry.input_ref,
					status: entry.status,
					bytes: entry.bytes,
				})),
				renderedContext: fixture ? `Example: ${fixture.label}\nFictional data for UI review.\n\n${result.renderedContext}` : result.renderedContext,
			};
		} catch {
			// A resolver bug must not take down the detail route — the preview
			// degrades to declaration metadata only.
			return { modulePath: def.contextModulePath, inputs: [], renderedContext: null };
		}
	}

	// TODO(port:A-CALLBACK): listAgents: convertible: no await or throw in try, no runner in reach, no returned Promise
	// TODO(port:A-CALLBACK): getAgentDetail: it uses `retryPendingRevisions` where the rule cannot yield an Effect, and a runner must not run inside an Effect
	// TODO(port:A-CALLBACK): getStatePreview: convertible: no await or throw in try, no runner in reach, no returned Promise
	// TODO(port:A-CALLBACK): savePrompt: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
	// TODO(port:A-CALLBACK): saveManifest: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
	// TODO(port:A-CALLBACK): listRevisions: it uses `retryPendingRevisions` where the rule cannot yield an Effect, and a runner must not run inside an Effect
	// TODO(port:A-CALLBACK): getRevisionDocument: convertible: no await or throw in try, no runner in reach, no returned Promise
	// TODO(port:A-CALLBACK): getRevisionStats: it returns `getPromptRevisionStats(opts.db(), hash)`, which may be a Promise
	return {
		allowWrites,

		// Annotation sidecar CRUD (catalog-annotations.ts) — same registry/db
		// accessors, so every op syncs the prompt from disk like the reads above.
		...createCatalogAnnotationOps({ registry: opts.registry, db: opts.db }),

		async listAgents() {
			const registry = await opts.registry();
			// Disk-freshness: a prompt.json rewritten out-of-band must list with
			// its current hash, not the one cached at boot.
			const db = tryDb();
			for (const def of registry.list()) {
				await syncAgentPromptFromDisk(db, registry, def.name);
			}
			// Registry boot rejects invalid agents wholesale (AggregateError), so
			// every listed agent validated successfully.
			return registry.list().map((def) => ({
				name: def.name,
				description: def.manifest.description,
				model: def.manifest.model,
				promptHash: def.promptHash,
				valid: true,
			}));
		},

		async getAgentDetail(name) {
			const registry = await opts.registry();
			if (!registry.tryGet(name)) return null;
			await retryPendingRevisions(name);
			const def = await syncAgentPromptFromDisk(tryDb(), registry, name);
			// TODO(port:A-CALLBACK): map callback: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
			const contextFixtures = await Promise.all(discoverContextFixtures(def.bundleLayout.dir).map(async fixture => {
				let tools: KernelCatalogToolPreview[] | null = null;
				try { tools = await opts.toolsPreview?.(name, fixture.sessionData) ?? null; }
				catch { /* A broken example must not prevent other fixtures from loading. */ }
				return { id: fixture.id, label: fixture.label, context: await buildContextPreview(def, fixture),
					...(opts.toolsPreview ? { tools } : {}) };
			}));
			return {
				manifest: def.manifest as unknown as Record<string, unknown>,
				prompt: def.promptDocument,
				promptHash: def.promptHash,
				rendered: def.parsed.body,
				declaredVariables: Object.keys(def.manifest.variables),
				modelAliases: modelAliases(),
				context: contextFixtures.length ? contextFixtures[0]!.context : await buildContextPreview(def),
				...(contextFixtures.length ? { contextFixtures } : {}),
				fixtures: discoverStateFixtures(def.bundleLayout.dir).map((fixture) => ({
					id: fixture.id,
					label: fixture.label,
				})),
				tools:
					contextFixtures[0]?.tools ??
					(await opts.toolsPreview?.(name)) ??
					(def.privateToolDefinitions.length > 0
						? def.privateToolDefinitions.map((tool) => ({ ...tool }))
						: null),
			};
		},

		async getStatePreview(name, fixtureId) {
			const registry = await opts.registry();
			const def = registry.tryGet(name);
			if (!def) return null;
			const fixture = discoverStateFixtures(def.bundleLayout.dir).find(
				(candidate) => candidate.id === fixtureId,
			);
			if (!fixture) return null;
			return buildStatePreview(def, fixture);
		},

		async savePrompt(name, input, expectedHash, source) {
			const registry = await opts.registry();
			if (!registry.tryGet(name)) return null;
			await retryPendingRevisions(name);
			const def = registry.get(name);

			const shape = validatePromptDocumentShape(input);
			if (!shape.valid) return { ok: false, errors: shape.errors };
			const document = input as PromptDocument;

			// The shared store owns optimistic concurrency, atomic replacement,
			// recovery, and the machine-wide per-canonical-file lock used by MCP.
			// Use the owning catalog root so Kernel and MCP also share journal scope.
			const storeRoot = registry
				.roots()
				.filter((root) => {
					const path = relative(root, def.promptFile);
					return path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
				})
				.sort((left, right) => right.length - left.length)[0] ?? dirname(def.promptFile);
			const store = createPromptStore({ root: storeRoot });
			const target = {
				promptPath: relative(storeRoot, def.promptFile),
				renderedPath: relative(storeRoot, def.renderedPromptFile),
				renderedHeader: RENDERED_SNAPSHOT_HEADER,
			};
			// Legacy Kernel callers predate revision arguments. Give them a
			// disk-fresh CAS base; a concurrent edit after this read still conflicts.
			let saveBase = expectedHash;
			if (saveBase === undefined) {
				const current = await store.read(target);
				if (!current.ok) return { ok: false, errors: [current.detail] };
				saveBase = current.hash;
			}
			const saved = await store.save(
				target,
				{
					document,
					expectedHash: saveBase,
					source: source ?? PROMPT_REVISION_SOURCE.LAB_SAVE,
					// The prompt store's sync validate hook: a RegistryError is an answer, any other failure throws.
					validate: ({ document: candidate }) =>
						runSync(
							Effect.gen(function* () {
								// Reload manifest variables while the prompt lock is held.
								// This preserves Kernel's raw {{var}} and declaration validation.
								const live = yield* attempt("registry.get", () => registry.get(name));
								const rawManifest: unknown = yield* attempt("read agent.json", () =>
									JSON.parse(readFileSync(live.manifestFile, "utf8")),
								);
								const manifestShape = validateAgentManifestShape(rawManifest);
								if (!manifestShape.valid) {
									return { ok: false as const, errors: manifestShape.errors };
								}
								const freshManifest = normalizeAgentManifest(rawManifest as AgentManifest);
								const state = yield* agentPromptState(freshManifest, candidate, live.manifestFile);
								return { ok: true as const, rendered: state.body };
							}).pipe(
								Effect.catchTag("RegistryError", (err) =>
									Effect.succeed({ ok: false as const, errors: err.violations }),
								),
							),
						),
				},
			);
			if (!saved.ok) {
				if (saved.code === "conflict" && saved.currentHash) {
					// Keep the runtime and disk-sync revision history aligned with the
					// winner before returning the stale-write response.
					const current = await syncAgentPromptFromDisk(tryDb(), registry, name);
					return { ok: false, currentHash: current.promptHash };
				}
				return {
					ok: false,
					errors: saved.errors ?? [saved.detail],
					...(saved.committed ? { committed: true } : {}),
				};
			}

			// Disk is committed at this point. Report post-commit failures as such
			// so callers never mistake a revision-recording failure for no save.
			// Revision history sorts newest first, including saves in the same millisecond.
			const savedAt = Math.max(Date.now(), (lastSaveTimes.get(name) ?? 0) + 1);
			lastSaveTimes.set(name, savedAt);
			const pending = pendingRevisions.get(name) ?? new Map<string, PromptRevision>();
			const revision: PromptRevision = {
				hash: saved.hash,
				agentName: def.name,
				schemaVersion: saved.document.schemaVersion,
				document: canonicalizePrompt(saved.document),
				renderedText: saved.rendered,
				source: source ?? PROMPT_REVISION_SOURCE.LAB_SAVE,
				createdAt: new Date(savedAt).toISOString(),
			};
			if (!pending.has(revision.hash)) pending.set(revision.hash, revision);
			pendingRevisions.set(name, pending);
			try {
				registry.reloadAgentPrompt(name);
				await flushPendingRevisions(name, opts.db(), saved.hash);
			} catch (err) {
				const detail = err instanceof Error ? err.message : String(err);
				return {
					ok: false,
					errors: [`Prompt saved as ${saved.hash}, but Kernel revision recording failed: ${detail}`],
					committed: true,
					hash: saved.hash,
				};
			}

			return { ok: true, hash: saved.hash };
		},

		async saveManifest(name, input) {
			const registry = await opts.registry();
			const def = registry.tryGet(name);
			if (!def) return null;

			// Shape-check the partial patch before touching disk.
			if (!isPlainObject(input)) {
				return { ok: false, errors: ["manifest patch: expected an object"] };
			}
			const patch = input as Record<string, unknown>;
			const errors: string[] = [];
			for (const key of Object.keys(patch)) {
				if (key !== "description" && key !== "model") {
					errors.push(`manifest patch.${key}: only description and model are editable`);
				}
			}
			if (patch.description !== undefined && typeof patch.description !== "string") {
				errors.push("manifest patch.description: expected a string");
			}
			if (patch.model !== undefined && typeof patch.model !== "string") {
				errors.push("manifest patch.model: expected a string");
			}
			if (errors.length > 0) return { ok: false, errors };

			// Re-read the raw agent.json (source of truth for formatting) and
			// merge the patch, so fields we don't edit ($schema, variants, …)
			// are preserved verbatim.
			let onDisk: Record<string, unknown>;
			try {
				const parsed = JSON.parse(readFileSync(def.manifestFile, "utf8"));
				if (!isPlainObject(parsed)) {
					return { ok: false, errors: ["agent.json: expected an object"] };
				}
				onDisk = parsed;
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return { ok: false, errors: [`agent.json parse error: ${msg}`] };
			}

			const merged: Record<string, unknown> = { ...onDisk };
			if (patch.description !== undefined) merged.description = patch.description;
			if (patch.model !== undefined) merged.model = patch.model;

			// Validate the MERGED manifest against the shared schema shape.
			const shape = validateAgentManifestShape(merged);
			if (!shape.valid) return { ok: false, errors: shape.errors };

			// Rewrite agent.json preserving the tab-indented convention, then
			// hot-swap the registry entry. reloadAgentManifest re-normalizes and
			// re-validates (spawner targets / tool profiles); on failure it
			// throws RegistryError and the on-disk file has already been written,
			// so guard the write behind a successful reload by writing first and
			// reverting on reload failure.
			const previous = readFileSync(def.manifestFile, "utf8");
			writeFileSync(def.manifestFile, `${JSON.stringify(merged, null, "\t")}\n`, "utf8");
			return runPromise(
				attempt("reloadAgentManifest", () => registry.reloadAgentManifest(name)).pipe(
					Effect.tapError(() => Effect.sync(() => writeFileSync(def.manifestFile, previous, "utf8"))),
					Effect.as<KernelCatalogManifestSaveResult>({ ok: true, manifest: merged }),
					Effect.catchIf(
						(failure) => failure.cause instanceof RegistryError,
						(failure) =>
							Effect.succeed<KernelCatalogManifestSaveResult>({
								ok: false,
								errors: (failure.cause as RegistryError).violations,
							}),
					),
				),
			);
		},

		async listRevisions(name) {
			const registry = await opts.registry();
			if (!registry.tryGet(name)) return null;
			await retryPendingRevisions(name);
			// Disk-freshness: an out-of-band rewrite gets its disk-sync revision
			// row upserted before the history is read.
			await syncAgentPromptFromDisk(tryDb(), registry, name);
			const rows = await listPromptRevisionsForAgent(opts.db(), name);
			return rows
				.map((row) => ({
					hash: row.hash,
					source: row.source,
					createdAt: row.createdAt,
				}))
				.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
		},

		getRevisionDocument: (name, hash) =>
			runPromise(
				Effect.gen(function* () {
					const registry = yield* fromPromise("registry", () => opts.registry());
					if (!registry.tryGet(name)) return null;
					yield* fromPromise("syncAgentPromptFromDisk", () => syncAgentPromptFromDisk(tryDb(), registry, name));
					const row = yield* fromPromise("getPromptRevision", () => getPromptRevision(opts.db(), hash));
					if (!row || row.agentName !== name) return null;

					const document: unknown = yield* attempt("parse the revision", () => JSON.parse(row.document));
					const shape = validatePromptDocumentShape(document);
					if (!shape.valid) {
						return yield* new PromptRevisionError({
							hash,
							message: `Stored prompt revision ${hash} is not a valid PromptDocument: ${shape.errors.join("; ")}`,
						});
					}
					return {
						hash: row.hash,
						createdAt: row.createdAt,
						document: document as PromptDocument,
					};
				}),
			),

		async getRevisionStats(name, hash) {
			const registry = await opts.registry();
			if (!registry.tryGet(name)) return null;
			return getPromptRevisionStats(opts.db(), hash);
		},
	};
}
