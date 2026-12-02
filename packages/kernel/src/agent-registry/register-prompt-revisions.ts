import { basename, dirname } from "node:path";

import {
	PROMPT_REVISION_SOURCE,
	upsertPromptRevision,
	type KernelDatabase,
	type PromptRevision,
	type PromptRevisionSource,
} from "@codecaine-ai/agent-kernel-db";
import { canonicalizePrompt } from "@codecaine-ai/prompt-kit";
import { readLatestPromptChange } from "@codecaine-ai/prompt-kit-server";

import { flushPromptRevisions } from "../pending-prompt-revisions";
import type { AgentDefinition, AgentRegistry } from "./registry/types";

// Port note: these stay async functions over the Promise APIs they await (the db, Pi, the file system, the ported facades). They have no failure of their own; a rejection reaches the caller unchanged.

type DiskRevisionHistory = {
	pending: Map<string, Promise<PromptRevision>>;
	lastEditTime: number;
};

const diskRevisionHistories = new WeakMap<KernelDatabase, Map<string, DiskRevisionHistory>>();

/**
 * Upsert one prompt_revisions row per catalog agent whose prompt is a
 * content-addressed prompt.json document (D72). Idempotent: revisions are
 * keyed by hash, so re-booting an unchanged catalog is a no-op. Call this at
 * kernel boot, where both the registry and the trace db handle exist.
 */
export async function registerPromptRevisions(
	db: KernelDatabase,
	registry: AgentRegistry,
): Promise<PromptRevision[]> {
	const createdAt = new Date().toISOString();
	const revisions: PromptRevision[] = [];
	// Unlisted agents remain spawnable, so their runtime prompt revisions must
	// be registered even though browse-oriented catalog lists omit them.
	for (const def of registry.listAll()) {
		if (!def.promptDocument || !def.promptHash) continue;
		revisions.push(
			await upsertPromptRevision(db, {
				hash: def.promptHash,
				agentName: def.name,
				schemaVersion: def.promptDocument.schemaVersion,
				document: canonicalizePrompt(def.promptDocument),
				renderedText: def.parsed.body,
				source: "registry-boot",
				createdAt,
			}),
		);
	}
	return revisions;
}

/**
 * Refresh one agent's prompt from disk (registry.refreshAgentPromptFromDisk)
 * and, when the document actually changed, upsert its prompt_revisions row
 * with source "disk-sync" so revision history and per-revision stats cover
 * out-of-band edits. A file that fails to stat or validate serves the cached
 * definition unchanged — callers keep answering from the last good read.
 * A failed revision write stays pending for the next sync, even if the
 * registry already has the latest prompt.
 */
export async function syncAgentPromptFromDisk(
	db: KernelDatabase | null,
	registry: AgentRegistry,
	name: string,
): Promise<AgentDefinition> {
	const { def, changed, error } = registry.refreshAgentPromptFromDisk(name);
	if (!db) return def;
	const freshEdit = changed && !error;
	let histories = diskRevisionHistories.get(db);
	let history = histories?.get(name);
	if (!freshEdit && !history?.pending.size) return def;
	if (!histories) {
		histories = new Map();
		diskRevisionHistories.set(db, histories);
	}
	if (!history) {
		history = { pending: new Map(), lastEditTime: 0 };
		histories.set(name, history);
	}
	if (freshEdit && !history.pending.has(def.promptHash)) {
		history.lastEditTime = Math.max(Date.now(), history.lastEditTime + 1);
		const createdAt = new Date(history.lastEditTime).toISOString();
		history.pending.set(def.promptHash, diskRevision(def, createdAt));
	}
	await flushPromptRevisions(db, history.pending, freshEdit ? def.promptHash : undefined);
	return def;
}

async function diskRevision(def: AgentDefinition, createdAt: string): Promise<PromptRevision> {
	let source: PromptRevisionSource = PROMPT_REVISION_SOURCE.DISK_SYNC;
	const latestChange = await readLatestPromptChange({
		root: dirname(def.promptFile),
		target: { promptPath: basename(def.promptFile) },
		expectedHash: def.promptHash,
	});
	if (
		latestChange.ok &&
		latestChange.change?.source === PROMPT_REVISION_SOURCE.PROMPT_KIT_MCP
	) {
		source = PROMPT_REVISION_SOURCE.PROMPT_KIT_MCP;
	}
	return {
		hash: def.promptHash,
		agentName: def.name,
		schemaVersion: def.promptDocument.schemaVersion,
		document: canonicalizePrompt(def.promptDocument),
		renderedText: def.parsed.body,
		source,
		createdAt,
	};
}
