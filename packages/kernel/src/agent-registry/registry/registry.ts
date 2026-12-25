/**
 * Agent registry — discovers agent directories by their `agent.json`
 * manifest (D76). Each agent bundle is the manifest plus four sections, each
 * of which may be a single file or a folder with an `index.ts` entry point
 * (see bundle-layout.ts for the full discovery contract):
 *
 *   agent-catalog/<agent-name>/
 *     agent.json                              manifest (JSON-Schema validated)
 *     prompt.json    | prompt/prompt.json     canonical PromptDocument (D70)
 *     prompt.rendered.md | prompt/system.md   derived markdown snapshot
 *     context.ts     | context/index.ts       optional context sidecar
 *     tools.ts       | tools/index.ts         optional private-tools sidecar
 *     state.ts       | state/index.ts         optional state sidecar
 *
 * The file form always wins when both are present; `doctor` reports the
 * shadowed folder so migration shims stay visible.
 *
 * Boot fails with an AggregateError of per-agent RegistryErrors (the
 * AgentRegistryValidationError of the Effect, translated at the edge).
 *
 * Loading and validation are Effects that fail with RegistryError. The
 * exported API stays Promise and sync; it runs them through lib/run.ts.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import {
	hashPrompt,
	renderXmlMarkdown,
	validatePrompt,
	validatePromptDocumentShape,
	type PromptDocument,
} from "@codecaine-ai/prompt-kit";

import {
	normalizeAgentManifest,
	validateAgentManifestShape,
	type AgentManifest,
	type AgentPrivateTools,
	type NormalizedAgentManifest,
} from "../../agent-definition";
import type { AgentContextResolver } from "../../context";
import type { StateModule } from "../../state/types";
import { SPAWNER_WILDCARD } from "../../agent-definition/spawner-tool";
import {
	collectManifestFiles,
	renderedPromptPathFor,
	resolveBundleLayout,
	type AgentBundleLayout,
} from "./bundle-layout";
import { harvestPrivateToolsFromRegister } from "./harvest-private-tool-names";
import type {
	AgentDefinition,
	AgentRegistry,
	CatalogRootSpec,
} from "./types";
import {
	AgentNotFoundError,
	AgentRegistryValidationError,
	CatalogRootError,
	RegistryError,
} from "./types";
import { validateVariables } from "./validate-variables";
import { Effect, Schema } from "effect";

import { attempt, ForeignFailure, fromPromise, runPromise, runSync } from "../../lib/run";

interface LoadOne {
	def: AgentDefinition | null;
	error: RegistryError | null;
}

const messageOf = (error: unknown): string => {
	const cause = error instanceof ForeignFailure ? error.cause : error;
	return cause instanceof Error ? cause.message : String(cause);
};

/** Any failure of one agent's load, as the RegistryError of its manifest. */
const asRegistryError = (manifestFile: string) => (error: unknown): RegistryError =>
	error instanceof RegistryError ? error : new RegistryError(manifestFile, [messageOf(error)]);

/** Read and parse a JSON file of a bundle. A read or parse failure is a RegistryError. */
const readJson = (manifestFile: string, file: string, label: string): Effect.Effect<unknown, RegistryError> =>
	attempt(`read ${label}`, (): unknown => JSON.parse(readFileSync(file, "utf8"))).pipe(
		Effect.mapError(
			(failure) => new RegistryError(manifestFile, [`invalid ${label} (parse error): ${messageOf(failure)}`]),
		),
	);

const loadManifest = Effect.fnUntraced(function* (manifestFile: string) {
	const parsed = yield* readJson(manifestFile, manifestFile, "agent.json");
	const shape = validateAgentManifestShape(parsed);
	if (!shape.valid) {
		return yield* new RegistryError(
			manifestFile,
			shape.errors.map((error) => `invalid agent.json: ${error}`),
		);
	}
	return normalizeAgentManifest(parsed as AgentManifest);
});

interface LoadedPromptJson {
	document: PromptDocument;
	promptFile: string;
}

/**
 * Load and shape-validate the bundle's `prompt.json` (the canonical prompt
 * artifact per D70) — `<dir>/prompt.json` first, then `<dir>/prompt/prompt.json`.
 * Fails with RegistryError on a missing file, unparseable JSON, or a document
 * that fails the PromptDocument shape check.
 */
