import { Schema } from "effect"

/**
 * Structural types for the parts of `@boundaryml/baml` the adapter touches.
 *
 * The kernel never imports BAML, not even as a type (one native addon per
 * process; the boundary check enforces it). These interfaces mirror the
 * installed declarations of 0.226.2 (`native.d.ts`, `errors.d.ts`) so the
 * harness's own module object and generated client are assignable to them:
 * class getters become `readonly` properties, native header getters return
 * `object` (normalize with `headerEntries`), and the error constructors carry
 * the fields the failure mapping reads.
 */

export const BamlUsageLike = Schema.Struct({
  inputTokens: Schema.NullOr(Schema.Number),
  outputTokens: Schema.NullOr(Schema.Number),
  cachedInputTokens: Schema.NullOr(Schema.Number)
})
export type BamlUsageLike = typeof BamlUsageLike.Type

export const BamlTimingLike = Schema.Struct({
  startTimeUtcMs: Schema.Number,
  durationMs: Schema.NullOr(Schema.Number)
})
export type BamlTimingLike = typeof BamlTimingLike.Type

export interface BamlHttpBodyLike {
	text(): string;
	json(): any;
}

// TODO(port:S-STRUCT) BamlHttpRequestLike stays a TypeScript type: it uses `object`, which has no exact Schema.
export interface BamlHttpRequestLike {
	readonly method: string;
	readonly url: string;
	/** Native getter type; normalize with headerEntries(h). */
	readonly headers: object;
	readonly body: BamlHttpBodyLike;
}

// TODO(port:S-STRUCT) BamlHttpResponseLike stays a TypeScript type: it uses `object`, which has no exact Schema.
export interface BamlHttpResponseLike {
	readonly status: number;
	readonly headers: object;
	readonly body: BamlHttpBodyLike;
}

export interface BamlSseLike {
	readonly text: string;
	json(): any | null;
}

export interface BamlLlmCallLike {
	readonly clientName: string;
	readonly provider: string;
	readonly selected: boolean;
	readonly timing: BamlTimingLike;
	readonly usage: BamlUsageLike | null;
	readonly httpRequest: BamlHttpRequestLike | null;
	readonly httpResponse: BamlHttpResponseLike | null;
	/** Present on LlmStreamCall only. */
	sseResponses?(): BamlSseLike[] | null;
}

// TODO(port:S-STRUCT) BamlFunctionLogLike stays a TypeScript type: it uses BamlLlmCallLike, which stays a TypeScript type.
export interface BamlFunctionLogLike {
	readonly calls: BamlLlmCallLike[];
	readonly rawLlmResponse: string | null;
}

// TODO(port:S-STRUCT) BamlCollectorLike stays a TypeScript type: it uses BamlFunctionLogLike, which stays a TypeScript type.
export interface BamlCollectorLike {
	readonly last: BamlFunctionLogLike | null;
}

export interface BamlClientRegistryLike {
	addLlmClient(name: string, provider: string, options: { [key: string]: any }, retryPolicy?: string | null): void;
	setPrimary(primary: string): void;
}

type Ctor<T> = abstract new (...args: any[]) => T;

export interface BamlRuntimeLike {
	Collector: new (name?: string | null) => BamlCollectorLike;
	ClientRegistry: new () => BamlClientRegistryLike;
	BamlError: Ctor<Error>;
	BamlValidationError: Ctor<Error & { raw_output: string }>;
	BamlClientFinishReasonError: Ctor<Error & { raw_output: string; finish_reason?: string }>;
	BamlClientHttpError: Ctor<Error & { status_code: number; raw_response?: string }>;
	/** A subclass of BamlClientHttpError: classify it first. */
	BamlTimeoutError: Ctor<Error & { status_code: number }>;
	BamlAbortError: Ctor<Error>;
}

/** Normalizes a native `object` header map to strings (non-string values are JSON-stringified). */
export function headerEntries(h: object): Record<string, string> {
	const out: Record<string, string> = {};
	if (h === null || typeof h !== "object") return out;
	const entries: Iterable<[unknown, unknown]> =
		h instanceof Map
			? (h.entries() as Iterable<[unknown, unknown]>)
			: (Object.entries(h) as Array<[string, unknown]>);
	for (const [key, value] of entries) {
		if (value === undefined) continue;
		// defineProperty, not assignment: a header named "__proto__" stays a header.
		Object.defineProperty(out, String(key), {
			value: typeof value === "string" ? value : JSON.stringify(value),
			enumerable: true,
			writable: true,
			configurable: true,
		});
	}
	return out;
}
