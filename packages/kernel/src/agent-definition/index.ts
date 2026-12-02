import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

import type { AgentContextResolver } from "../context";
import type { StateModule, WindowPolicy } from "../state/types";
import { validateAgentManifestShape } from "./agent-manifest-schema";
import { Schema } from "effect"

export {
	AGENT_MANIFEST_SCHEMA_ID,
	agentManifestJsonSchema,
	validateAgentManifestShape,
	type AgentManifestShapeResult,
} from "./agent-manifest-schema";

export {
	SPAWNER_TOOL_MARKER,
	SPAWNER_WILDCARD,
	defineSpawnerTool,
	getSpawnerToolMeta,
	spawnAllowed,
	type SpawnerDispatch,
	type SpawnerDispatchOptions,
	type SpawnerToolContext,
	type SpawnerToolDeclaration,
	type SpawnerToolDefinition,
	type SpawnerToolMeta,
} from "./spawner-tool";

export const AgentVariableDeclaration = Schema.Struct({
  default: Schema.mutableKey(Schema.optionalKey(Schema.Unknown)),
  description: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  optional: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)),
  required: Schema.mutableKey(Schema.optionalKey(Schema.Boolean))
})
export type AgentVariableDeclaration = typeof AgentVariableDeclaration.Type

export const AgentExtensionsConfig = Schema.Union([Schema.Literal(true), Schema.mutable(Schema.Array(Schema.String)), Schema.Literal(false)])
export type AgentExtensionsConfig = typeof AgentExtensionsConfig.Type

// TODO(port:S-STRUCT) AgentStateConfig stays a TypeScript type: it uses the imported type WindowPolicy.
/**
 * Optional `state` block in agent.json. Declaring a window policy activates
 * the state extension even for an agent with no `state.ts` sidecar — that is
 * the "base agent, bounded window" case. A manifest with no `state` block and
 * no sidecar stays a complete pass-through.
 */
export interface AgentStateConfig {
	window?: WindowPolicy;
}

export type AgentPrivateTools<TRuntime = unknown> = (
	pi: ExtensionAPI,
	runtime?: TRuntime,
) => void | Promise<void>;

export const AgentVariantDefinition = Schema.Struct({
  model: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  thinking: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  maxTurns: Schema.mutableKey(Schema.optionalKey(Schema.Number)),
  runInBackground: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)),
  displayLabel: Schema.mutableKey(Schema.optionalKey(Schema.String))
})
export type AgentVariantDefinition = typeof AgentVariantDefinition.Type

/**
 * The agent manifest — the pure-data contents of an agent directory's
 * `agent.json` (D76). The system prompt is NOT part of the manifest: the
 * registry pairs it with a sibling `prompt.json` (canonical PromptDocument,
 * D70); `context.ts` and `tools.ts` attach by filename convention.
 */
/**
 * Where an agent may run. "app" (the default): only inside its owning app
 * harness — its sidecars may bind app services, and standalone harnesses
 * (the TUI, future spawn_agent gates) classify it without evaluating them.
 * "any": standalone-safe; sidecars must load under plain Node (doctor
 * verifies this).
 */
export const AgentHost = Schema.Literals(["app", "any"])
export type AgentHost = typeof AgentHost.Type

// TODO(port:S-STRUCT) AgentManifest stays a TypeScript type: it uses AgentStateConfig, which stays a TypeScript type.
export interface AgentManifest {
	$schema?: string;
	name: string;
	description: string;
	/** Model id or a kernel-config alias resolved at spawn (D76/4b). */
	model: string;
	/** Runtime placement (see AgentHost). Absent = "app". */
	host?: AgentHost;
	thinking?: string;
	maxTurns?: number;
	coreTools?: string[];
	disallowedTools?: string[];
	extensions?: AgentExtensionsConfig;
	runInBackground?: boolean;
	/** Named tool bundles expanded from kernel-config `toolProfiles` at boot. */
	toolProfiles?: string[];
	variables?: Record<string, AgentVariableDeclaration>;
	/** Sanctioned per-spawn overrides selected via spawn `variant` option. */
	variants?: Record<string, AgentVariantDefinition>;
	/** Per-agent state/window configuration (see AgentStateConfig). */
	state?: AgentStateConfig;
}

// TODO(port:S-STRUCT) NormalizedAgentManifest stays a TypeScript type: it intersects `AgentManifest`, which is not a struct of this file.
export type NormalizedAgentManifest = AgentManifest & {
	host: AgentHost;
	coreTools: string[];
	disallowedTools: string[];
	extensions: AgentExtensionsConfig;
	runInBackground: boolean;
	toolProfiles: string[];
	variables: Record<string, AgentVariableDeclaration>;
	variants: Record<string, AgentVariantDefinition>;
};

/** Fill manifest defaults without validating. Prefer `defineAgent`. */
export function normalizeAgentManifest(
	manifest: AgentManifest,
): NormalizedAgentManifest {
	return {
		...manifest,
		host: manifest.host ?? "app",
		coreTools: manifest.coreTools ?? [],
		disallowedTools: manifest.disallowedTools ?? [],
		extensions: manifest.extensions ?? true,
		runInBackground: manifest.runInBackground ?? false,
		toolProfiles: manifest.toolProfiles ?? [],
		variables: manifest.variables ?? {},
		variants: manifest.variants ?? {},
	};
}

/**
 * Typed helper that validates and normalizes an agent manifest object.
 *
 * Since D76 the registry entry point is the `agent.json` file itself —
 * `defineAgent` is no longer imported by agent bundles. It survives as the
 * programmatic way to construct a valid manifest (generators, tests, tooling
 * that writes agent.json files). Throws on a manifest that fails the shared
 * JSON Schema shape check.
 */
export function defineAgent(manifest: AgentManifest): NormalizedAgentManifest {
	const shape = validateAgentManifestShape(manifest);
	if (!shape.valid) {
		throw new Error(
			`defineAgent: invalid agent manifest\n  - ${shape.errors.join("\n  - ")}`,
		);
	}
	return normalizeAgentManifest(manifest);
}

export function defineContext<TResolver extends AgentContextResolver>(
	resolver: TResolver,
): TResolver {
	return resolver;
}

export function defineTools<TRuntime = unknown>(
	tools: AgentPrivateTools<TRuntime>,
): AgentPrivateTools<TRuntime> {
	return tools;
}

/**
 * Typed helper for the optional `state.ts` sidecar — the seed/update/render
 * contract. Mirrors defineContext / defineTools; re-exported from the kernel
 * root so agent bundles import it the same way.
 */
export function defineState<S>(module: StateModule<S>): StateModule<S> {
	return module;
}
