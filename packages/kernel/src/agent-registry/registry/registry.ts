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
 * Boot fails with an AggregateError of per-agent RegistryErrors.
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
import { RegistryError } from "./types";
import { validateVariables } from "./validate-variables";
import { Schema } from "effect"

// TODO(port:S-STRUCT) LoadOne stays a TypeScript type: it uses the imported type AgentDefinition.
interface LoadOne {
	def: AgentDefinition | null;
	error: RegistryError | null;
}

function loadManifest(manifestFile: string): NormalizedAgentManifest {
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(manifestFile, "utf8"));
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new RegistryError(manifestFile, [
			`invalid agent.json (parse error): ${msg}`,
		]);
	}
	const shape = validateAgentManifestShape(parsed);
	if (!shape.valid) {
		throw new RegistryError(
			manifestFile,
			shape.errors.map((error) => `invalid agent.json: ${error}`),
		);
	}
	return normalizeAgentManifest(parsed as AgentManifest);
}

// TODO(port:S-STRUCT) LoadedPromptJson stays a TypeScript type: it uses the imported type PromptDocument.
interface LoadedPromptJson {
	document: PromptDocument;
	promptFile: string;
}

/**
 * Load and shape-validate the bundle's `prompt.json` (the canonical prompt
 * artifact per D70) — `<dir>/prompt.json` first, then `<dir>/prompt/prompt.json`.
 * Throws RegistryError on a missing file, unparseable JSON, or a document that
 * fails the PromptDocument shape check.
 */
function loadPromptJson(
	manifestFile: string,
	layout: AgentBundleLayout = resolveBundleLayout(dirname(manifestFile)),
): LoadedPromptJson {
	const promptFile = layout.prompt.path;
	if (!promptFile) {
		throw new RegistryError(manifestFile, [
			"missing prompt.json: an agent directory must contain a canonical PromptDocument at " +
				`${join(layout.dir, "prompt.json")} or ${join(layout.dir, "prompt", "prompt.json")}`,
		]);
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(readFileSync(promptFile, "utf8"));
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		throw new RegistryError(manifestFile, [
			`invalid prompt.json (parse error): ${msg}`,
		]);
	}
	const shape = validatePromptDocumentShape(parsed);
	if (!shape.valid) {
		throw new RegistryError(
			manifestFile,
			shape.errors.map((error) => `invalid prompt.json: ${error}`),
		);
	}
	return { document: parsed as PromptDocument, promptFile };
}

// TODO(port:A-FN): importContextSidecar: convertible: no await or throw in try, no runner in reach, no returned Promise
/** context sidecar (context.ts | context/index.ts): default export or named `context`, { loaders, assemble }. */
async function importContextSidecar(
	contextModulePath: string,
	manifestFile: string,
): Promise<AgentContextResolver> {
	const imported = (await import(pathToFileURL(contextModulePath).href)) as {
		default?: unknown;
		context?: unknown;
	};
	const candidate = (imported.default ?? imported.context) as
		| Partial<AgentContextResolver>
		| undefined;
	if (
		!candidate ||
		!Array.isArray(candidate.loaders) ||
		typeof candidate.assemble !== "function"
	) {
		throw new RegistryError(manifestFile, [
			`context.ts must export (default or named "context") an object with loaders[] and assemble(): ${contextModulePath}`,
		]);
	}
	return candidate as AgentContextResolver;
}

// TODO(port:A-FN): importToolsSidecar: convertible: no await or throw in try, no runner in reach, no returned Promise
/** tools.ts sidecar: default export or named `tools`, a register function. */
async function importToolsSidecar(
	toolsModulePath: string,
	manifestFile: string,
): Promise<AgentPrivateTools> {
	const imported = (await import(pathToFileURL(toolsModulePath).href)) as {
		default?: unknown;
		tools?: unknown;
	};
	const candidate = imported.default ?? imported.tools;
	if (typeof candidate !== "function") {
		throw new RegistryError(manifestFile, [
			`tools.ts must export (default or named "tools") a register function: ${toolsModulePath}`,
		]);
	}
	return candidate as AgentPrivateTools;
}

