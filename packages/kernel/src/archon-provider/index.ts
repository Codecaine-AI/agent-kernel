/**
 * `@codecaine-ai/agent-kernel/archon-provider`: an Archon agent provider that
 * runs a kernel bundle as an AI node. A node selects it with
 * `provider: agent-kernel` and names the bundle as its `model`.
 *
 * Archon makes a new provider for each node attempt, so the kernels live in a
 * module-scope cache keyed by root and settings. Every provider for one root
 * shares one database handle and one kernel id, providers with equal settings
 * share one kernel, and each node attempt runs in its own `archon-node`
 * container under the run's `archon-run` container.
 *
 * A node with `nodeConfig.model_node` is an extract or decide node of the
 * fork. It runs in the same containers, through `./model-nodes.ts`: an
 * extract on the kernel of its pack, a decide on the base kernel.
 *
 * The Archon provider shape lives in `./contract.ts`, the file the
 * subpath's `types` condition names.
 */
import { join } from "node:path";

import {
	ensureKernelObservabilitySchema,
	kernelDatabasePath,
	openKernelDatabase,
	updateContainerStatus,
	type ContainerStatus,
	type KernelDatabase,
} from "@codecaine-ai/agent-kernel-db";
import { TRACE_TAGS, type TraceTags } from "@codecaine-ai/agent-kernel-protocol";

import { createKernel, type KernelCallsConfig, type KernelInstance } from "../index";
import type { CallEngine } from "../model-nodes/types";
import {
	AGENT_KERNEL_CAPABILITIES,
	type AgentKernelChunk,
	type AgentKernelProvider,
	type AgentKernelSendQueryOptions,
	type ProviderFailureClass,
} from "./contract";
import type * as contract from "./contract";
import {
	loadPackCallEngine,
	decideNode,
	decodeModelNode,
	extractNode,
	matchOutputFormat,
	type ModelNodeError,
	type ModelNodeConfig,
	type ModelNodeScope,
	type PackCalls,
} from "./model-nodes";
import { Data, Effect, Queue, Schema, Stream } from "effect";

import { ForeignFailure, fromPromise, runSync } from "../lib/run";

// Port note: these callbacks keep the Promise contract of Pi or Archon (tool execute, model runtime, fetch, provider). They await foreign calls and have no failure of their own.

export {
	AGENT_KERNEL_CAPABILITIES,
	type AgentKernelCapabilities,
	type AgentKernelChunk,
	type AgentKernelProvider,
	type AgentKernelSendQueryOptions,
	type DecideModelNode,
	type DecideResult,
	type ExtractModelNode,
	type ModelNodeConfig,
	type ProviderFailureClass,
} from "./contract";
export { loadPackCallEngine } from "./model-nodes";

/** The one kernel id of every Archon kernel. Container ids derive from it, so it never changes. */
export const ARCHON_KERNEL_ID = "archon-provider-agent-kernel";

/** The container kinds this provider owns. */
export const ARCHON_RUN_KIND = "archon-run";
export const ARCHON_NODE_KIND = "archon-node";

/** The `assistants.agent-kernel` block of Archon's config, after parsing. */
export const AgentKernelSettings = Schema.Struct({
  catalogRoots: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))),
  /** Model aliases, such as `fast`, `standard` and `strong`. */
  aliases: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.String))),
  piAgentDir: Schema.mutableKey(Schema.optional(Schema.String))
})
export type AgentKernelSettings = typeof AgentKernelSettings.Type

// ---------------------------------------------------------------------------
// Settings and kernels
// ---------------------------------------------------------------------------

class ProviderError extends Data.TaggedError("ProviderError")<{
	readonly failureClass: ProviderFailureClass;
	readonly message: string;
}> {
	constructor(failureClass: ProviderFailureClass, message: string) {
		super({ failureClass, message });
	}
}

function isStringRecord(value: unknown): value is Record<string, string> {
	return (
		typeof value === "object" &&
		value !== null &&
		!Array.isArray(value) &&
		Object.values(value).every((v) => typeof v === "string")
	);
}

/** The node was cancelled: it has no result. */
class NodeAborted extends Data.TaggedError("NodeAborted")<{ readonly message: string }> {
	constructor() {
		super({ message: "Query aborted" });
	}
}