const loadPromptJson = Effect.fnUntraced(function* (
	manifestFile: string,
	layout: AgentBundleLayout = resolveBundleLayout(dirname(manifestFile)),
): Effect.fn.Return<LoadedPromptJson, RegistryError> {
	const promptFile = layout.prompt.path;
	if (!promptFile) {
		return yield* new RegistryError(manifestFile, [
			"missing prompt.json: an agent directory must contain a canonical PromptDocument at " +
				`${join(layout.dir, "prompt.json")} or ${join(layout.dir, "prompt", "prompt.json")}`,
		]);
	}
	const parsed = yield* readJson(manifestFile, promptFile, "prompt.json");
	const shape = validatePromptDocumentShape(parsed);
	if (!shape.valid) {
		return yield* new RegistryError(
			manifestFile,
			shape.errors.map((error) => `invalid prompt.json: ${error}`),
		);
	}
	return { document: parsed as PromptDocument, promptFile };
});

/** Import a sidecar module of a bundle. */
const importSidecar = (modulePath: string) =>
	fromPromise("import sidecar", () => import(pathToFileURL(modulePath).href) as Promise<Record<string, unknown>>);

/** context sidecar (context.ts | context/index.ts): default export or named `context`, { loaders, assemble }. */
const importContextSidecar = Effect.fnUntraced(function* (contextModulePath: string, manifestFile: string) {
	const imported = yield* importSidecar(contextModulePath);
	const candidate = (imported.default ?? imported.context) as
		| Partial<AgentContextResolver>
		| undefined;
	if (
		!candidate ||
		!Array.isArray(candidate.loaders) ||
		typeof candidate.assemble !== "function"
	) {
		return yield* new RegistryError(manifestFile, [
			`context.ts must export (default or named "context") an object with loaders[] and assemble(): ${contextModulePath}`,
		]);
	}
	return candidate as AgentContextResolver;
});

/** tools.ts sidecar: default export or named `tools`, a register function. */
const importToolsSidecar = Effect.fnUntraced(function* (toolsModulePath: string, manifestFile: string) {
	const imported = yield* importSidecar(toolsModulePath);
	const candidate = imported.default ?? imported.tools;
	if (typeof candidate !== "function") {
		return yield* new RegistryError(manifestFile, [
			`tools.ts must export (default or named "tools") a register function: ${toolsModulePath}`,
		]);
	}
	return candidate as AgentPrivateTools;
});

/**
 * state.ts sidecar: default export or named `state`, an object with
 * seed/update/render. The kernel never looks inside the state itself — the
 * only structural requirement enforced here is the three functions.
 */
const importStateSidecar = Effect.fnUntraced(function* (stateModulePath: string, manifestFile: string) {
	const imported = yield* importSidecar(stateModulePath);
	const candidate = (imported.default ?? imported.state) as
		| Partial<StateModule>
		| undefined;
	if (
		!candidate ||
		typeof candidate.seed !== "function" ||
		typeof candidate.update !== "function" ||
		typeof candidate.render !== "function"
	) {
		return yield* new RegistryError(manifestFile, [
			`state.ts must export (default or named "state") an object with seed(), update() and render(): ${stateModulePath}`,
		]);
	}
	return candidate as StateModule;
});

const expandToolProfiles = Effect.fnUntraced(function* (
	manifest: NormalizedAgentManifest,
	toolProfiles: Record<string, string[]>,
	manifestFile: string,
): Effect.fn.Return<string[], RegistryError> {
	const expanded: string[] = [];
	const unknown: string[] = [];
	for (const profileName of manifest.toolProfiles) {
		const profile = toolProfiles[profileName];
		if (!profile) {
			unknown.push(profileName);
			continue;
		}
		expanded.push(...profile);
	}
	if (unknown.length > 0) {
		const known = Object.keys(toolProfiles).sort();
		return yield* new RegistryError(
			manifestFile,
			unknown.map(
				(name) =>
					`unknown tool profile "${name}" — known profiles: ${known.length ? known.join(", ") : "(none configured)"}`,
			),
		);
	}
	return expanded;
});

