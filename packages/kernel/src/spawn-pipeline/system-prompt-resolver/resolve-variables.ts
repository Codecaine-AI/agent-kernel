import type { VariableDeclaration } from "../types";
import { Data, Effect, Schema } from "effect";

import { runSync } from "../../lib/run";

export type VariableSchema = Record<string, VariableDeclaration>;
export const ResolvedVariables = Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown))
export type ResolvedVariables = typeof ResolvedVariables.Type

export const AgentVariableErrorCode = Schema.Literals(["UNKNOWN_VARIABLES", "UNRESOLVED_PLACEHOLDER", "MISSING_REQUIRED_VARIABLES"])
export type AgentVariableErrorCode = typeof AgentVariableErrorCode.Type

export class AgentVariableError extends Data.TaggedError("AgentVariableError")<{
	readonly message: string;
	readonly code: AgentVariableErrorCode;
	readonly unknown?: string[] | undefined;
	readonly placeholders?: string[] | undefined;
	readonly missing?: string[] | undefined;
}> {
	constructor(
		message: string,
		opts: {
			code: AgentVariableErrorCode;
			unknown?: string[];
			placeholders?: string[];
			missing?: string[];
		},
	) {
		super({
			message,
			code: opts.code,
			unknown: opts.unknown,
			placeholders: opts.placeholders,
			missing: opts.missing,
		});
	}
}

/**
 * Resolve declared variables against caller values: a caller value wins, then
 * the declared `default`. A variable declared `required: true` that resolves
 * to undefined or null fails with MISSING_REQUIRED_VARIABLES (a `default`
 * satisfies it). Every other variable may resolve to undefined, which renders
 * as the empty string; `optional` is a documentation flag for that default.
 */
export const variablesFor = (
	schema: VariableSchema,
	callerVars?: Record<string, unknown>,
): Effect.Effect<ResolvedVariables, AgentVariableError> => {
	const resolved: ResolvedVariables = {};

	for (const [key, decl] of Object.entries(schema ?? {})) {
		if (callerVars && callerVars[key] !== undefined) {
			resolved[key] = callerVars[key];
		} else {
			resolved[key] = decl.default;
		}
	}

	const missing = Object.entries(schema ?? {})
		.filter(([key, decl]) => decl.required === true && resolved[key] == null)
		.map(([key]) => key)
		.sort();
	if (missing.length > 0) {
		return Effect.fail(
			new AgentVariableError(`Missing required variables: ${missing.join(", ")}`, {
				code: "MISSING_REQUIRED_VARIABLES",
				missing,
			}),
		);
	}

	if (callerVars) {
		for (const [key, value] of Object.entries(callerVars)) {
			if (!(key in resolved)) {
				resolved[key] = value;
			}
		}
	}

	return Effect.succeed(resolved);
};

/** variablesFor as a sync API: throws AgentVariableError MISSING_REQUIRED_VARIABLES. */
export function resolveVariables(
	schema: VariableSchema,
	callerVars?: Record<string, unknown>,
): ResolvedVariables {
	return runSync(variablesFor(schema, callerVars));
}
