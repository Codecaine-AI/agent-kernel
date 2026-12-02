import {
	upsertPromptRevision,
	type KernelDatabase,
	type PromptRevision,
} from "@codecaine-ai/agent-kernel-db";

// TODO(port:A-FN): flushPromptRevisions: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
/** Retry every pending row. Only a failure for the current operation is reported. */
export async function flushPromptRevisions(
	db: KernelDatabase,
	pending: Map<string, PromptRevision | Promise<PromptRevision>>,
	currentHash?: string,
): Promise<void> {
	let currentFailure: { revision: PromptRevision | Promise<PromptRevision>; error: unknown } | undefined;
	for (const [hash, revision] of pending) {
		try {
			await upsertPromptRevision(db, await revision);
			if (pending.get(hash) === revision) pending.delete(hash);
		} catch (error) {
			if (hash === currentHash) currentFailure = { revision, error };
		}
	}
	// Another reader may have written this row while this flush was still running.
	if (currentHash !== undefined && currentFailure &&
		pending.get(currentHash) === currentFailure.revision) {
		throw currentFailure.error;
	}
}
