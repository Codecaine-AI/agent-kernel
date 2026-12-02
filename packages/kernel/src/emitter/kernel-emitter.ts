/**
 * In-process kernel emitter — maps live Pi session events to protocol trace
 * events with identity from the run context. This is the primary emission
 * path; transcript recovery (backfill) re-derives the same rows from JSONL.
 *
 * Id compatibility with backfill: the transcript-recovery EventMapper derives event ids
 * from (piSessionUuid, JSONL entry id, ordinal, type) via the shared
 * `piEntryEventId` helper in @codecaine-ai/agent-kernel-protocol. This emitter derives the
 * IDENTICAL ids by recovering each JSONL entry id at emit time, so a later
 * backfill of the same session inserts zero duplicate rows:
 *
 * - session header entry: its id IS the Pi session uuid — known up front.
 * - lifecycle custom entries (kernel:pi-lifecycle): the pipeline's lifecycle
 *   logger subscribes BEFORE this emitter and appends the custom entry
 *   synchronously, so when we observe agent/turn events the session leaf
 *   entry is that lifecycle entry.
 * - message entries: AgentSession persists messages AFTER notifying
 *   subscribers (listener runs, then `sessionManager.appendMessage`), so the
 *   entry id does not exist yet inside the listener. We defer one microtask —
 *   the persistence call is in the same synchronous continuation, so by the
 *   time the microtask runs the leaf entry is the just-persisted message
 *   (verified by object identity on `.message`).
 *
 * If the leaf entry cannot be verified (e.g. Pi changes persistence order),
 * we fall back to a deterministic id from (piSessionUuid, turn ordinal, type,
 * index-within-turn) — never randomUUID — and log a warning: ids stay stable,
 * but a backfill of that entry would not dedupe against the live row.
 *
 * Nested tool calls (a codemode script's `ctx.executeTool()`) have no JSONL
 * entry of their own. Pi emits `tool_execution_*` events with
 * `parentToolCallId` for them and records them on the calling tool's result
 * (`nestedCalls`). Their ids come from `nestedToolEventId(piSessionUuid,
 * nestedCallId, type)`, which backfill derives too:
 *
 * - live start/end events become `timing: "live"` tool spans; ends go through
 *   the sink's `submitPromotable` when it has one, so a live end replaces an
 *   approximate row written earlier;
 * - at the parent's tool result, calls never seen starting live get the same
 *   approximate rows backfill builds; calls seen starting but not ending wait
 *   for their live end;
 * - at agent_end, calls still open get an approximate `unfinished` end.
 */

import {
	createAgentSessionStartEvent,
	createAssistantMessageEvent,
	createPiAgentEndEvent,
	createPiAgentStartEvent,
	createPiTurnEndEvent,
	createPiTurnStartEvent,
	createToolCallEndEvent,
	createToolCallStartEvent,
	createUserMessageEvent,
	EventType,
	immediateParentId,
	liveFallbackEventId,
	nestedToolEventId,
	piEntryEventId,
	turnUsageFromPiMessage,
	type RunTraceEventIds,
	type TraceEvent,
	type TurnUsage,
} from "@codecaine-ai/agent-kernel-protocol";

import type { TraceWriterSink } from "../subagents/types";
import type { KernelAgentSessionEventLike } from "../spawn-pipeline/types";
import { nestedCallRecordEvents, nestedCallRecordsOf } from "../transcript-recovery/nested-calls";
import { Schema } from "effect"

// Port note: flush and settle chain fire-and-forget writes on a Promise tail that logs its own failures. The Promise is the API; nothing here fails on its own.

export const DEFAULT_EMITTER_LIFECYCLE_CUSTOM_TYPE = "kernel:pi-lifecycle";

const TOOL_OUTPUT_LIMIT = 10_000;

/** The slice of Pi's SessionManager the emitter reads (entry-id recovery). */
export const EmitterSessionEntryLike = Schema.Struct({
  type: Schema.mutableKey(Schema.String),
  id: Schema.mutableKey(Schema.String),
  /** ISO entry time; stamps approximate nested spans like backfill does. */
  timestamp: Schema.mutableKey(Schema.optional(Schema.String)),
  customType: Schema.mutableKey(Schema.optional(Schema.String)),
  data: Schema.mutableKey(Schema.optional(Schema.Unknown)),
  message: Schema.mutableKey(Schema.optional(Schema.Unknown))
})
export type EmitterSessionEntryLike = typeof EmitterSessionEntryLike.Type

