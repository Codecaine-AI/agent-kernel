import { isNestedToolExecutionEvent, type KernelEmitter } from "../../emitter";
import { GRACE_TURNS } from "../config/turn-limits";
import { getLastAssistantText } from "../trace/assistant-message-inspection";
import type {
	KernelAgentSessionEventLike,
	KernelAgentSessionLike,
	KernelSpawnResult,
	KernelSpawnRuntimeOptions,
} from "../types";
import type { RequestSnapshotRecorder } from "./request-snapshot";

export interface SessionSubscription<TSession extends KernelAgentSessionLike> {
	unsub(): void;
	cleanupAbort(): void;
	readResult(): KernelSpawnResult<TSession>;
	cancelledBeforeAgentStart(): boolean;
	/** True when the run was hard-aborted after exhausting maxTurns + grace. */
	turnLimitReached(): boolean;
}

export function subscribeToSession<TSession extends KernelAgentSessionLike>(
	session: TSession,
	opts: KernelSpawnRuntimeOptions,
	maxTurns: number | undefined,
	/** In-process kernel emitter fed from this same subscription (Phase 2). */
	emitter?: KernelEmitter,
	/** Optional per-turn request snapshot recorder (absent = no-op). */
	snapshotRecorder?: RequestSnapshotRecorder,
): SessionSubscription<TSession> {
	let turnCount = 0;
	let softLimitReached = false;
	let turnLimitAborted = false;
	/** Streamed text of the message in progress. */
	let currentText = "";
	/** The last text of an ended message of this run. */
	let lastText = "";
	/** The whole text of a failed message. A retry that starts a new message drops it. */
	let failedText = "";
	const endMessage = (wholeText = "") => {
		lastText = currentText.trim() || wholeText || lastText;
		currentText = "";
	};
	let started = false;
	const cancelledBeforeAgentStart = () => !started && opts.signal?.aborted === true;

	const unsub = session.subscribe((event: KernelAgentSessionEventLike) => {
		if (event.type === "agent_start") {
			// Pi's async prompt preflight runs before it has an abort controller.
			// Replay any missed abort once the agent is active, before the request.
			if (cancelledBeforeAgentStart()) void session.abort();
			else started = true;
		}
		// The snapshot recorder observes turn_start first, so the captured
		// context predates any emitter/control side effects. Its handleEvent is
		// synchronous, defers all IO to an internal tail, and never throws, so
		// existing behavior cannot be disturbed.
		snapshotRecorder?.handleEvent(event, session);
		// The emitter observes the event before any control action (turn-limit
		// steer/abort) mutates the session.
		emitter?.handleEvent(event);
		if (event.type === "turn_end") {
			turnCount++;
			opts.onTurnEnd?.(turnCount);
			if (maxTurns != null) {
				if (!softLimitReached && turnCount >= maxTurns) {
					softLimitReached = true;
					session.steer(
						"You have reached your turn limit. Wrap up immediately - provide your final answer now.",
					);
				} else if (softLimitReached && turnCount >= maxTurns + GRACE_TURNS) {
					turnLimitAborted = true;
					session.abort();
				}
			}
		}
		if (event.type === "message_start") {
			failedText = "";
			endMessage();
		}
		const evt = event as any;
		if (
			evt.type === "message_update" &&
			evt.assistantMessageEvent?.type === "text_delta"
		) {
			currentText += evt.assistantMessageEvent.delta;
			opts.onTextDelta?.(evt.assistantMessageEvent.delta);
		}
		if (event.type === "message_end") {
			// A provider can send a whole message without deltas.
			const wholeText = evt.message ? getLastAssistantText({ messages: [evt.message] }) : "";
			if (evt.message?.stopReason === "error" && !currentText.trim()) failedText = wholeText;
			else endMessage(wholeText);
		}
		// Tool activity counts the agent's own tool calls; calls a tool makes
		// (codemode nested calls, marked with parentToolCallId) are not the
		// agent's and would inflate its tool-use count.
		if (event.type === "tool_execution_start" && !isNestedToolExecutionEvent(event)) {
			opts.onToolActivity?.({ type: "start", toolName: String(evt.toolName) });
		}
		if (event.type === "tool_execution_end" && !isNestedToolExecutionEvent(event)) {
			opts.onToolActivity?.({ type: "end", toolName: String(evt.toolName) });
		}
	});

	let cleanupAbort = () => {};
	if (opts.signal) {
		const onAbort = () => session.abort();
		opts.signal.addEventListener("abort", onAbort, { once: true });
		cleanupAbort = () => opts.signal?.removeEventListener("abort", onAbort);
	}

	return {
		unsub,
		cleanupAbort,
		cancelledBeforeAgentStart,
		readResult: () => ({
			// Never read session.messages here: a reused session holds the
			// answers of its earlier runs, and can rebuild that list.
			responseText: currentText.trim() || failedText || lastText,
			session,
			aborted: turnLimitAborted || opts.signal?.aborted === true,
		}),
		turnLimitReached: () => turnLimitAborted,
	};
}
