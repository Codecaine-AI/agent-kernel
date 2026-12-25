import { randomUUID } from "node:crypto";

import type { RunTrigger } from "@codecaine-ai/agent-kernel-db";
import { createRunSteeredEvent, type TraceTags } from "@codecaine-ai/agent-kernel-protocol";

import { runContextStore, type RunContext } from "../run-context";
import type {
	AgentRecord,
	KernelExtensionAPI,
	KernelExtensionContext,
	OnAgentComplete,
	OnAgentStart,
	SpawnOptions,
	SubagentType,
	TraceWriterSink,
} from "./types";
import { invariant } from "../lib/invariant";
import { normalizeBackgroundAgentLimit } from "./background-agent-limit";

// Port note: these stay async functions over the Promise APIs they await (the db, Pi, the file system, the ported facades). They have no failure of their own; a rejection reaches the caller unchanged.

const DEFAULT_SUBAGENT_LINK_CUSTOM_TYPE = "agent-kernel:subagent-link";

export interface AgentSpawnResult {
	responseText: string;
	session: {
		messages: any[];
		sessionId: string;
		steer(message: string): Promise<unknown>;
		dispose?: () => void;
	};
	aborted: boolean;
}

export interface AgentSpawnOptions {
	workingDir?: string | undefined;
	/** Primary grouping identity forwarded to the spawn pipeline. */
	containerId?: string | undefined;
	/** What opened the run — the manager forwards "parent-tool" for subagents. */
	trigger?: RunTrigger;
	/** Session working directory for Pi session storage. */
	sessionDir?: string | undefined;
	piSessionsDir?: string | undefined;
	variables?: Record<string, unknown> | undefined;
	parentRunId?: string | undefined;
	parentPiSessionUuid?: string | undefined;
	phase?: string | undefined;
	displayLabel?: string | undefined;
	parentToolUseId?: string | undefined;
	signal?: AbortSignal;
	onToolActivity?: (activity: { type: "start" | "end"; toolName: string }) => void;
	onTextDelta?: ((delta: string) => void) | undefined;
	onSessionCreated?: (session: AgentSpawnResult["session"]) => void;
	onTurnEnd?: ((turnCount: number) => void) | undefined;
	/** Fired by the spawn pipeline as soon as the run's identity exists. */
	onRunStarted?: (info: { runId: string; containerId: string }) => void;
	/** The parent run's trace tags. `{}` means no tags: the pipeline must not read the ambient run's. */
	traceTags?: TraceTags;
}

export type SpawnAgentAdapter = (
	agentName: string,
	prompt: string,
	ctx: KernelExtensionContext | null | undefined,
	options: AgentSpawnOptions,
) => Promise<AgentSpawnResult>;

export interface AgentManagerDeps {
	spawnAgent: SpawnAgentAdapter;
	subagentLinkCustomType?: string;
	/** When present, steering control actions emit run_steered trace events. */
	traceWriter?: TraceWriterSink;
}

interface SpawnArgs {
	pi: KernelExtensionAPI;
	ctx: KernelExtensionContext;
	agentName: string;
	prompt: string;
	options: SpawnOptions;
	/**
	 * The run context at spawn() time. A queued child starts later, inside the
	 * async context of whichever run's completion drains the queue, so the
	 * parent's context must be captured here and not read in startAgent.
	 */
	parentRunCtx: RunContext | undefined;
}