export interface EmitterSessionManagerLike {
	getLeafEntry(): EmitterSessionEntryLike | undefined | null;
}

export interface KernelEmitterLoggerLike {
	warn(message: string, data?: Record<string, unknown>): void;
}

export interface KernelEmitterOptions {
	traceWriter: TraceWriterSink;
	/** Envelope identity for this run (containerId, runId, piSessionUuid, userId?). */
	ids: RunTraceEventIds & { piSessionUuid: string };
	agentName: string;
	/** Resolved model label — used until per-message model info is observed. */
	model?: string | undefined;
	/** Run phase stamped onto user_message eventData. */
	phase?: string | undefined;
	/**
	 * The agent's harvested spawner map (tool name → `spawns` allowlist, D77).
	 * Tool calls whose name is in this map are marked with
	 * `toolKind: "spawner"` + `spawns` so viewers can render agent dispatch
	 * differently from ordinary tools.
	 */
	spawnerTools?: Record<string, string[]> | undefined;
	/** Custom type the pipeline's lifecycle logger writes (JSONL parity check). */
	lifecycleCustomType?: string | undefined;
	/** Session manager of the live Pi session, for JSONL entry-id recovery. */
	sessionManager?: EmitterSessionManagerLike;
	/** Called once per pi_turn_end that carried usage (run rollup increments). */
	onTurnUsage?: ((usage: TurnUsage) => void) | undefined;
	/** Called when the first user_message of the run is emitted. */
	onInboundEvent?: ((eventId: string) => void) | undefined;
	/**
	 * Model price table keyed by resolved model string. When the provider does
	 * not report a cost, per-turn costEstimate is derived from these prices.
	 */
	prices?: ModelPriceTable | undefined;
	logger?: KernelEmitterLoggerLike | undefined;
}

/**
 * True for the `tool_execution_*` events of a nested call, which Pi marks with
 * the calling tool call's id. Top-level tool executions carry none.
 */
export function isNestedToolExecutionEvent(event: KernelAgentSessionEventLike): boolean {
	const parentToolCallId = (event as { parentToolCallId?: unknown }).parentToolCallId;
	return typeof parentToolCallId === "string" && parentToolCallId !== "";
}

export const ModelPriceTable = Schema.Record(Schema.String, Schema.mutableKey(Schema.Struct({ inputPerMTok: Schema.mutableKey(Schema.optional(Schema.Number)), outputPerMTok: Schema.mutableKey(Schema.optional(Schema.Number)) })))
export type ModelPriceTable = typeof ModelPriceTable.Type

/**
 * Fill usage.costEstimate from a price table when the provider did not
 * report a cost. Returns the input unchanged when a cost is already present
 * or no price entry matches the turn's model.
 */
export function applyPriceEstimate(
	usage: TurnUsage,
	prices: ModelPriceTable | undefined,
): TurnUsage {
	if (usage.costEstimate !== undefined) return usage;
	const price = prices?.[usage.model];
	if (!price) return usage;
	const cost =
		(usage.inputTokens * (price.inputPerMTok ?? 0) +
			usage.outputTokens * (price.outputPerMTok ?? 0)) /
		1_000_000;
	return { ...usage, costEstimate: cost };
}

export interface KernelEmitter {
	/** Emit agent_session_start (id derived from the session header entry). */
	emitSessionStart(): void;
	/** Feed one live Pi session event (from the pipeline's session subscription). */
	handleEvent(event: KernelAgentSessionEventLike): void;
	/** Await deferred message mapping — call before closing the run. */
	settle(): Promise<void>;
	/** Event id of the first user_message observed in this run. */
	inboundEventId(): string | undefined;
	/** Event id of the last assistant_message observed in this run. */
	outboundEventId(): string | undefined;
	/** Usage totals across this run's turns; undefined when nothing observed. */
	runUsage(): TurnUsage | undefined;
}

const PiContentBlockLike = Schema.Struct({
  type: Schema.mutableKey(Schema.optional(Schema.String)),
  text: Schema.mutableKey(Schema.optional(Schema.String)),
  id: Schema.mutableKey(Schema.optional(Schema.String)),
  name: Schema.mutableKey(Schema.optional(Schema.String)),
  arguments: Schema.mutableKey(Schema.optional(Schema.String))
})
type PiContentBlockLike = typeof PiContentBlockLike.Type