const agentKernelSettings = (raw: Record<string, unknown> | undefined): Effect.Effect<AgentKernelSettings, ProviderError> => {
	const { catalogRoots, aliases, piAgentDir } = raw ?? {};
	if (
		!Array.isArray(catalogRoots) ||
		catalogRoots.length === 0 ||
		!catalogRoots.every((root) => typeof root === "string")
	) {
		return Effect.fail(
			new ProviderError("misconfigured", "assistants.agent-kernel.catalogRoots must list at least one bundle folder"),
		);
	}
	if (aliases !== undefined && !isStringRecord(aliases)) {
		return Effect.fail(new ProviderError("misconfigured", "assistants.agent-kernel.aliases must map names to model refs"));
	}
	if (piAgentDir !== undefined && typeof piAgentDir !== "string") {
		return Effect.fail(new ProviderError("misconfigured", "assistants.agent-kernel.piAgentDir must be a path"));
	}
	return Effect.succeed({
		catalogRoots,
		aliases: aliases ?? {},
		...(piAgentDir !== undefined && { piAgentDir }),
	});
};

/** Reads `assistants.agent-kernel`. Archon's strict schema already refused bad config at load. Throws ProviderError. */
export function parseAgentKernelSettings(raw: Record<string, unknown> | undefined): AgentKernelSettings {
	return runSync(agentKernelSettings(raw));
}

export interface CreateArchonKernelOptions<TCalls = unknown> {
	root: string;
	db: KernelDatabase;
	settings: AgentKernelSettings;
	/** A call engine for `kernel.call`, such as the BAML engine of a pack. */
	calls?: KernelCallsConfig<TCalls>;
}

/**
 * The kernel every Archon kernel shares the shape of: the fixed kernel id,
 * state under `root`, Pi sessions under `<root>/.agent-kernel/pi-sessions`,
 * and the catalog roots, aliases and Pi agent dir of the settings.
 */
export function createArchonKernel<TCalls = unknown>(
	opts: CreateArchonKernelOptions<TCalls>,
): KernelInstance<unknown, TCalls> {
	return createKernel<unknown, TCalls>({
		id: ARCHON_KERNEL_ID,
		db: opts.db,
		catalog: { roots: opts.settings.catalogRoots },
		models: { aliases: opts.settings.aliases },
		stateRoot: opts.root,
		piSessionsDir: join(opts.root, ".agent-kernel", "pi-sessions"),
		...(opts.settings.piAgentDir !== undefined && { piAgentDir: opts.settings.piAgentDir }),
		...(opts.calls !== undefined && { calls: opts.calls }),
	});
}

export interface ArchonKernelEntry {
	kernel: KernelInstance;
	db: KernelDatabase;
	settings: AgentKernelSettings;
}

const databases = new Map<string, Promise<KernelDatabase>>();
/** Base kernels by root and settings, and pack kernels by root, settings and pack folder. */
const kernels = new Map<string, Promise<ArchonKernelEntry>>();

/** The one database handle of `root`, on `<root>/.agent-kernel/trace.db`. A failed open is not cached. */
function archonDatabase(root: string): Promise<KernelDatabase> {
	let entry = databases.get(root);
	if (!entry) {
		entry = (async () => {
			const { db } = openKernelDatabase({ path: kernelDatabasePath(root) });
			await ensureKernelObservabilitySchema(db);
			return db;
		})();
		entry.catch(() => databases.delete(root));
		databases.set(root, entry);
	}
	return entry;
}

/**
 * The cached kernel of `root` and the settings in `assistantConfig`. Equal
 * settings share one kernel. Different settings get their own kernel, on the
 * same database handle, kernel id and state root. A failed build is not cached.
 */
export function archonKernel(
	root: string,
	assistantConfig: Record<string, unknown> | undefined,
): Promise<ArchonKernelEntry> {
	return cachedKernel(root, assistantConfig, null, async () => undefined);
}

/**
 * The cached kernel of the pack at `packDir`: the base kernel's id, database
 * handle, state root, aliases and Pi agent dir, with the call engine that
 * `loadEngine` builds from the pack on first use. `createKernel` takes its
 * call engine once, so each pack needs its own kernel. A failed build is not cached.
 */
export function archonPackKernel(
	root: string,
	assistantConfig: Record<string, unknown> | undefined,
	packDir: string,
	loadEngine: (packDir: string) => Promise<CallEngine<PackCalls>> = loadPackCallEngine,
): Promise<ArchonKernelEntry> {
	return cachedKernel(root, assistantConfig, packDir, () => loadEngine(packDir));
}