/** Derived prompt state: rendered body, content hash, non-fatal warnings. */
export const AgentPromptState = Schema.Struct({
  body: Schema.mutableKey(Schema.String),
  promptHash: Schema.mutableKey(Schema.String),
  warnings: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String)))
})
export type AgentPromptState = typeof AgentPromptState.Type

/** buildAgentPromptState as an Effect: fails with RegistryError. */
export const agentPromptState = Effect.fnUntraced(function* (
	manifest: NormalizedAgentManifest,
	document: PromptDocument,
	manifestFile: string,
): Effect.fn.Return<AgentPromptState, RegistryError> {
	const promptValidation = validatePrompt(document, {
		declaredVariables: Object.keys(manifest.variables),
	});
	const errors = promptValidation.diagnostics.filter(
		(diagnostic) => diagnostic.severity === "error",
	);
	if (errors.length > 0) {
		return yield* new RegistryError(
			manifestFile,
			errors.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`),
		);
	}

	const body = renderXmlMarkdown(document);
	const promptHash = hashPrompt(document);
	const result = validateVariables(body, manifest.variables);
	if (result.missingDeclarations.length > 0) {
		return yield* new RegistryError(
			manifestFile,
			result.missingDeclarations.map(
				(v) => `undeclared variable reference: {{${v}}}`,
			),
		);
	}

	const warnings = [
		...promptValidation.diagnostics
			.filter((diagnostic) => diagnostic.severity === "warning")
			.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`),
		...result.unusedDeclarations.map(
			(v) => `unused variable declaration: ${v}`,
		),
	];
	return { body, promptHash, warnings };
});

/**
 * Validate a PromptDocument against a manifest and compute the derived
 * prompt state. Shared by registry boot (loadOne) and the catalog write
 * path (reloadAgentPrompt / lab save), so a document accepted by a save is
 * exactly a document the next boot accepts. Throws RegistryError when the
 * document fails prompt validation or references undeclared variables.
 */
export function buildAgentPromptState(
	manifest: NormalizedAgentManifest,
	document: PromptDocument,
	manifestFile: string,
): AgentPromptState {
	return runSync(agentPromptState(manifest, document, manifestFile));
}

const promptFileMtime = (promptFile: string) =>
	attempt("stat prompt.json", () => statSync(promptFile).mtimeMs);

/** Load one agent bundle. Every failure of it, of any kind, becomes its RegistryError. */
const loadOne = (
	manifestFile: string,
	toolProfiles: Record<string, string[]>,
	catalogListed: boolean,
): Effect.Effect<LoadOne> =>
	Effect.gen(function* () {
		const agentDir = dirname(manifestFile);
		const bundleLayout = resolveBundleLayout(agentDir);
		const manifest = yield* loadManifest(manifestFile);
		const profileTools = yield* expandToolProfiles(manifest, toolProfiles, manifestFile);
		const { document: promptDocument, promptFile } = yield* loadPromptJson(
			manifestFile,
			bundleLayout,
		);
		const promptState = yield* agentPromptState(manifest, promptDocument, manifestFile);

		const promptFileMtimeMs = yield* promptFileMtime(promptFile);
		const contextModulePath = bundleLayout.context.path;
		const toolsModulePath = bundleLayout.tools.path;
		const contextResolver = contextModulePath
			? yield* importContextSidecar(contextModulePath, manifestFile)
			: null;
		const privateTools = toolsModulePath
			? yield* importToolsSidecar(toolsModulePath, manifestFile)
			: null;
		const stateModulePath = bundleLayout.state.path;
		const stateModule = stateModulePath
			? yield* importStateSidecar(stateModulePath, manifestFile)
			: null;
		const harvested = privateTools
			? yield* fromPromise("harvest private tools", () => harvestPrivateToolsFromRegister(privateTools))
			: { names: [], definitions: [], spawnerTools: {} };
		const privateToolNames = harvested.names;
		const privateToolDefinitions = harvested.definitions;
		const spawnerTools = harvested.spawnerTools;
		const coreTools = manifest.coreTools;
		const tools = [...new Set([...coreTools, ...profileTools, ...privateToolNames])];
		const parsed = {
			config: {
				name: manifest.name,
				description: manifest.description,
				model: manifest.model,
				tools,
				disallowedTools: manifest.disallowedTools,
				extensions: manifest.extensions,
				spawnerTools,
				variables: manifest.variables,
				maxTurns: manifest.maxTurns,
				runInBackground: manifest.runInBackground,
				thinking: manifest.thinking,
			},
			body: promptState.body,
			promptHash: promptState.promptHash,
		};

		const def: AgentDefinition = {
			name: manifest.name,
			catalogListed,
			parsed,
			manifest,
			promptDocument,
			promptHash: promptState.promptHash,
			promptFile,
			renderedPromptFile: renderedPromptPathFor(promptFile),
			promptFileMtimeMs,
			bundleLayout,
			contextResolver,
			contextModulePath,
			privateTools,
			privateToolNames,
			privateToolDefinitions,
			spawnerTools,
			toolsModulePath,
			stateModule,
			stateModulePath,
			stateConfig: manifest.state ?? null,
			coreTools,
			manifestFile,
			warnings: promptState.warnings,
		};
		return { def, error: null };
	}).pipe(
		// A throw of a sidecar or of prompt-kit is that agent's error too, as before.
		Effect.catchDefect((defect) => Effect.fail(asRegistryError(manifestFile)(defect))),
		Effect.catch((error) => Effect.succeed({ def: null, error: asRegistryError(manifestFile)(error) })),
	);