const PiMessageLike = Schema.Struct({
  role: Schema.mutableKey(Schema.optional(Schema.String)),
  content: Schema.mutableKey(Schema.optional(Schema.Unknown)),
  usage: Schema.mutableKey(Schema.optional(Schema.Struct({ input: Schema.mutableKey(Schema.optional(Schema.Number)), output: Schema.mutableKey(Schema.optional(Schema.Number)), cacheRead: Schema.mutableKey(Schema.optional(Schema.Number)), cacheWrite: Schema.mutableKey(Schema.optional(Schema.Number)), cost: Schema.mutableKey(Schema.optional(Schema.Struct({ total: Schema.mutableKey(Schema.optional(Schema.Number)) }))) }))),
  model: Schema.mutableKey(Schema.optional(Schema.String)),
  stopReason: Schema.mutableKey(Schema.optional(Schema.String)),
  toolCallId: Schema.mutableKey(Schema.optional(Schema.String)),
  toolName: Schema.mutableKey(Schema.optional(Schema.String)),
  isError: Schema.mutableKey(Schema.optional(Schema.Boolean)),
  /** toolResult only: Pi's record of the calls the tool made (`NestedToolCalls`). */
  nestedCalls: Schema.mutableKey(Schema.optional(Schema.Unknown))
})
type PiMessageLike = typeof PiMessageLike.Type

/** A nested call this emitter saw live. */
const LiveNestedCall = Schema.Struct({
  toolName: Schema.mutableKey(Schema.String),
  parentToolUseId: Schema.mutableKey(Schema.String),
  /** Set once the live start was seen. */
  startedAtMs: Schema.mutableKey(Schema.optional(Schema.Number)),
  /** Set once a live end was seen, or an approximate end closed it. */
  ended: Schema.mutableKey(Schema.Boolean)
})
type LiveNestedCall = typeof LiveNestedCall.Type