function cachedKernel(
	root: string,
	assistantConfig: Record<string, unknown> | undefined,
	packDir: string | null,
	loadEngine: () => Promise<CallEngine<PackCalls> | undefined>,
): Promise<ArchonKernelEntry> {
	return kernelEntry(root, parseAgentKernelSettings(assistantConfig), packDir, loadEngine);
}

function kernelEntry(
	root: string,
	settings: AgentKernelSettings,
	packDir: string | null,
	loadEngine: () => Promise<CallEngine<PackCalls> | undefined>,
): Promise<ArchonKernelEntry> {
	const aliases = Object.entries(settings.aliases).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
	const key = JSON.stringify([root, settings.catalogRoots, aliases, settings.piAgentDir ?? null, packDir]);
	let entry = kernels.get(key);
	if (!entry) {
		entry = Promise.all([archonDatabase(root), loadEngine()]).then(([db, engine]) => ({
			kernel: createArchonKernel({ root, db, settings, ...(engine !== undefined && { calls: { engine } }) }),
			db,
			settings,
		}));
		entry.catch(() => kernels.delete(key));
		kernels.set(key, entry);
	}
	return entry;
}

// ---------------------------------------------------------------------------
// sendQuery
// ---------------------------------------------------------------------------

/** The trace tags of the node attempt, from the `TRACE_*` variables Archon sets. An empty value is unset. */
export function traceTagsFromEnv(env: Record<string, string | undefined>): TraceTags {
	const tags: TraceTags = {};
	for (const { tag, env: name } of TRACE_TAGS) {
		const value = env[name];
		if (value) tags[tag] = value;
	}
	return tags;
}

/**
 * Records in `ends` where each `{` that is outside a string, read from `start`,
 * closes (-1 when it does not). It stops where `start` closes. Outside a
 * string, `\"` is text and opens none: no JSON has it, but the object around it
 * still ends at its own brace. Returns the number of characters read.
 */
function matchBraces(text: string, start: number, ends: Map<number, number>): number {
	const open: number[] = [];
	let inString = false;
	let i = start;
	for (; i < text.length; i += 1) {
		const char = text[i];
		if (inString) {
			if (char === "\\") i += 1;
			else if (char === '"') inString = false;
		} else if (char === '"') inString = true;
		else if (char === "\\" && text[i + 1] === '"') i += 1;
		else if (char === "{") {
			ends.set(i, -1);
			open.push(i);
		} else if (char === "}") {
			ends.set(open.pop()!, i);
			if (open.length === 0) break;
		}
	}
	return i - start + 1;
}

/**
 * The last balanced JSON object in `text`, for a reply with a `}` in the prose
 * after its JSON. A pass covers every brace it reads outside a string, so a few
 * passes are enough. A text that needs more has no clear answer, and the limit
 * keeps the search linear.
 */
function lastBalancedObject(text: string): Record<string, unknown> | undefined {
	const ends = new Map<number, number>();
	let last: Record<string, unknown> | undefined;
	let budget = text.length * 8;
	let start = text.indexOf("{");
	while (start >= 0) {
		if (!ends.has(start)) {
			if (budget <= 0) return undefined;
			budget -= matchBraces(text, start, ends);
		}
		const end = ends.get(start) ?? -1;
		if (end >= 0) {
			try {
				last = JSON.parse(text.slice(start, end + 1)) as Record<string, unknown>;
			} catch {
				// Braces in prose, or a broken object. An object inside it is not the answer.
			}
		}
		start = text.indexOf("{", (end >= 0 ? end : start) + 1);
	}
	return last;
}

/** The last JSON object in `text`, or undefined when it holds none. */
export function lastJsonObject(text: string): Record<string, unknown> | undefined {
	const end = text.lastIndexOf("}");
	for (let start = text.lastIndexOf("{", end); start >= 0; start = text.lastIndexOf("{", start - 1)) {
		try {
			const value: unknown = JSON.parse(text.slice(start, end + 1));
			if (typeof value === "object" && value !== null && !Array.isArray(value)) {
				return value as Record<string, unknown>;
			}
		} catch {
			// Not a whole object from this brace; try the one before it.
		}
		if (start === 0) break;
	}
	return lastBalancedObject(text);
}