// TODO(port:A-FN): importStateSidecar: convertible: no await or throw in try, no runner in reach, no returned Promise
/**
 * state.ts sidecar: default export or named `state`, an object with
 * seed/update/render. The kernel never looks inside the state itself — the
 * only structural requirement enforced here is the three functions.
 */
async function importStateSidecar(
	stateModulePath: string,
	manifestFile: string,
): Promise<StateModule> {
	const imported = (await import(pathToFileURL(stateModulePath).href)) as {
		default?: unknown;
		state?: unknown;
	};
	const candidate = (imported.default ?? imported.state) as
		| Partial<StateModule>
		| undefined;
	if (
		!candidate ||
		typeof candidate.seed !== "function" ||
		typeof candidate.update !== "function" ||
		typeof candidate.render !== "function"
	) {
		throw new RegistryError(manifestFile, [
			`state.ts must export (default or named "state") an object with seed(), update() and render(): ${stateModulePath}`,
		]);
	}
	return candidate as StateModule;
}

function expandToolProfiles(
	manifest: NormalizedAgentManifest,
	toolProfiles: Record<string, string[]>,
	manifestFile: string,
): string[] {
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
		throw new RegistryError(
			manifestFile,
			unknown.map(
				(name) =>
					`unknown tool profile "${name}" — known profiles: ${known.length ? known.join(", ") : "(none configured)"}`,
			),
		);
	}
	return expanded;
}

