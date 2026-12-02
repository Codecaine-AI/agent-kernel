/**
 * catalog.ts — In-memory LoaderCatalog registry + shared hashContent helper.
 *
 * Pure module: zero I/O, zero loader imports. Individual loader modules import
 * hashContent from here to keep LoaderResult.hash consistent across kinds.
 */

import { createHash } from "node:crypto";

import { Data, Effect } from "effect";

import { invariant } from "../../lib/invariant";
import { runSync } from "../../lib/run";

import type { Loader } from "./types";

export class UnknownLoaderKindError extends Data.TaggedError("UnknownLoaderKindError")<{
	readonly kind: string;
	readonly message: string;
}> {
	constructor(kind: string) {
		super({ kind, message: `Unknown loader kind: ${kind}` });
	}
}

export interface LoaderCatalog {
	register(loader: Loader): void;
	get(kind: string): Loader;
	tryGet(kind: string): Loader | null;
	has(kind: string): boolean;
	list(): string[];
}

export function createLoaderCatalog(): LoaderCatalog {
	const loaders = new Map<string, Loader>();

	return {
		register(loader) {
			// Loaders register once, at kernel boot: a repeat is a host programming error.
			invariant(!loaders.has(loader.kind), `Loader for kind "${loader.kind}" is already registered`);
			loaders.set(loader.kind, loader);
		},
		get(kind) {
			const loader = loaders.get(kind);
			return runSync(loader ? Effect.succeed(loader) : Effect.fail(new UnknownLoaderKindError(kind)));
		},
		tryGet(kind) {
			return loaders.get(kind) ?? null;
		},
		has(kind) {
			return loaders.has(kind);
		},
		list() {
			return Array.from(loaders.keys()).sort();
		},
	};
}

export function hashContent(content: string): string {
	return createHash("sha256").update(content, "utf8").digest("hex");
}