/**
 * The node prompt with its output_format schema and the instruction to answer
 * with that JSON only, worded close to Archon's Pi provider. The bundle has no
 * structured_output tool, so the JSON reply is the only way to answer.
 */
function promptWithOutputFormat(prompt: string, schema: Record<string, unknown>): string {
	return `${prompt}

---

Deliver your final answer as your last message: reply with just one JSON object that matches the schema below, without prose or markdown code fences.

Schema:
${JSON.stringify(schema, null, 2)}`;
}

/** Why a node failed: its setup, a cancellation, or a kernel or Pi call. */
type NodeFailure = ProviderError | NodeAborted | ModelNodeError | ForeignFailure;

/** One event of a running bundle: a chunk for the reader, or the end of the bundle and its children. */
type BundleEvent = { readonly _tag: "Chunk"; readonly chunk: AgentKernelChunk } | { readonly _tag: "Settled" };

/**
 * One node attempt as a stream of chunks: the setup (settings, trace tags,
 * model node, bundle), its `archon-run` and `archon-node` containers, then
 * the model node or the bundle run. The stream fails with the node's failure.
 */
const nodeStream = (
	root: string,
	prompt: string,
	cwd: string,
	options: AgentKernelSendQueryOptions,
): Stream.Stream<AgentKernelChunk, NodeFailure> =>
	Stream.unwrap(
		Effect.gen(function* () {
			const settings = yield* agentKernelSettings(options.assistantConfig);
			const { kernel, db } = yield* fromPromise("archonKernel", () =>
				kernelEntry(root, settings, null, async () => undefined),
			);

			const tags = traceTagsFromEnv(options.env ?? {});
			const { run_id: runId, invocation_id: invocationId, attempt_id: attemptId } = tags;
			if (!runId || !invocationId || !attemptId) {
				return yield* new ProviderError(
					"misconfigured",
					"the node environment has no TRACE_RUN, TRACE_INVOCATION or TRACE_ATTEMPT",
				);
			}
			const modelNode = yield* decodeModelNode(options.nodeConfig?.model_node).pipe(
				Effect.mapError((failure) => new ProviderError("misconfigured", failure.message)),
			);
			const bundle = options.model ?? "";
			if (modelNode === undefined) {
				if (!bundle) return yield* new ProviderError("misconfigured", "the node names no bundle as its model");
				const registry = yield* fromPromise("kernel.registry", () => kernel.registry());
				if (registry.tryGet(bundle) === null) {
					return yield* new ProviderError(
						"misconfigured",
						`no bundle named '${bundle}' in assistants.agent-kernel.catalogRoots`,
					);
				}
			}

			const run = yield* fromPromise("kernel.container", () =>
				kernel.container({
					kind: ARCHON_RUN_KIND,
					key: [runId],
					traceTags: { ...(tags.engine !== undefined && { engine: tags.engine }), run_id: runId },
				}),
			);
			const node = yield* fromPromise("kernel.container", () =>
				kernel.container({
					kind: ARCHON_NODE_KIND,
					key: [runId, invocationId, attemptId],
					parent: run,
					...(tags.node_path !== undefined && { label: tags.node_path }),
					workingDir: cwd,
					traceTags: tags,
				}),
			);

			if (modelNode !== undefined) {
				return Stream.fromEffect(
					modelNodeRun(root, db, kernel, modelNode, { containerId: node.id, traceTags: tags, prompt }, options),
				);
			}
			return bundleStream(kernel, db, node.id, bundle, prompt, cwd, tags, options);
		}),
	);

/**
 * The bundle of an agent node, run in the node's container. The stream sends
 * the reply as whole blocks, then the result. backgroundWork "none": the node
 * ends only after the background agents its bundle started have ended.
 */