export function createKernelEmitter(opts: KernelEmitterOptions): KernelEmitter {
	const {
		traceWriter,
		ids,
		agentName,
		sessionManager,
		onTurnUsage,
		onInboundEvent,
		logger,
	} = opts;
	const piSessionUuid = ids.piSessionUuid;
	const lifecycleCustomType =
		opts.lifecycleCustomType ?? DEFAULT_EMITTER_LIFECYCLE_CUSTOM_TYPE;
	const model = opts.model ?? "unknown";

	let turnIndex = 0;
	let fallbackIndexWithinTurn = 0;
	let warnedFallback = false;
	let currentTurnUsage: TurnUsage | null = null;
	let inboundId: string | undefined;
	let outboundId: string | undefined;
	const pendingWork: Promise<void>[] = [];
	const totals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
	let totalCost: number | undefined;
	let totalsModel: string | undefined;
	let sawUsage = false;
	const liveNested = new Map<string, LiveNestedCall>();

	function fallbackId(type: string): string {
		if (!warnedFallback) {
			warnedFallback = true;
			logger?.warn(
				"kernel emitter could not recover a JSONL entry id; using deterministic live fallback ids (backfill of this session may not fully dedupe)",
				{ piSessionUuid, type },
			);
		}
		return liveFallbackEventId(piSessionUuid, turnIndex, type, fallbackIndexWithinTurn++);
	}

	/**
	 * Re-stamp a factory-built event exactly like the backfill mapper does:
	 * deterministic id, agent source, current pi session uuid.
	 */
	function submitAsEntryEvent(evt: TraceEvent, entryId: string | undefined, ordinal: number): string {
		const eventId =
			entryId !== undefined
				? piEntryEventId(piSessionUuid, entryId, ordinal, String(evt.type))
				: fallbackId(String(evt.type));
		traceWriter.submit({
			...evt,
			eventId,
			source: "agent",
			piSessionUuid,
		});
		return eventId;
	}

	/** Leaf entry id when the leaf is the lifecycle custom entry for `phase`. */
	function lifecycleEntry(phase: string): { entryId?: string; data?: Record<string, unknown> } {
		const leaf = sessionManager?.getLeafEntry();
		if (
			leaf &&
			leaf.type === "custom" &&
			leaf.customType === lifecycleCustomType &&
			typeof leaf.data === "object" &&
			leaf.data !== null &&
			(leaf.data as Record<string, unknown>).phase === phase
		) {
			return { entryId: leaf.id, data: leaf.data as Record<string, unknown> };
		}
		return {};
	}

	/** The leaf entry when it is the just-persisted message entry. */
	function messageEntry(message: PiMessageLike): EmitterSessionEntryLike | undefined {
		const leaf = sessionManager?.getLeafEntry();
		if (leaf && leaf.type === "message" && leaf.message === message) return leaf;
		return undefined;
	}

	/**
	 * Submit a nested tool event with the id it was built with: that id comes
	 * from nestedToolEventId, which backfill derives too, so it is never
	 * re-stamped from an entry. Ends use the sink's promotable write when it
	 * has one, so a live end replaces an approximate row; a submit-only sink
	 * keeps working but cannot promote.
	 */
	function submitNestedEvent(evt: TraceEvent): void {
		const stamped: TraceEvent = { ...evt, source: "agent", piSessionUuid };
		if (stamped.type === EventType.TOOL_CALL_END && traceWriter.submitPromotable) {
			traceWriter.submitPromotable(stamped);
		} else {
			traceWriter.submit(stamped);
		}
	}

	/**
	 * Track a nested call on first sight. Its parent is the id minus the final
	 * `/<n>` — the rule backfill applies to `nestedCalls` — so both paths build
	 * one hierarchy; Pi's parentToolCallId should agree, and a mismatch is
	 * logged by id with the derived value kept.
	 */
	function trackNestedCall(
		toolCallId: string,
		toolName: string,
		parentToolCallId: string,
	): LiveNestedCall {
		const derived = immediateParentId(toolCallId);
		if (derived !== parentToolCallId) {
			logger?.warn("nested tool call parent differs from its id; keeping the id-derived parent", {
				piSessionUuid,
				toolCallId,
				parentToolCallId,
			});
		}
		const call: LiveNestedCall = {
			toolName,
			parentToolUseId: derived ?? parentToolCallId,
			ended: false,
		};
		liveNested.set(toolCallId, call);
		return call;
	}

	/** Live tool_execution_start / _end of a nested call → `timing: "live"` tool span. */
	function handleNestedToolExecution(event: Record<string, unknown>): void {
		const toolCallId = event.toolCallId;
		if (typeof toolCallId !== "string" || toolCallId === "") return;
		const toolName = typeof event.toolName === "string" ? event.toolName : "unknown";
		const call =
			liveNested.get(toolCallId) ??
			trackNestedCall(toolCallId, toolName, event.parentToolCallId as string);
		const nowMs = Date.now();

		if (event.type === "tool_execution_start") {
			call.startedAtMs = nowMs;
			submitNestedEvent(
				createToolCallStartEvent(ids, call.toolName, toolCallId, {
					toolInput: { raw: event.args },
					spanId: toolCallId,
					parentToolUseId: call.parentToolUseId,
					nested: true,
					timing: "live",
					eventId: nestedToolEventId(piSessionUuid, toolCallId, EventType.TOOL_CALL_START),
					timestamp: new Date(nowMs).toISOString(),
				}),
			);
			return;
		}

		// An end after an approximate close still goes out: it promotes that row.
		call.ended = true;
		const isError = event.isError === true;
		const output = normalizedContent((event.result ?? {}) as PiMessageLike)
			.map((b) => (b.type === "text" ? (b.text ?? "") : ""))
			.join("")
			.slice(0, TOOL_OUTPUT_LIMIT);
		submitNestedEvent(
			createToolCallEndEvent(ids, call.toolName, toolCallId, {
				toolOutput: output || undefined,
				durationMs:
					call.startedAtMs !== undefined ? Math.max(0, nowMs - call.startedAtMs) : undefined,
				isError,
				spanId: toolCallId,
				parentToolUseId: call.parentToolUseId,
				nested: true,
				nestedStatus: isError ? "error" : "ok",
				timing: "live",
				eventId: nestedToolEventId(piSessionUuid, toolCallId, EventType.TOOL_CALL_END),
				timestamp: new Date(nowMs).toISOString(),
			}),
		);
	}

	/**
	 * Approximate spans, as backfill builds them, for the calls a tool result
	 * records (`nestedCalls`) but this emitter never saw start live. A call
	 * seen starting gets nothing here: its live end follows, or the agent_end
	 * close writes an approximate `unfinished` end.
	 */
	function emitRecordedNestedCalls(message: PiMessageLike, entryTimestamp: string | undefined): void {
		const records = nestedCallRecordsOf(message.nestedCalls);
		if (records.length === 0) return;
		const timestamp = entryTimestamp ?? new Date().toISOString();
		for (const record of records) {
			const live = liveNested.get(record.id);
			if (live?.startedAtMs !== undefined) continue;
			const { start, end } = nestedCallRecordEvents(ids, piSessionUuid, record, timestamp);
			submitNestedEvent(start);
			if (!live?.ended) submitNestedEvent(end);
		}
	}

	/** Approximate `unfinished` ends for nested calls still open when the agent loop ends. */
	function closeOpenNestedCalls(): void {
		const timestamp = new Date().toISOString();
		for (const [toolCallId, call] of liveNested) {
			if (call.startedAtMs === undefined || call.ended) continue;
			call.ended = true;
			// Same parent as the live start, including Pi's fallback when the id has none.
			const { end } = nestedCallRecordEvents(
				ids,
				piSessionUuid,
				{ id: toolCallId, name: call.toolName, status: "unfinished" },
				timestamp,
				call.parentToolUseId,
			);
			submitNestedEvent(end);
		}
	}

	/** toolKind/spawns marking for declared spawner tools (D77). */
	function spawnerMarking(
		toolName: string,
	): { toolKind: "spawner"; spawns: string[] } | undefined {
		const spawns = opts.spawnerTools?.[toolName];
		return spawns ? { toolKind: "spawner", spawns } : undefined;
	}

	function normalizedContent(message: PiMessageLike): PiContentBlockLike[] {
		const content = message.content;
		// Pi persists user prompts as either a string or content blocks —
		// normalize the same way the backfill mapper does.
		if (typeof content === "string") return [{ type: "text", text: content }];
		if (Array.isArray(content)) return content as PiContentBlockLike[];
		return [];
	}

	/**
	 * Map one persisted message to trace events. Block iteration and ordinal
	 * assignment mirror the transcript-recovery EventMapper.mapMessage exactly — that is
	 * what keeps live ids identical to backfill ids.
	 */
	function emitMessageEvents(message: PiMessageLike, entry: EmitterSessionEntryLike | undefined): void {
		const entryId = entry?.id;
		const role = message.role;
		let ordinal = 0;
		const content = normalizedContent(message);

		if (role === "toolResult") {
			const toolName = message.toolName ?? "unknown";
			const toolCallId = message.toolCallId ?? "unknown";
			const output = content
				.map((b) => (b.type === "text" ? (b.text ?? "") : ""))
				.join("")
				.slice(0, TOOL_OUTPUT_LIMIT);
			submitAsEntryEvent(
				createToolCallEndEvent(ids, toolName, toolCallId, {
					toolOutput: output || undefined,
					isError: message.isError,
					spanId: toolCallId,
					...spawnerMarking(toolName),
				}),
				entryId,
				ordinal++,
			);
			emitRecordedNestedCalls(message, entry?.timestamp);
			return;
		}

		for (const block of content) {
			if (role === "user" && block.type === "text") {
				const eventId = submitAsEntryEvent(
					createUserMessageEvent(ids, block.text ?? "", opts.phase ?? "unknown"),
					entryId,
					ordinal++,
				);
				if (inboundId === undefined) {
					inboundId = eventId;
					onInboundEvent?.(eventId);
				}
			}

			if (role === "assistant" && block.type === "text") {
				outboundId = submitAsEntryEvent(
					createAssistantMessageEvent(ids, block.text ?? "", "text"),
					entryId,
					ordinal++,
				);
			}

			if (role === "assistant" && block.type === "toolCall") {
				let toolInput: Record<string, unknown> | undefined;
				try {
					toolInput = JSON.parse(block.arguments ?? "");
				} catch {
					toolInput = { raw: block.arguments };
				}
				submitAsEntryEvent(
					createToolCallStartEvent(ids, block.name ?? "unknown", block.id ?? "unknown", {
						toolInput,
						spanId: block.id,
						...spawnerMarking(block.name ?? "unknown"),
					}),
					entryId,
					ordinal++,
				);
			}
		}
	}

	function handleMessageEnd(message: PiMessageLike): void {
		const role = message.role;
		if (role !== "user" && role !== "assistant" && role !== "toolResult") return;

		if (role === "assistant") {
			const usage = turnUsageFromPiMessage(
				message as { usage?: PiMessageLike["usage"]; model?: string },
				model,
			);
			if (usage) currentTurnUsage = applyPriceEstimate(usage, opts.prices);
		}

		// Defer one microtask: AgentSession persists the message right after
		// notifying listeners, in the same synchronous continuation.
		pendingWork.push(
			Promise.resolve().then(() => {
				emitMessageEvents(message, messageEntry(message));
			}),
		);
	}

	function recordTurnUsage(usage: TurnUsage): void {
		totals.input += usage.inputTokens;
		totals.output += usage.outputTokens;
		totals.cacheRead += usage.cacheReadTokens;
		totals.cacheWrite += usage.cacheWriteTokens;
		if (usage.costEstimate !== undefined) {
			totalCost = (totalCost ?? 0) + usage.costEstimate;
		}
		totalsModel = usage.model;
		sawUsage = true;
		onTurnUsage?.(usage);
	}

	function handleLifecycle(event: Record<string, unknown>): void {
		switch (event.type) {
			case "agent_start": {
				turnIndex = 0;
				fallbackIndexWithinTurn = 0;
				currentTurnUsage = null;
				const { entryId } = lifecycleEntry("agent_start");
				submitAsEntryEvent(createPiAgentStartEvent(ids), entryId, 0);
				return;
			}
			case "agent_end": {
				closeOpenNestedCalls();
				const { entryId } = lifecycleEntry("agent_end");
				submitAsEntryEvent(
					createPiAgentEndEvent(ids, "ok", {
						inputTokens: sawUsage ? totals.input : undefined,
						outputTokens: sawUsage ? totals.output : undefined,
					}),
					entryId,
					0,
				);
				return;
			}
			case "turn_start": {
				fallbackIndexWithinTurn = 0;
				currentTurnUsage = null;
				const { entryId, data } = lifecycleEntry("turn_start");
				submitAsEntryEvent(
					createPiTurnStartEvent(ids, {
						turnNumber: (data?.turnIndex as number | undefined) ?? turnIndex,
					}),
					entryId,
					0,
				);
				return;
			}
			case "turn_end": {
				const usage = currentTurnUsage;
				currentTurnUsage = null;
				const { entryId, data } = lifecycleEntry("turn_end");
				const stopReason =
					(data?.stopReason as string | undefined) ??
					((event.message as PiMessageLike | undefined)?.stopReason);
				submitAsEntryEvent(
					createPiTurnEndEvent(ids, {
						turnNumber: (data?.turnIndex as number | undefined) ?? turnIndex,
						stopReason,
						...(usage ? { usage } : {}),
					}),
					entryId,
					0,
				);
				if (usage) recordTurnUsage(usage);
				turnIndex += 1;
				return;
			}
			default:
				return;
		}
	}

	return {
		emitSessionStart(): void {
			// The JSONL session header entry's id is the session uuid itself.
			submitAsEntryEvent(
				createAgentSessionStartEvent(ids, agentName, model),
				piSessionUuid,
				0,
			);
		},

		handleEvent(event: KernelAgentSessionEventLike): void {
			const evt = event as Record<string, unknown>;
			switch (evt.type) {
				case "message_end":
					handleMessageEnd((evt.message ?? {}) as PiMessageLike);
					return;
				case "agent_start":
				case "agent_end":
				case "turn_start":
				case "turn_end":
					handleLifecycle(evt);
					return;
				case "tool_execution_start":
				case "tool_execution_end":
					// Top-level tool spans come from the persisted messages;
					// only nested calls (no message of their own) map here.
					if (isNestedToolExecutionEvent(event)) handleNestedToolExecution(evt);
					return;
				default:
					return;
			}
		},

		async settle(): Promise<void> {
			// Deferred message mapping resolves one microtask after each
			// message_end; by the time the run's prompt() resolves these are
			// all settled, but await defensively before reading ids/usage.
			while (pendingWork.length > 0) {
				const batch = pendingWork.splice(0, pendingWork.length);
				await Promise.all(batch);
			}
		},

		inboundEventId: () => inboundId,
		outboundEventId: () => outboundId,

		runUsage(): TurnUsage | undefined {
			if (!sawUsage) return undefined;
			return {
				inputTokens: totals.input,
				outputTokens: totals.output,
				cacheReadTokens: totals.cacheRead,
				cacheWriteTokens: totals.cacheWrite,
				model: totalsModel ?? model,
				...(totalCost !== undefined ? { costEstimate: totalCost } : {}),
			};
		},
	};
}
