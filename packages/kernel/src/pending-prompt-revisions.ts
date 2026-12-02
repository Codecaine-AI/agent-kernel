import {
	upsertPromptRevision,
	type KernelDatabase,
	type PromptRevision,
} from "@codecaine-ai/agent-kernel-db";
import { Effect } from "effect";

import { ForeignFailure, fromPromise, runPromise } from "./lib/run";

/** Retry every pending row. Only a failure for the current operation is reported. */
export function flushPromptRevisions(
	db: KernelDatabase,
	pending: Map<string, PromptRevision | Promise<PromptRevision>>,
	currentHash?: string,
): Promise<void> {
	return runPromise(flush(db, pending, currentHash));
}

const flush = Effect.fnUntraced(function* (
	db: KernelDatabase,
	pending: Map<string, PromptRevision | Promise<PromptRevision>>,
	currentHash: string | undefined,
) {
	let currentFailure: { revision: PromptRevision | Promise<PromptRevision>; failure: ForeignFailure } | undefined;
	for (const [hash, revision] of pending) {
		const written = yield* Effect.result(
			fromPromise("upsertPromptRevision", async () => upsertPromptRevision(db, await revision)),
		);
		if (written._tag === "Success") {
			if (pending.get(hash) === revision) pending.delete(hash);
		} else if (hash === currentHash) {
			currentFailure = { revision, failure: written.failure };
		}
	}
	// Another reader may have written this row while this flush was still running.
	if (currentHash !== undefined && currentFailure && pending.get(currentHash) === currentFailure.revision) {
		return yield* currentFailure.failure;
	}
});