function bundleStream(
	kernel: KernelInstance,
	db: KernelDatabase,
	nodeId: string,
	bundle: string,
	prompt: string,
	cwd: string,
	tags: TraceTags,
	options: AgentKernelSendQueryOptions,
): Stream.Stream<AgentKernelChunk, NodeFailure> {
	// They run in the node's container, so parallel nodes on one kernel never wait for or stop each other's.
	const children = kernel.agentManager;
	// The node's own signal: it follows the caller's signal, and a reader that drops the stream also aborts it.
	const nodeAbort = new AbortController();
	const stopChildren = () => {
		nodeAbort.abort();
		children.abortContainer(nodeId);
	};
	// A cancelled node never starts, and a node cancelled while it ran has no result, as in Archon's Pi provider.
	const cancelled = () => options.abortSignal?.aborted === true;
	const input = options.outputFormat ? promptWithOutputFormat(prompt, options.outputFormat.schema) : prompt;

	let status: ContainerStatus = "error";
	let outcome: AgentKernelChunk | undefined;
	let failed: NodeFailure | undefined;
	let completed = false;
	let spawn: Promise<void> = Promise.resolve();

	const events = Stream.callback<BundleEvent>((queue) =>
		Effect.sync(() => {
			if (cancelled()) nodeAbort.abort();
			options.abortSignal?.addEventListener("abort", stopChildren, { once: true });

			// Deltas coalesce into whole blocks, sent at a tool start, a turn end and the end.
			let block = "";
			const flush = () => {
				if (block !== "") Queue.offerUnsafe(queue, { _tag: "Chunk", chunk: { type: "agent_message_chunk", text: block } });
				block = "";
			};
			spawn = (cancelled()
				? Promise.resolve(null)
				: kernel
						.spawnAgent(bundle, input, null, {
							workingDir: cwd,
							// The Pi session's working directory. With it, the transcript lands in the kernel's piSessionsDir.
							sessionDir: cwd,
							containerId: nodeId,
							traceTags: tags,
							phase: tags.node_path,
							signal: nodeAbort.signal,
							onTextDelta: (delta) => {
								block += delta;
							},
							onToolActivity: (activity) => {
								if (activity.type === "start") flush();
							},
							onTurnEnd: flush,
						})
						.then(async (result) => {
							await children.waitForContainer(nodeId);
							return result;
						})
			)
				.then(
					(result) => {
						flush();
						if (result === null || result.aborted || nodeAbort.signal.aborted) {
							status = "aborted";
							failed = new NodeAborted();
							return;
						}
						status = "done";
						const chunk: AgentKernelChunk = { type: "result", text: result.responseText };
						if (result.piSessionId !== undefined) chunk.sessionId = result.piSessionId;
						if (options.outputFormat) {
							const parsed = lastJsonObject(result.responseText);
							const structured = parsed && matchOutputFormat(parsed, options.outputFormat.schema);
							if (structured !== undefined) chunk.structuredOutput = structured;
						}
						outcome = chunk;
					},
					(error: unknown) => {
						flush();
						status = options.abortSignal?.aborted ? "aborted" : "error";
						failed = new ForeignFailure({ source: "kernel.spawnAgent", cause: error });
					},
				)
				.finally(() => {
					Queue.offerUnsafe(queue, { _tag: "Settled" });
					Queue.endUnsafe(queue);
				});
		}),
	);

	// The end of the bundle, read when the reader reaches it: the consumer can
	// cancel between the end of the spawn and this read.
	const settle = Effect.suspend((): Effect.Effect<ReadonlyArray<AgentKernelChunk>, NodeFailure> => {
		if (failed === undefined && cancelled()) {
			status = "aborted";
			failed = new NodeAborted();
		}
		if (failed !== undefined) return Effect.fail(failed);
		completed = true;
		return Effect.succeed(outcome ? [outcome] : []);
	});

	// A failed, cancelled or abandoned node stops its bundle and the children it left, before it waits for them.
	const finish = fromPromise("close the node", async () => {
		if (!completed) stopChildren();
		await spawn;
		// A reader that left before the result was read did not get a finished node.
		if (!completed && status === "done") status = "aborted";
		await children.waitForContainer(nodeId);
		options.abortSignal?.removeEventListener("abort", stopChildren);
		await kernel.traceWriter.flush();
		await updateContainerStatus(db, nodeId, status, { endedAt: new Date().toISOString() });
	}).pipe(Effect.orDie);

	return events.pipe(
		Stream.flatMap((event) =>
			event._tag === "Chunk" ? Stream.make(event.chunk) : Stream.fromIterableEffect(settle),
		),
		Stream.onExit(() => finish),
	);
}

/**
 * Runs an extract or decide node in its `archon-node` container and gives
 * its result, with the typed object as the structured output. Flushes the
 * trace writer of the kernel that ran the node and closes the container.
 */