/** Derived prompt state: rendered body, content hash, non-fatal warnings. */
export const AgentPromptState = Schema.Struct({
  body: Schema.mutableKey(Schema.String),
  promptHash: Schema.mutableKey(Schema.String),
  warnings: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String)))
})
export type AgentPromptState = typeof AgentPromptState.Type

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
	const promptValidation = validatePrompt(document, {
		declaredVariables: Object.keys(manifest.variables),
	});
	const errors = promptValidation.diagnostics.filter(
		(diagnostic) => diagnostic.severity === "error",
	);
	if (errors.length > 0) {
		throw new RegistryError(
			manifestFile,
			errors.map((diagnostic) => `${diagnostic.code}: ${diagnostic.message}`),
		);
	}

	const body = renderXmlMarkdown(document);
	const promptHash = hashPrompt(document);
	const result = validateVariables(body, manifest.variables);
	if (result.missingDeclarations.length > 0) {
		throw new RegistryError(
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
}

// TODO(port:A-FN): loadOne: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
async function loadOne(
	manifestFile: string,
	toolProfiles: Record<string, string[]>,
	catalogListed: boolean,
): Promise<LoadOne> {
	const agentDir = dirname(manifestFile);
	const bundleLayout = resolveBundleLayout(agentDir);
	try {
		const manifest = loadManifest(manifestFile);
		const profileTools = expandToolProfiles(manifest, toolProfiles, manifestFile);
		const { document: promptDocument, promptFile } = loadPromptJson(
			manifestFile,
			bundleLayout,
		);
		const promptState = buildAgentPromptState(manifest, promptDocument, manifestFile);

		const promptFileMtimeMs = statSync(promptFile).mtimeMs;
		const contextModulePath = bundleLayout.context.path;
		const toolsModulePath = bundleLayout.tools.path;
		const contextResolver = contextModulePath
			? await importContextSidecar(contextModulePath, manifestFile)
			: null;
		const privateTools = toolsModulePath
			? await importToolsSidecar(toolsModulePath, manifestFile)
			: null;
		const stateModulePath = bundleLayout.state.path;
		const stateModule = stateModulePath
			? await importStateSidecar(stateModulePath, manifestFile)
			: null;
		const harvested = privateTools
			? await harvestPrivateToolsFromRegister(privateTools)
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

		return {
			def: {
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
			},
			error: null,
		};
	} catch (err) {
		if (err instanceof RegistryError) {
			return { def: null, error: err };
		}
		const msg = err instanceof Error ? err.message : String(err);
		return { def: null, error: new RegistryError(manifestFile, [msg]) };
	}
}

// TODO(port:S-STRUCT) BuildRegistryOptions stays a TypeScript type: it uses the imported type CatalogRootSpec.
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

// TODO(port:A-FN): buildRegistry: it uses `loadOne` where the rule cannot yield an Effect, and a runner must not run inside an Effect
export async function buildRegistry(
	opts: BuildRegistryOptions,
): Promise<AgentRegistry> {
	const roots = opts.roots.map((root) =>
		typeof root === "string"
			? { path: root, listed: true }
			: { path: root.path, listed: root.listed ?? true },
	);
	if (roots.length === 0) {
		throw new Error("buildRegistry requires at least one catalog root");
	}
	for (const root of roots) {
		if (!existsSync(root.path)) {
			throw new Error(`agent catalog root not found at ${root.path}`);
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
		const { def, error } = await loadOne(
			manifestFile,
			toolProfiles,
			catalogListed,
		);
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
		throw new AggregateError(
			errors,
			`Agent registry validation failed (${errors.length} agent(s))`,
		);
	}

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

	return {
		get(name: string): AgentDefinition {
			const def = defs.get(name);
			if (!def) throw new Error(`Agent not found in registry: ${name}`);
			return def;
		},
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
		reloadAgentPrompt(name: string): AgentDefinition {
			const current = defs.get(name);
			if (!current) throw new Error(`Agent not found in registry: ${name}`);
			const { document, promptFile } = loadPromptJson(current.manifestFile);
			const state = buildAgentPromptState(
				current.manifest,
				document,
				current.manifestFile,
			);
			return hotSwapPrompt(
				current,
				document,
				promptFile,
				state,
				statSync(promptFile).mtimeMs,
			);
		},
		refreshAgentPromptFromDisk(name: string) {
			const current = defs.get(name);
			if (!current) throw new Error(`Agent not found in registry: ${name}`);

			// stat first: an unchanged mtime answers without touching file
			// contents, so read-path callers can refresh on every request.
			let mtimeMs: number;
			try {
				mtimeMs = statSync(current.promptFile).mtimeMs;
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				return {
					def: current,
					changed: false,
					error: new RegistryError(current.manifestFile, [
						`prompt.json stat failed: ${msg}`,
					]),
				};
			}
			if (mtimeMs === current.promptFileMtimeMs) {
				return { def: current, changed: false, error: null };
			}

			try {
				const { document, promptFile } = loadPromptJson(current.manifestFile);
				const state = buildAgentPromptState(
					current.manifest,
					document,
					current.manifestFile,
				);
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
			} catch (err) {
				// A failing document (e.g. a mid-edit half-written file) keeps the
				// cached entry — and its mtime, so the next call retries the read.
				const error =
					err instanceof RegistryError
						? err
						: new RegistryError(current.manifestFile, [
								err instanceof Error ? err.message : String(err),
							]);
				return { def: current, changed: false, error };
			}
		},
		reloadAgentManifest(name: string): AgentDefinition {
			const current = defs.get(name);
			if (!current) throw new Error(`Agent not found in registry: ${name}`);

			// Re-read + re-validate the manifest from disk (shape check first).
			const manifest = loadManifest(current.manifestFile);
			if (manifest.name !== current.name) {
				throw new RegistryError(current.manifestFile, [
					`manifest.name: hot-reload cannot rename an agent (was "${current.name}", got "${manifest.name}")`,
				]);
			}

			// Re-expand tool profiles against the boot-time profile map, then
			// re-validate the prompt against the (possibly changed) declared
			// variables. Both throw RegistryError on failure — the cached entry
			// is left untouched because we only swap defs after all checks pass.
			const profileTools = expandToolProfiles(manifest, toolProfiles, current.manifestFile);
			const promptState = buildAgentPromptState(
				manifest,
				current.promptDocument,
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
				throw new RegistryError(current.manifestFile, spawnerViolations);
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
		},
	};
}

export function catalogDirExists(catalogRoot: string): boolean {
	return existsSync(catalogRoot) && statSync(catalogRoot).isDirectory();
}