/** How a started agent ended. */
type RunOutcome =
	| { status: "completed" | "aborted"; responseText: string; session: AgentSpawnResult["session"] }
	| { status: "error"; error: string };

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export class AgentManager {
	private agents = new Map<string, AgentRecord>();
	private cleanupInterval: ReturnType<typeof setInterval>;
	private onComplete?: OnAgentComplete | undefined;
	private onStart?: OnAgentStart | undefined;
	private maxConcurrent: number;
	private spawnAgent: SpawnAgentAdapter;
	private subagentLinkCustomType: string;
	private traceWriter?: TraceWriterSink | undefined;
	/** run_steered emissions waiting for the run's trace identity. */
	private deferredSteerEvents = new Map<
		string,
		{ message: string; delivery: "delivered" | "queued" }[]
	>();
	/**
	 * Per-record completion deferreds (D77 background handles). Created at
	 * spawn() so `waitForAgent` works for queued records too — a queued
	 * record has no `promise` until startAgent runs, and a queued record
	 * aborted before starting never gets one at all.
	 */
	private completionWaiters = new Map<
		string,
		{ promise: Promise<AgentRecord>; resolve: (record: AgentRecord) => void }
	>();
	private queue: { id: string; args: SpawnArgs }[] = [];
	private runningBackground = 0;

	constructor(
		onComplete?: OnAgentComplete,
		maxConcurrent?: number,
		onStart?: OnAgentStart,
		deps?: AgentManagerDeps,
	) {
		invariant(deps?.spawnAgent, "AgentManager requires a spawnAgent adapter");
		this.onComplete = onComplete;
		this.onStart = onStart;
		this.maxConcurrent = normalizeBackgroundAgentLimit(maxConcurrent);
		this.spawnAgent = deps.spawnAgent;
		this.subagentLinkCustomType =
			deps.subagentLinkCustomType ?? DEFAULT_SUBAGENT_LINK_CUSTOM_TYPE;
		this.traceWriter = deps.traceWriter;
		this.cleanupInterval = setInterval(() => this.cleanup(), 60_000);
	}

	setMaxConcurrent(n: number): void {
		this.maxConcurrent = normalizeBackgroundAgentLimit(n);
		this.drainQueue();
	}

	getMaxConcurrent(): number {
		return this.maxConcurrent;
	}

	spawn(
		pi: KernelExtensionAPI,
		ctx: KernelExtensionContext,
		agentName: string,
		prompt: string,
		options: SpawnOptions,
	): string {
		const id = randomUUID().slice(0, 17);
		const abortController = new AbortController();
		const type: SubagentType = agentName;
		const parentRunCtx = runContextStore.getStore();
		const containerId = options.containerId ?? parentRunCtx?.containerId;

		const record: AgentRecord = {
			id,
			type,
			description: options.description,
			status: options.isBackground ? "queued" : "running",
			isBackground: options.isBackground,
			toolUses: 0,
			startedAt: Date.now(),
			abortController,
			...(containerId !== undefined && { containerId }),
		};
		this.agents.set(id, record);
		let resolveCompletion!: (r: AgentRecord) => void;
		const completion = new Promise<AgentRecord>((resolve) => {
			resolveCompletion = resolve;
		});
		this.completionWaiters.set(id, {
			promise: completion,
			resolve: resolveCompletion,
		});

		const args: SpawnArgs = {
			pi,
			ctx,
			agentName,
			prompt,
			options,
			parentRunCtx,
		};

		if (options.isBackground && this.runningBackground >= this.maxConcurrent) {
			this.queue.push({ id, args });
			return id;
		}

		try {
			this.startAgent(record, args);
		} catch (err) {
			this.drainQueue();
			throw err;
		}
		return id;
	}

	async spawnAndWait(
		pi: KernelExtensionAPI,
		ctx: KernelExtensionContext,
		agentName: string,
		prompt: string,
		options: Omit<SpawnOptions, "isBackground">,
	): Promise<AgentRecord> {
		const id = this.spawn(pi, ctx, agentName, prompt, {
			...options,
			isBackground: false,
		});
		const record = this.agents.get(id)!;
		await record.promise;
		return record;
	}

	/** Starts an agent. When the start itself throws, ends the agent as an error and rethrows. */
	private startAgent(record: AgentRecord, args: SpawnArgs): void {
		record.status = "running";
		record.startedAt = Date.now();
		if (record.isBackground) this.runningBackground++;

		// Track the abort listener so the completion path can remove it: a
		// long-lived coordinator signal would otherwise accrue one listener
		// (and one retained record closure) per dispatched child.
		let detachAbortListener: (() => void) | undefined;
		const end = (outcome: RunOutcome) => {
			detachAbortListener?.();
			this.endAgent(record, outcome);
		};
		try {
			this.onStart?.(record);
			const { signal } = args.options;
			if (signal?.aborted) {
				record.abortController?.abort();
			} else if (signal) {
				const onAbort = () => record.abortController?.abort();
				signal.addEventListener("abort", onAbort, { once: true });
				detachAbortListener = () =>
					signal.removeEventListener("abort", onAbort);
			}
			this.launchRun(record, args, end);
		} catch (err) {
			end({ status: "error", error: errorMessage(err) });
			throw err;
		}
	}

	/** Calls the spawn adapter and gives the run's outcome to `end`. */
	private launchRun(
		record: AgentRecord,
		{ ctx, agentName, prompt, options, parentRunCtx }: SpawnArgs,
		end: (outcome: RunOutcome) => void,
	): void {
		const parentPiSessionUuid =
			options.parentPiSessionUuid ?? ctx.sessionManager.getSessionId();
		const adapterOptions: AgentSpawnOptions = {
			workingDir: options.workingDir,
			containerId: options.containerId ?? parentRunCtx?.containerId,
			trigger: options.trigger ?? "parent-tool",
			sessionDir: options.sessionDir ?? parentRunCtx?.sessionDir,
			piSessionsDir: options.piSessionsDir ?? parentRunCtx?.piSessionsDir,
			variables: options.variables,
			parentRunId: options.parentRunId ?? parentRunCtx?.runId,
			parentPiSessionUuid,
			phase: options.phase ?? parentRunCtx?.phase,
			traceTags: parentRunCtx?.traceTags ?? {},
			displayLabel: options.displayLabel,
			parentToolUseId: options.toolCallId,
			signal: record.abortController!.signal,
			onToolActivity: (activity) => {
				if (activity.type === "end") record.toolUses++;
				options.onToolActivity?.(activity.toolName);
			},
			onTextDelta: options.onTextDelta,
			onRunStarted: (info) => {
				record.traceIds = { ...info };
				this.flushDeferredSteerEvents(record);
			},
			onSessionCreated: (session) => {
				record.session = session;
				if (record.traceIds && session.sessionId) {
					record.traceIds.piSessionUuid = session.sessionId;
				}
				if (record.pendingSteers?.length) {
					for (const msg of record.pendingSteers) {
						session.steer(msg).catch(() => {});
					}
					record.pendingSteers = undefined;
				}
				if (options.toolCallId && options.parentPi) {
					const parentPiSessionId = parentPiSessionUuid;
					const childPiSessionId = session.sessionId;
					if (parentPiSessionId && childPiSessionId) {
						options.parentPi.appendEntry(this.subagentLinkCustomType, {
							parentPiSessionId,
							childPiSessionId,
							toolCallId: options.toolCallId,
							agentType: record.type,
							description: record.description,
						});
					}
				}
				options.onSessionCreated?.(session);
			},
			onTurnEnd: options.onTurnEnd,
		};

		record.promise = this.spawnAgent(agentName, prompt, ctx, adapterOptions)
			.then(
				({ responseText, session, aborted }): RunOutcome => ({
					status: aborted ? "aborted" : "completed",
					responseText,
					session,
				}),
			)
			.catch((err): RunOutcome => ({ status: "error", error: errorMessage(err) }))
			.then((outcome) => {
				end(outcome);
				this.drainQueue();
				return outcome.status === "error" ? "" : outcome.responseText;
			});
	}

	/**
	 * The one end of a started agent: settles its waiters, gives its slot back
	 * and calls onComplete, each exactly once. It never throws. The caller
	 * drains the queue.
	 */
	private endAgent(record: AgentRecord, outcome: RunOutcome): void {
		// A stopped agent stays stopped, whatever its run returned.
		if (record.status !== "stopped") record.status = outcome.status;
		if (outcome.status === "error") {
			record.error = outcome.error;
		} else {
			record.result = outcome.responseText;
			record.session = outcome.session;
		}
		record.completedAt ??= Date.now();
		this.settleCompletion(record);
		if (!record.isBackground) return;
		this.runningBackground--;
		try {
			this.onComplete?.(record);
		} catch (err) {
			// The callback's own failure says nothing about the agent's run.
			console.error(`AgentManager onComplete failed for "${record.type}":`, err);
		}
	}

	/** Resolve the record's completion deferred (idempotent). */
	private settleCompletion(record: AgentRecord): void {
		const waiter = this.completionWaiters.get(record.id);
		if (!waiter) return;
		this.completionWaiters.delete(record.id);
		waiter.resolve(record);
	}

	/**
	 * Resolves with the final record once the agent completes — including
	 * queued background agents (which have no `promise` until they start)
	 * and queued agents aborted before starting. Backs the `done` promise of
	 * spawner-tool background dispatch handles (D77).
	 */
	waitForAgent(id: string): Promise<AgentRecord> {
		const record = this.agents.get(id);
		if (!record) {
			return Promise.reject(new Error(`Unknown agent id: ${id}`));
		}
		const waiter = this.completionWaiters.get(id);
		// No waiter left means the record already settled.
		return waiter ? waiter.promise : Promise.resolve(record);
	}

	private drainQueue(): void {
		while (this.queue.length > 0 && this.runningBackground < this.maxConcurrent) {
			const next = this.queue.shift()!;
			const record = this.agents.get(next.id);
			if (!record || record.status !== "queued") continue;
			try {
				this.startAgent(record, next.args);
			} catch {
				// startAgent recorded the failure on this record. The spawn() caller
				// is gone, and the agent that freed the slot did not fail.
			}
		}
	}

	getRecord(id: string): AgentRecord | undefined {
		return this.agents.get(id);
	}

	/**
	 * Steer a spawned agent. Delivered immediately when its session exists;
	 * otherwise stored and flushed on session creation. Every accepted
	 * steering message emits exactly one run_steered trace event (steering is
	 * a control action — without the event it would be invisible in traces).
	 */
	steer(id: string, message: string): boolean {
		const record = this.agents.get(id);
		if (!record) return false;
		if (record.status !== "running" && record.status !== "queued") return false;
		if (record.session) {
			record.session.steer(message).catch(() => {});
			this.emitRunSteered(record, message, "delivered");
		} else {
			record.pendingSteers = [...(record.pendingSteers ?? []), message];
			this.emitRunSteered(record, message, "queued");
		}
		return true;
	}

	private emitRunSteered(
		record: AgentRecord,
		message: string,
		delivery: "delivered" | "queued",
	): void {
		if (!this.traceWriter) return;
		const trace = record.traceIds;
		if (!trace) {
			// The run's identity isn't known yet — defer until onRunStarted.
			const list = this.deferredSteerEvents.get(record.id) ?? [];
			list.push({ message, delivery });
			this.deferredSteerEvents.set(record.id, list);
			return;
		}
		this.traceWriter.submit(
			createRunSteeredEvent(
				{
					containerId: trace.containerId,
					runId: trace.runId,
					...(trace.piSessionUuid ? { piSessionUuid: trace.piSessionUuid } : {}),
				},
				record.type,
				message,
				{ delivery },
			),
		);
	}

	private flushDeferredSteerEvents(record: AgentRecord): void {
		const list = this.deferredSteerEvents.get(record.id);
		if (!list?.length) {
			this.deferredSteerEvents.delete(record.id);
			return;
		}
		this.deferredSteerEvents.delete(record.id);
		for (const item of list) {
			this.emitRunSteered(record, item.message, item.delivery);
		}
	}

	listAgents(): AgentRecord[] {
		return [...this.agents.values()].sort(
			(a, b) => b.startedAt - a.startedAt,
		);
	}

	abort(id: string): boolean {
		const record = this.agents.get(id);
		if (!record) return false;

		if (record.status === "queued") {
			this.queue = this.queue.filter((q) => q.id !== id);
			record.status = "stopped";
			record.completedAt = Date.now();
			// A queued record never starts, so its completion settles here.
			this.settleCompletion(record);
			return true;
		}

		if (record.status !== "running") return false;
		record.abortController?.abort();
		record.status = "stopped";
		record.completedAt = Date.now();
		return true;
	}

	hasRunning(): boolean {
		return [...this.agents.values()].some(
			(r) => r.status === "running" || r.status === "queued",
		);
	}

	abortAll(): number {
		let count = 0;
		for (const queued of this.queue) {
			const record = this.agents.get(queued.id);
			if (record) {
				record.status = "stopped";
				record.completedAt = Date.now();
				this.settleCompletion(record);
				count++;
			}
		}
		this.queue = [];
		for (const record of this.agents.values()) {
			if (record.status === "running") {
				record.abortController?.abort();
				record.status = "stopped";
				record.completedAt = Date.now();
				count++;
			}
		}
		return count;
	}

	async waitForAll(): Promise<void> {
		while (true) {
			this.drainQueue();
			const pending = [...this.agents.values()]
				.filter((r) => r.status === "running" || r.status === "queued")
				// Not record.promise: a queued agent has none until it starts.
				.flatMap((r) => this.completionWaiters.get(r.id)?.promise ?? []);
			if (pending.length === 0) break;
			await Promise.all(pending);
		}
	}

	/**
	 * Resolves once every agent started in `containerId` has ended, agents
	 * they start while it waits included. A stopped agent counts as ended
	 * only when its run has ended, not when abort() marks it.
	 */
	async waitForContainer(containerId: string): Promise<void> {
		while (true) {
			this.drainQueue();
			const pending = [...this.agents.values()]
				.filter((record) => record.containerId === containerId)
				.flatMap((record) => this.completionWaiters.get(record.id)?.promise ?? []);
			if (pending.length === 0) return;
			await Promise.all(pending);
		}
	}

	/** Stops every queued or running agent started in `containerId`. Returns how many it stopped. */
	abortContainer(containerId: string): number {
		let count = 0;
		for (const record of [...this.agents.values()]) {
			if (record.containerId === containerId && this.abort(record.id)) count++;
		}
		return count;
	}

	clearCompleted(): void {
		for (const [id, record] of this.agents) {
			if (this.completionWaiters.has(id)) continue;
			record.session?.dispose?.();
			this.agents.delete(id);
			this.deferredSteerEvents.delete(id);
		}
	}

	private cleanup(): void {
		const cutoff = Date.now() - 10 * 60_000;
		for (const [id, record] of this.agents) {
			if (this.completionWaiters.has(id)) continue;
			if ((record.completedAt ?? 0) >= cutoff) continue;
			record.session?.dispose?.();
			this.agents.delete(id);
			this.deferredSteerEvents.delete(id);
		}
	}

	dispose(): void {
		clearInterval(this.cleanupInterval);
		this.queue = [];
		for (const record of this.agents.values()) {
			record.session?.dispose?.();
			// Settle any outstanding completion waiters so `done` promises
			// held by background dispatch handles never hang.
			this.settleCompletion(record);
		}
		this.agents.clear();
		this.deferredSteerEvents.clear();
		this.completionWaiters.clear();
	}
}
