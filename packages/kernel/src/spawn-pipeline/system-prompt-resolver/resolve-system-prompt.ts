import type { RuntimeState } from "../../context";
import type { AgentConfig, ParsedAgent } from "../types";
import {
	AgentVariableError,
	type ResolvedVariables,
	variablesFor,
} from "./resolve-variables";
import { Effect } from "effect";

import { runSync } from "../../lib/run";

export interface ResolvedAgent {
	parsed: ParsedAgent;
	config: AgentConfig;
	resolvedBody: string;
	systemPrompt: string;
	variables: ResolvedVariables;
	/** Content address of the canonical prompt.json this prompt renders (D72). */
	promptHash?: string | undefined;
}

export interface ResolveAgentInput {
	parsed: ParsedAgent;
	callerVariables?: Record<string, unknown> | undefined;
	runtime: RuntimeState;
}

const PLACEHOLDER = /\{\{(\w+)\}\}/g;

function stringifyVars(vars: ResolvedVariables): Record<string, string> {
	const out: Record<string, string> = {};
	for (const [key, val] of Object.entries(vars)) {
		out[key] = val == null ? "" : String(val);
	}
	return out;
}

function substituteBody(text: string, map: Record<string, string>): string {
	return text.replace(PLACEHOLDER, (full, key) =>
		key in map ? map[key]! : full,
	);
}

function collectUnresolvedPlaceholders(
	text: string,
	allowedKeys: Set<string>,
): string[] {
	const leftovers = new Set<string>();
	for (const m of text.matchAll(PLACEHOLDER)) {
		if (!allowedKeys.has(m[1]!)) leftovers.add(m[1]!);
	}
	return [...leftovers].sort();
}

/** The resolved agent of `input`; fails with AgentVariableError. */
export const systemPrompt = Effect.fnUntraced(function* (
	input: ResolveAgentInput,
): Effect.fn.Return<ResolvedAgent, AgentVariableError> {
	const { parsed, runtime } = input;
	const variables = yield* variablesFor(parsed.config.variables ?? {}, input.callerVariables);

	const substitutionMap: Record<string, string> = {
		cwd: runtime.cwd,
		platform: runtime.platform ?? process.platform,
		...stringifyVars(variables),
	};

	const substitutedBody = substituteBody(parsed.body, substitutionMap);

	const allowed = new Set(Object.keys(substitutionMap));
	const leftovers = collectUnresolvedPlaceholders(substitutedBody, allowed);
	if (leftovers.length > 0) {
		return yield* new AgentVariableError(
			`Unresolved placeholders in agent body: ${leftovers.join(", ")}`,
			{ code: "UNRESOLVED_PLACEHOLDER", placeholders: leftovers },
		);
	}

	const prompt = substitutedBody.trim();

	return {
		parsed: { ...parsed, body: substitutedBody },
		config: parsed.config,
		resolvedBody: substitutedBody,
		systemPrompt: prompt,
		variables,
		promptHash: parsed.promptHash,
	};
});

/** systemPrompt as a sync API: throws AgentVariableError. */
export function resolveSystemPrompt(input: ResolveAgentInput): ResolvedAgent {
	return runSync(systemPrompt(input));
}
