import { describe, expect, test } from "bun:test";

import type { KernelEmitter } from "../../emitter";
import type { KernelAgentSessionEventLike, KernelAgentSessionLike } from "../types";
import { subscribeToSession } from "./session-event-subscriber";

/** A session whose subscription the test drives directly. */
function fakeSession() {
	let listener: ((event: KernelAgentSessionEventLike) => void) | undefined;
	const session: KernelAgentSessionLike = {
		messages: [],
		prompt: async () => undefined,
		sendCustomMessage: async () => undefined,
		steer: async () => undefined,
		abort: () => {},
		subscribe(l) {
			listener = l;
			return () => {
				listener = undefined;
			};
		},
	};
	return {
		session,
		emit: (event: Record<string, unknown>) => listener?.(event as KernelAgentSessionEventLike),
	};
}

/** An emitter stub that records the event types it was fed. */
function recordingEmitter(seen: string[]): KernelEmitter {
	return {
		emitSessionStart: () => {},
		handleEvent: (event) => {
			seen.push(event.type);
		},
		settle: async () => {},
		inboundEventId: () => undefined,
		outboundEventId: () => undefined,
		runUsage: () => undefined,
	};
}

describe("subscribeToSession", () => {
	test("cancellation preserves text streamed without an agent_start event", () => {
		const { session, emit } = fakeSession();
		session.messages.push({
			role: "assistant",
			content: [{ type: "text", text: "previous answer" }],
		});
		const controller = new AbortController();
		const sub = subscribeToSession(
			session,
			{ signal: controller.signal, onTextDelta: () => controller.abort() },
			undefined,
		);

		try {
			emit({ type: "message_start" });
			emit({
				type: "message_update",
				assistantMessageEvent: { type: "text_delta", delta: "current partial" },
			});

			expect(sub.readResult()).toMatchObject({
				aborted: true,
				responseText: "current partial",
			});
		} finally {
			sub.unsub();
			sub.cleanupAbort();
		}
	});

	describe("the text of a run on a session with an earlier answer", () => {
		const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });
		const delta = (text: string) => ({
			type: "message_update",
			assistantMessageEvent: { type: "text_delta", delta: text },
		});
		type Fake = ReturnType<typeof fakeSession>;
		const cases: Array<{ name: string; aborted?: boolean; expected: string; run: (fake: Fake) => void }> = [
			{
				name: "an empty run after the session rebuilt its messages with an edited earlier answer",
				expected: "",
				run: ({ session, emit }) => {
					session.messages = [assistant("previous answer, edited"), assistant("")];
					emit({ type: "message_start" });
					emit({ type: "message_end", message: assistant("") });
				},
			},
			{
				name: "a text that arrives without deltas, in a message object the session already held",
				expected: "whole answer",
				run: ({ session, emit }) => {
					emit({ type: "message_start" });
					const message = Object.assign(session.messages[0], assistant("whole answer"));
					emit({ type: "message_end", message });
				},
			},
			{
				name: "a final text without deltas after a streamed one",
				expected: "final answer",
				run: ({ emit }) => {
					emit({ type: "message_start" });
					emit(delta("let me look"));
					emit({ type: "message_end", message: assistant("let me look") });
					emit({ type: "message_start" });
					emit({ type: "message_end", message: { role: "toolResult", content: [{ type: "text", text: "file" }] } });
					emit({ type: "message_start" });
					emit({ type: "message_end", message: assistant("final answer") });
				},
			},
			{
				name: "a last message that streams only a line break after a streamed answer",
				expected: "the answer",
				run: ({ session, emit }) => {
					for (const text of ["the answer", "\n"]) {
						session.messages.push(assistant(text));
						emit({ type: "message_start" });
						emit(delta(text));
						emit({ type: "message_end", message: assistant(text) });
					}
				},
			},
			{
				name: "an empty answer after a retry of a failed message that came whole",
				expected: "",
				run: ({ emit }) => {
					emit({ type: "message_start" });
					emit({ type: "message_end", message: { ...assistant("discarded"), stopReason: "error" } });
					emit({ type: "message_start" });
					emit({ type: "message_end", message: assistant("") });
				},
			},
			{
				name: "a failed last message that came whole",
				expected: "as far as it got",
				run: ({ emit }) => {
					emit({ type: "message_start" });
					emit({ type: "message_end", message: { ...assistant("as far as it got"), stopReason: "error" } });
				},
			},
			{
				name: "a cancel in the middle of a message",
				aborted: true,
				expected: "partial te",
				run: ({ emit }) => {
					emit({ type: "message_start" });
					emit(delta("partial "));
					emit(delta("te"));
					emit({ type: "message_end", message: assistant("") });
				},
			},
		];
		test.each(cases)("$name", ({ run, expected, aborted }) => {
			const fake = fakeSession();
			fake.session.messages.push(assistant("previous answer"));
			const controller = new AbortController();
			const sub = subscribeToSession(fake.session, { signal: controller.signal }, undefined);
			fake.emit({ type: "agent_start" });
			run(fake);
			if (aborted) controller.abort();
			expect(sub.readResult()).toMatchObject({ responseText: expected, aborted: aborted === true });
			sub.unsub();
			sub.cleanupAbort();
		});
	});

	test("onToolActivity ignores nested calls", () => {
		const { session, emit } = fakeSession();
		const activity: Array<{ type: "start" | "end"; toolName: string }> = [];
		const fedToEmitter: string[] = [];
		const sub = subscribeToSession(
			session,
			{ onToolActivity: (a) => activity.push(a) },
			undefined,
			recordingEmitter(fedToEmitter),
		);

		emit({ type: "tool_execution_start", toolCallId: "c", toolName: "codemode", args: {} });
		emit({
			type: "tool_execution_start",
			toolCallId: "c/1",
			toolName: "read",
			args: {},
			parentToolCallId: "c",
		});
		emit({
			type: "tool_execution_end",
			toolCallId: "c/1",
			toolName: "read",
			result: { content: [] },
			isError: false,
			parentToolCallId: "c",
		});
		emit({
			type: "tool_execution_end",
			toolCallId: "c",
			toolName: "codemode",
			result: { content: [] },
			isError: false,
		});
		sub.unsub();

		// Only the agent's own call counts as tool activity…
		expect(activity).toEqual([
			{ type: "start", toolName: "codemode" },
			{ type: "end", toolName: "codemode" },
		]);
		// …while the emitter still sees the nested events it turns into spans.
		expect(fedToEmitter).toEqual([
			"tool_execution_start",
			"tool_execution_start",
			"tool_execution_end",
			"tool_execution_end",
		]);
	});
});