export interface BuildRegistryOptions {
	/**
	 * Catalog roots scanned recursively for agent.json manifests. Plain strings
	 * and object roots with omitted `listed` are listed by default; use
	 * `{ path, listed: false }` for name-resolvable, non-browsable agents.
	 */
	roots: CatalogRootSpec[];
	/** Named tool bundles referenced by manifest `toolProfiles` (D76/4b). */
	toolProfiles?: Record<string, string[]> | undefined;
}

/**
 * Discover, load and validate every agent of the catalog roots. Rejects with
 * CatalogRootError for no root or a missing root, and with an AggregateError
 * of the per-agent RegistryErrors when any agent fails.
 */
export function buildRegistry(opts: BuildRegistryOptions): Promise<AgentRegistry> {
	return runPromise(loadRegistry(opts), (error) =>
		error instanceof AgentRegistryValidationError ? new AggregateError(error.errors, error.message) : error,
	);
}

const loadRegistry = Effect.fn("buildRegistry")(function* (opts: BuildRegistryOptions) {
	const roots = opts.roots.map((root) =>
		typeof root === "string"
			? { path: root, listed: true }
			: { path: root.path, listed: root.listed ?? true },
	);
	if (roots.length === 0) {
		return yield* new CatalogRootError({
			root: null,
			message: "buildRegistry requires at least one catalog root",
		});
	}
	for (const root of roots) {
		if (!existsSync(root.path)) {
			return yield* new CatalogRootError({
				root: root.path,
				message: `agent catalog root not found at ${root.path}`,
			});
		}
	}

	const manifestFiles = roots.flatMap((root) =>
		collectManifestFiles(root.path).map((manifestFile) => ({
			manifestFile,
			catalogListed: root.listed,
		})),
	);
	const toolProfiles = opts.toolProfiles ?? {};
	const errors: RegistryError[] = [];
	const loaded: AgentDefinition[] = [];

	for (const { manifestFile, catalogListed } of manifestFiles) {
		const { def, error } = yield* loadOne(manifestFile, toolProfiles, catalogListed);
		if (def) loaded.push(def);
		if (error) errors.push(error);
	}

	const byName = new Map<string, AgentDefinition[]>();
	for (const def of loaded) {
		const group = byName.get(def.name) ?? [];
		group.push(def);
		byName.set(def.name, group);
	}

	const defs = new Map<string, AgentDefinition>();
	for (const [name, group] of byName) {
		if (group.length > 1) {
			const paths = group.map((d) => d.manifestFile).join(", ");
			errors.push(
				new RegistryError(group[0]!.manifestFile, [
					`name collision: '${name}' declared by multiple agent manifests: ${paths}`,
				]),
			);
		} else {
			defs.set(name, group[0]!);
		}
	}

	// D77: every non-wildcard spawner target must exist in the catalog.
	const catalogNames = [...byName.keys()].sort();
	for (const def of loaded) {
		const violations: string[] = [];
		for (const [toolName, spawns] of Object.entries(def.spawnerTools)) {
			for (const target of spawns) {
				if (target === SPAWNER_WILDCARD) continue;
				if (!byName.has(target)) {
					violations.push(
						`spawner tool "${toolName}" targets unknown agent "${target}" — catalog agents: ${
							catalogNames.length ? catalogNames.join(", ") : "(none)"
						}`,
					);
				}
			}
		}
		if (violations.length > 0) {
			errors.push(new RegistryError(def.manifestFile, violations));
		}
	}

	if (errors.length > 0) {
		return yield* new AgentRegistryValidationError({
			errors,
			message: `Agent registry validation failed (${errors.length} agent(s))`,
		});
	}

	return registryOf(defs, roots, toolProfiles);
});