function modelNodeRun(
	root: string,
	db: KernelDatabase,
	base: KernelInstance,
	modelNode: ModelNodeConfig,
	scope: ModelNodeScope,
	options: AgentKernelSendQueryOptions,
): Effect.Effect<AgentKernelChunk, NodeFailure> {
	const cancelled = () => options.abortSignal?.aborted === true;
	const signal = options.abortSignal;
	let ran = base;
	let status: ContainerStatus = "error";
	return Effect.gen(function* () {
		if (cancelled()) return yield* new NodeAborted();
		let structured: Record<string, unknown>;
		if (modelNode.kind === "extract") {
			const packDir = options.env?.PACK_DIR;
			if (!packDir) {
				return yield* new ProviderError(
					"misconfigured",
					"the extract node has an empty PACK_DIR: put the workflow in a pack whose root holds baml_src and the generated baml_client",
				);
			}
			const outputFormat = options.outputFormat;
			if (!outputFormat) return yield* new ProviderError("misconfigured", "the extract node has no output_format");
			ran = (yield* fromPromise("archonPackKernel", () => archonPackKernel(root, options.assistantConfig, packDir))).kernel;
			const packKernel = ran;
			structured = yield* extractNode(packKernel, modelNode, outputFormat.schema, { ...scope, ...(signal && { signal }) });
		} else {
			structured = { ...(yield* decideNode(base, modelNode, { ...scope, ...(signal && { signal }) })) };
		}
		if (cancelled()) return yield* new NodeAborted();
		status = "done";
		const chunk: AgentKernelChunk = { type: "result", text: JSON.stringify(structured), structuredOutput: structured };
		return chunk;
	}).pipe(
		Effect.tapError(() =>
			Effect.sync(() => {
				if (cancelled()) status = "aborted";
			}),
		),
		Effect.onExit(() =>
			fromPromise("close the node", async () => {
				await ran.traceWriter.flush();
				await updateContainerStatus(db, scope.containerId, status, { endedAt: new Date().toISOString() });
			}).pipe(Effect.orDie),
		),
	);
}

const messageOf = (error: unknown): string => {
	const cause = error instanceof ForeignFailure ? error.cause : error;
	return cause instanceof Error ? cause.message : String(cause);
};

function failureResult(error: NodeFailure): AgentKernelChunk {
	const message = messageOf(error) || "agent-kernel node failed";
	return {
		type: "result",
		isError: true,
		errors: [message],
		failure: {
			class: error instanceof ProviderError ? error.failureClass : "unknown",
			evidence: message,
		},
	};
}

/**
 * The stream of one sendQuery: the node's chunks, a failure as a failure
 * result, then settled. Cancellation fails the stream, as Archon's providers
 * do: a cancelled turn never settles. A foreign failure fails with the
 * original error.
 */
const queryStream = (
	root: string,
	prompt: string,
	cwd: string,
	options: AgentKernelSendQueryOptions,
): Stream.Stream<AgentKernelChunk, ProviderError | NodeAborted | ModelNodeError> =>
	nodeStream(root, prompt, cwd, options).pipe(
		Stream.catch((error) =>
			options.abortSignal?.aborted
				? error instanceof ForeignFailure
					? Stream.die(error.cause)
					: Stream.fail(error)
				: Stream.make(failureResult(error)),
		),
		Stream.concat(Stream.make<[AgentKernelChunk]>({ type: "settled" })),
	);

/**
 * The Archon provider over the kernel of `root`. Archon's factory passes its
 * home folder, so every node of every run writes to `<root>/.agent-kernel/trace.db`.
 */
export function createAgentKernelProvider({ root }: { root: string }): AgentKernelProvider {
	return {
		async checkCredential() {
			// Each bundle's model credentials live in its Pi agent dir, not in Archon.
			return { state: "not_checked", source: "native" };
		},
		// The edge of the provider: the stream runs here, and its failure is the throw Archon expects.
		async *sendQuery(prompt, cwd, _resumeSessionId, options = {}) {
			yield* Stream.toAsyncIterable(queryStream(root, prompt, cwd, options));
		},
		getType: () => "agent-kernel",
		getCapabilities: () => AGENT_KERNEL_CAPABILITIES,
	};
}

createAgentKernelProvider satisfies typeof contract.createAgentKernelProvider;
