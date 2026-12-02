import { Schema } from "effect"

/**
 * The public types of `@codecaine-ai/agent-kernel/archon-provider`: a local
 * structural copy of the parts of Archon's provider contract the provider
 * uses, because `@archon/provider-contract` is not on npm. The subpath's
 * `types` condition points here, so a consumer such as the Archon fork
 * type-checks this file only, not the kernel behind it. The fork's
 * registration checks the provider with `satisfies IAgentProvider`, so a
 * drift fails its type check.
 */

export const ProviderFailureClass = Schema.Literals(["auth", "quota_exhausted", "budget_exceeded", "misconfigured", "rate_limited", "overloaded", "transient", "unknown"])
export type ProviderFailureClass = typeof ProviderFailureClass.Type

export const AgentKernelChunk = Schema.Union([Schema.Struct({ type: Schema.mutableKey(Schema.Literal("agent_message_chunk")), text: Schema.mutableKey(Schema.String) }), Schema.Struct({ type: Schema.mutableKey(Schema.Literal("result")), sessionId: Schema.mutableKey(Schema.optionalKey(Schema.String)), text: Schema.mutableKey(Schema.optionalKey(Schema.String)), structuredOutput: Schema.mutableKey(Schema.optionalKey(Schema.Unknown)), isError: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)), errors: Schema.mutableKey(Schema.optionalKey(Schema.mutable(Schema.Array(Schema.String)))), failure: Schema.mutableKey(Schema.optionalKey(Schema.Struct({ class: Schema.mutableKey(ProviderFailureClass), evidence: Schema.mutableKey(Schema.String) }))) }), Schema.Struct({ type: Schema.mutableKey(Schema.Literal("settled")) })])
export type AgentKernelChunk = typeof AgentKernelChunk.Type

/** An `extract:` node of the fork: one BAML function of the workflow's pack. */
export const ExtractModelNode = Schema.Struct({
  kind: Schema.mutableKey(Schema.Literal("extract")),
  function: Schema.mutableKey(Schema.String),
  tier: Schema.mutableKey(Schema.Literals(["fast", "standard", "strong"])),
  /** Extra calls after a parse failure or a schema miss. */
  retries: Schema.mutableKey(Schema.Number)
})
export type ExtractModelNode = typeof ExtractModelNode.Type

/** A `decide:` node of the fork: one choice question on a classifier. */
export const DecideModelNode = Schema.Struct({
  kind: Schema.mutableKey(Schema.Literal("decide")),
  question: Schema.mutableKey(Schema.String),
  /** Always holds `other`. */
  enum: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))),
  /** A Pi model ref, `typesafe/jev-1.13.0` unless the YAML names another. */
  classifier: Schema.mutableKey(Schema.String),
  threshold: Schema.mutableKey(Schema.optionalKey(Schema.Struct({ minProbability: Schema.mutableKey(Schema.Number), minMargin: Schema.mutableKey(Schema.Number) })))
})
export type DecideModelNode = typeof DecideModelNode.Type

/** `nodeConfig.model_node`, set on the fork's extract and decide nodes. */
export const ModelNodeConfig = Schema.Union([ExtractModelNode, DecideModelNode])
export type ModelNodeConfig = typeof ModelNodeConfig.Type

// TODO(port:S-STRUCT) AgentKernelSendQueryOptions stays a TypeScript type: it uses the type AbortSignal, which has no Schema here.
export interface AgentKernelSendQueryOptions {
	model?: string;
	abortSignal?: AbortSignal;
	outputFormat?: { type: "json_schema"; schema: Record<string, unknown> };
	/** `PACK_DIR` names the pack root of the workflow, or is empty outside a pack. */
	env?: Record<string, string>;
	assistantConfig?: Record<string, unknown>;
	/** Archon's raw node config. The provider reads only `model_node`. */
	nodeConfig?: { model_node?: unknown; [key: string]: unknown };
}

export const AgentKernelCapabilities = Schema.Struct({
  backgroundWork: Schema.mutableKey(Schema.Literals(["reported", "none", "unobserved"])),
  sessionResume: Schema.mutableKey(Schema.Boolean),
  sessionFork: Schema.mutableKey(Schema.optionalKey(Schema.Boolean)),
  mcp: Schema.mutableKey(Schema.Boolean),
  hooks: Schema.mutableKey(Schema.Boolean),
  skills: Schema.mutableKey(Schema.Boolean),
  plugins: Schema.mutableKey(Schema.Boolean),
  agents: Schema.mutableKey(Schema.Boolean),
  toolRestrictions: Schema.mutableKey(Schema.Boolean),
  structuredOutput: Schema.mutableKey(Schema.Literals(["enforced", "best-effort", false])),
  requiresAllPropertiesRequired: Schema.mutableKey(Schema.Boolean),
  envInjection: Schema.mutableKey(Schema.Boolean),
  costControl: Schema.mutableKey(Schema.Boolean),
  costReporting: Schema.mutableKey(Schema.Boolean),
  effortControl: Schema.mutableKey(Schema.Boolean),
  fallbackModel: Schema.mutableKey(Schema.Boolean),
  sandbox: Schema.mutableKey(Schema.Boolean),
  settingSources: Schema.mutableKey(Schema.Boolean),
  nativeTools: Schema.mutableKey(Schema.Boolean),
  containerExec: Schema.mutableKey(Schema.Boolean)
})
export type AgentKernelCapabilities = typeof AgentKernelCapabilities.Type

export interface AgentKernelProvider {
	checkCredential(request: unknown): Promise<{ state: "not_checked"; source: "native" }>;
	sendQuery(
		prompt: string,
		cwd: string,
		resumeSessionId?: string,
		options?: AgentKernelSendQueryOptions,
	): AsyncGenerator<AgentKernelChunk>;
	getType(): string;
	getCapabilities(): AgentKernelCapabilities;
}

/**
 * `structuredOutput: 'enforced'`: Archon re-asks only a best-effort provider,
 * so a bundle answer that misses the node's schema fails the node with no
 * re-ask. The bundle owns its own tools, state and model, so every
 * Archon-side feature flag is off. `envInjection` is off too: sendQuery reads
 * the trace tags from `options.env`, but no codebase variable reaches the bundle.
 */
export const AGENT_KERNEL_CAPABILITIES: AgentKernelCapabilities = {
	backgroundWork: "none",
	sessionResume: false,
	mcp: false,
	hooks: false,
	skills: false,
	plugins: false,
	agents: false,
	toolRestrictions: false,
	structuredOutput: "enforced",
	requiresAllPropertiesRequired: false,
	envInjection: false,
	costControl: false,
	costReporting: false,
	effortControl: false,
	fallbackModel: false,
	sandbox: false,
	settingSources: false,
	nativeTools: false,
	containerExec: false,
};

/** The output of a decide node, the fixed `output_format` of the fork's grammar. */
export const DecideResult = Schema.Struct({
  choice: Schema.mutableKey(Schema.String),
  reason: Schema.mutableKey(Schema.String),
  probability: Schema.mutableKey(Schema.Number),
  abstained: Schema.mutableKey(Schema.Boolean)
})
export type DecideResult = typeof DecideResult.Type

/** Implemented in `./index.ts`, which checks its signature against this one. */
export declare function createAgentKernelProvider(opts: { root: string }): AgentKernelProvider;
