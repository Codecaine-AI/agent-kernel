/**
 * accumulation-guard.ts — Session-level "inject context once" guard.
 *
 * After the per-spawn-Pi-session change every plan agent spawn creates a
 * fresh Pi session, so this guard is a defensive no-op for plan agents on
 * the default path. It only matters for the opt-in reuseExistingSession
 * path (e.g. PlanAgentService.sendFeedback) where multiple turns share one
 * session — there the marker prevents re-running the context loader and
 * re-appending the rendered block on the second+ turn.
 *
 * The marker is written as a CustomMessageEntry (not a plain CustomEntry)
 * so the rendered context block participates in the LLM transcript on
 * replay. agentName lives in `details` because CustomMessageEntry.customType
 * is a flat string — `details` carries the extra discrimination needed for
 * multi-agent session isolation.
 */

import type { BuildContextResult, InputsSummaryEntry } from "./types";
import { Schema } from "effect"

export const AGENT_CONTEXT_MARKER = "agent-context";

// TODO(port:S-STRUCT) AgentContextEntryData stays a TypeScript type: it uses the imported type InputsSummaryEntry.
export interface AgentContextEntryData {
	agentName: string;
	inputs: InputsSummaryEntry[];
	totalBytes: number;
	writtenAt: string;
}

interface AppendableSession {
	sessionManager: unknown;
	sendCustomMessage?: (
		message: {
			customType: string;
			content: string | ContextEntryBlock[];
			display: boolean;
			details: AgentContextEntryData;
		},
		options?: { triggerTurn?: boolean },
	) => Promise<void> | void;
}

function readEntries(session: AppendableSession): ReadonlyArray<unknown> {
	const mgr = session.sessionManager as unknown as {
		getEntries?: () => unknown[];
	} | undefined;
	if (!mgr || typeof mgr.getEntries !== "function") return [];
	try {
		return mgr.getEntries();
	} catch {
		return [];
	}
}

export function hasAgentContext(
	session: AppendableSession,
	agentName: string,
): boolean {
	for (const entry of readEntries(session)) {
		const e = entry as {
			type?: string;
			customType?: string;
			details?: { agentName?: string } | null;
		};
		if (e.type !== "custom_message") continue;
		if (e.customType !== AGENT_CONTEXT_MARKER) continue;
		if (e.details?.agentName !== agentName) continue;
		return true;
	}
	return false;
}

/** Content blocks accepted by pi's appendCustomMessageEntry. */
const ContextEntryBlock = Schema.Union([Schema.Struct({ type: Schema.mutableKey(Schema.Literal("text")), text: Schema.mutableKey(Schema.String) }), Schema.Struct({ type: Schema.mutableKey(Schema.Literal("image")), data: Schema.mutableKey(Schema.String), mimeType: Schema.mutableKey(Schema.String) })])
type ContextEntryBlock = typeof ContextEntryBlock.Type

// TODO(port:A-FN): injectAgentContext: convertible: no await or throw in try, no runner in reach, no returned Promise
/**
 * Text-only results inject the bare rendered string; results carrying
 * contextImages inject a content-block array (text first, then images) so
 * the images participate in the LLM context alongside the rendered text.
 *
 * Injection MUST go through the AgentSession (sendCustomMessage without
 * triggerTurn: "appends to state/session, no turn") so the entry lands in
 * the live agent's message state as well as the session file. Appending to
 * the sessionManager alone persists the entry — replay and resume see it —
 * but the running agent's LLM requests never include it, and every fresh
 * session boots blind.
 */
export async function injectAgentContext(
	session: AppendableSession,
	agentName: string,
	result: BuildContextResult,
): Promise<void> {
	const details: AgentContextEntryData = {
		agentName,
		inputs: result.inputsSummary,
		totalBytes: result.totalBytes,
		writtenAt: new Date().toISOString(),
	};
	const images = result.contextImages ?? [];
	const content: string | ContextEntryBlock[] =
		images.length === 0
			? result.renderedContext
			: [
					{ type: "text", text: result.renderedContext },
					...images.map(
						(img): ContextEntryBlock => ({
							type: "image",
							data: img.data,
							mimeType: img.mimeType,
						}),
					),
				];
	if (typeof session.sendCustomMessage === "function") {
		await session.sendCustomMessage({
			customType: AGENT_CONTEXT_MARKER,
			content,
			display: false,
			details,
		});
		return;
	}
	// Session objects without the live API (tests, bare managers) keep the
	// persistence-only append.
	const mgr = session.sessionManager as unknown as {
		appendCustomMessageEntry(
			customType: string,
			content: string | ContextEntryBlock[],
			display: boolean,
			details: AgentContextEntryData,
		): string;
	};
	mgr.appendCustomMessageEntry(AGENT_CONTEXT_MARKER, content, false, details);
}