function registryOf(
	defs: Map<string, AgentDefinition>,
	roots: ReadonlyArray<{ path: string; listed: boolean }>,
	toolProfiles: Record<string, string[]>,
): AgentRegistry {
	const lookup = (name: string): Effect.Effect<AgentDefinition, AgentNotFoundError> => {
		const def = defs.get(name);
		return def
			? Effect.succeed(def)
			: Effect.fail(new AgentNotFoundError({ name, message: `Agent not found in registry: ${name}` }));
	};

	// Shared prompt hot-swap: the single place a cached definition takes on a
	// re-read prompt.json (document, hash, rendered body, warnings, mtime), so
	// the lab-save reload and the disk-freshness refresh cannot drift.
	function hotSwapPrompt(
		current: AgentDefinition,
		document: PromptDocument,
		promptFile: string,
		state: AgentPromptState,
		promptFileMtimeMs: number,
	): AgentDefinition {
		const next: AgentDefinition = {
			...current,
			promptDocument: document,
			promptHash: state.promptHash,
			promptFile,
			renderedPromptFile: renderedPromptPathFor(promptFile),
			promptFileMtimeMs,
			parsed: {
				...current.parsed,
				body: state.body,
				promptHash: state.promptHash,
			},
			warnings: state.warnings,
		};
		defs.set(current.name, next);
		return next;
	}

	/**
	 * Check a re-read prompt.json against the cached manifest. When that fails,
	 * agent.json may have changed with it (a new or renamed variable), so check
	 * the two files on disk together, as boot does, and swap the manifest in.
	 */
	const checkPrompt = Effect.fnUntraced(function* (
		current: AgentDefinition,
		document: PromptDocument,
	) {
		const cached = yield* Effect.result(
			agentPromptState(current.manifest, document, current.manifestFile),
		);
		if (cached._tag === "Success") return { def: current, state: cached.success };
		const def = yield* reloadManifest(current.name, document);
		const state: AgentPromptState = {
			body: def.parsed.body,
			promptHash: def.promptHash,
			warnings: def.warnings,
		};
		return { def, state };
	});

	const reloadPrompt = Effect.fnUntraced(function* (name: string) {
		const current = yield* lookup(name);
		const { document, promptFile } = yield* loadPromptJson(current.manifestFile);
		const mtimeMs = yield* promptFileMtime(promptFile);
		const { def, state } = yield* checkPrompt(current, document);
		return hotSwapPrompt(def, document, promptFile, state, mtimeMs);
	});

	const refreshPrompt = Effect.fnUntraced(function* (name: string) {
		const current = yield* lookup(name);

		// stat first: an unchanged mtime answers without touching file
		// contents, so read-path callers can refresh on every request.
		const stat = yield* Effect.result(promptFileMtime(current.promptFile));
		if (stat._tag === "Failure") {
			return {
				def: current,
				changed: false,
				error: new RegistryError(current.manifestFile, [
					`prompt.json stat failed: ${messageOf(stat.failure)}`,
				]),
			};
		}
		const mtimeMs = stat.success;
		if (mtimeMs === current.promptFileMtimeMs) {
			return { def: current, changed: false, error: null };
		}

		return yield* Effect.gen(function* () {
			const { document, promptFile } = yield* loadPromptJson(current.manifestFile);
			const state = yield* agentPromptState(current.manifest, document, current.manifestFile);
			if (state.promptHash === current.promptHash) {
				// Formatting-only rewrite: same canonical document, new bytes.
				// Remember the mtime so the next check stays a bare stat.
				const next: AgentDefinition = { ...current, promptFileMtimeMs: mtimeMs };
				defs.set(name, next);
				return { def: next, changed: false, error: null };
			}
			return {
				def: hotSwapPrompt(current, document, promptFile, state, mtimeMs),
				changed: true,
				error: null,
			};
		}).pipe(
			// A failing document (e.g. a mid-edit half-written file) keeps the
			// cached entry — and its mtime, so the next call retries the read.
			Effect.catchDefect((defect) => Effect.fail(asRegistryError(current.manifestFile)(defect))),
			Effect.catch((error) =>
				Effect.succeed({ def: current, changed: false, error: asRegistryError(current.manifestFile)(error) }),
			),
		);
	});

	/** `document`: the prompt to check the manifest against, when it is about to be swapped in too. */
	const reloadManifest = Effect.fnUntraced(function* (name: string, document?: PromptDocument) {
		const current = yield* lookup(name);

		// Re-read + re-validate the manifest from disk (shape check first).
		const manifest = yield* loadManifest(current.manifestFile);
		if (manifest.name !== current.name) {
			return yield* new RegistryError(current.manifestFile, [
				`manifest.name: hot-reload cannot rename an agent (was "${current.name}", got "${manifest.name}")`,
			]);
		}

		// Re-expand tool profiles against the boot-time profile map, then
		// re-validate the prompt against the (possibly changed) declared
		// variables. Both fail with RegistryError — the cached entry is left
		// untouched because we only swap defs after all checks pass.
		const profileTools = yield* expandToolProfiles(manifest, toolProfiles, current.manifestFile);
		const promptState = yield* agentPromptState(
			manifest,
			document ?? current.promptDocument,
			current.manifestFile,
		);

		// Re-validate spawner targets against the current catalog (D77):
		// non-wildcard targets must still resolve to a registered agent.
		const spawnerViolations: string[] = [];
		for (const [toolName, spawns] of Object.entries(current.spawnerTools)) {
			for (const target of spawns) {
				if (target === SPAWNER_WILDCARD) continue;
				if (!defs.has(target)) {
					spawnerViolations.push(
						`spawner tool "${toolName}" targets unknown agent "${target}"`,
					);
				}
			}
		}
		if (spawnerViolations.length > 0) {
			return yield* new RegistryError(current.manifestFile, spawnerViolations);
		}

		// Prompt/context/tools bindings survive: private tool names + core
		// tools recompute from the new manifest, keeping the harvested set.
		const tools = [
			...new Set([...manifest.coreTools, ...profileTools, ...current.privateToolNames]),
		];
		const next: AgentDefinition = {
			...current,
			manifest,
			coreTools: manifest.coreTools,
			stateConfig: manifest.state ?? null,
			promptHash: promptState.promptHash,
			parsed: {
				...current.parsed,
				config: {
					...current.parsed.config,
					description: manifest.description,
					model: manifest.model,
					tools,
					disallowedTools: manifest.disallowedTools,
					extensions: manifest.extensions,
					variables: manifest.variables,
					maxTurns: manifest.maxTurns,
					runInBackground: manifest.runInBackground,
					thinking: manifest.thinking,
				},
				body: promptState.body,
				promptHash: promptState.promptHash,
			},
			warnings: promptState.warnings,
		};
		defs.set(name, next);
		return next;
	});

	return {
		get: (name: string): AgentDefinition => runSync(lookup(name)),
		tryGet(name: string): AgentDefinition | null {
			return defs.get(name) ?? null;
		},
		list(): AgentDefinition[] {
			return [...defs.values()].filter((def) => def.catalogListed);
		},
		listAll(): AgentDefinition[] {
			return [...defs.values()];
		},
		roots: () => roots.map((root) => root.path),
		reloadAgentPrompt: (name: string): AgentDefinition => runSync(reloadPrompt(name)),
		refreshAgentPromptFromDisk: (name: string) => runSync(refreshPrompt(name)),
		reloadAgentManifest: (name: string): AgentDefinition => runSync(reloadManifest(name)),
	};
}

export function catalogDirExists(catalogRoot: string): boolean {
	return existsSync(catalogRoot) && statSync(catalogRoot).isDirectory();
}
