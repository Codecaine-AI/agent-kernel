/**
 * Container-backed default read service (Phase 4b) — the standard
 * KernelTraceReadService implementation over the kernel's local trace db:
 *
 *   - getContainerTrace   → getKernelTraceReadRows (one container subtree)
 *   - listSessionContainers → containers of kind "session" (or the ones
 *	 that match the kind, engine and runId filters) with stats
 *
 * Payload shapes are plain data mirroring the viewer contract (structurally
 * compatible with @codecaine-ai/agent-kernel-viewer-core's KernelTraceSessionDetail /
 * KernelTraceSessionListResponse) without a viewer dependency.
 */
import {
	getKernelTraceReadRows,
	getLatestRunTurnSnapshot,
	getTraceBlob,
	listSessionContainersWithStats,
	type Container,
	type KernelDatabase,
	type KernelTraceReadResult,
	type KernelTraceReadRows,
} from "@codecaine-ai/agent-kernel-db";
import type {
	PiRequestSnapshotData,
	PiRequestSnapshotTool,
} from "@codecaine-ai/agent-kernel-protocol";

import type {
	KernelTraceBlobPayload,
	KernelTraceReadQuery,
	KernelTraceReadService,
} from "./read-api";
import { Schema } from "effect"

export const KernelContainerSummaryPayload = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  kind: Schema.mutableKey(Schema.String),
  parentContainerId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  label: Schema.mutableKey(Schema.NullOr(Schema.String)),
  status: Schema.mutableKey(Schema.String),
  workingDir: Schema.mutableKey(Schema.NullOr(Schema.String)),
  phase: Schema.mutableKey(Schema.NullOr(Schema.String)),
  phaseVocabulary: Schema.mutableKey(Schema.NullOr(Schema.mutable(Schema.Array(Schema.String)))),
  metadata: Schema.mutableKey(Schema.NullOr(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)))),
  createdAt: Schema.mutableKey(Schema.String),
  startedAt: Schema.mutableKey(Schema.NullOr(Schema.String)),
  endedAt: Schema.mutableKey(Schema.NullOr(Schema.String)),
  usageInputTokens: Schema.mutableKey(Schema.Number),
  usageOutputTokens: Schema.mutableKey(Schema.Number),
  usageCacheRead: Schema.mutableKey(Schema.Number),
  usageCacheWrite: Schema.mutableKey(Schema.Number),
  usageCostEstimate: Schema.mutableKey(Schema.NullOr(Schema.Number)),
  /** Trace tags (TRACE_TAGS). Null when unset or on a database without the tag columns. */
  engine: Schema.mutableKey(Schema.NullOr(Schema.String)),
  runId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  nodePath: Schema.mutableKey(Schema.NullOr(Schema.String)),
  invocationId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  attemptId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  loopPath: Schema.mutableKey(Schema.NullOr(Schema.String))
})
export type KernelContainerSummaryPayload = typeof KernelContainerSummaryPayload.Type

export const KernelPiSessionPayload = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  containerId: Schema.mutableKey(Schema.String),
  parentSessionId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  parentToolUseId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  agentName: Schema.mutableKey(Schema.String),
  displayLabel: Schema.mutableKey(Schema.NullOr(Schema.String)),
  model: Schema.mutableKey(Schema.NullOr(Schema.String)),
  promptHash: Schema.mutableKey(Schema.NullOr(Schema.String)),
  status: Schema.mutableKey(Schema.String),
  phase: Schema.mutableKey(Schema.NullOr(Schema.String)),
  createdAt: Schema.mutableKey(Schema.String),
  endedAt: Schema.mutableKey(Schema.NullOr(Schema.String)),
  eventCount: Schema.mutableKey(Schema.Number),
  usageInputTokens: Schema.mutableKey(Schema.Number),
  usageOutputTokens: Schema.mutableKey(Schema.Number),
  /** "pi" for agent conversations; "call" / "decision" for model-node sessions. */
  kind: Schema.mutableKey(Schema.String)
})
export type KernelPiSessionPayload = typeof KernelPiSessionPayload.Type

export const KernelAgentRunPayload = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  piSessionId: Schema.mutableKey(Schema.String),
  containerId: Schema.mutableKey(Schema.String),
  parentRunId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  parentToolUseId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  agentName: Schema.mutableKey(Schema.String),
  trigger: Schema.mutableKey(Schema.String),
  inboundEventId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  outboundEventId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  displayLabel: Schema.mutableKey(Schema.NullOr(Schema.String)),
  phase: Schema.mutableKey(Schema.NullOr(Schema.String)),
  status: Schema.mutableKey(Schema.String),
  startedAt: Schema.mutableKey(Schema.String),
  endedAt: Schema.mutableKey(Schema.NullOr(Schema.String)),
  usageInputTokens: Schema.mutableKey(Schema.Number),
  usageOutputTokens: Schema.mutableKey(Schema.Number),
  usageCacheRead: Schema.mutableKey(Schema.Number),
  usageCacheWrite: Schema.mutableKey(Schema.Number),
  usageCostEstimate: Schema.mutableKey(Schema.NullOr(Schema.Number))
})
export type KernelAgentRunPayload = typeof KernelAgentRunPayload.Type

export const KernelTraceEventPayload = Schema.Struct({
  eventId: Schema.mutableKey(Schema.String),
  containerId: Schema.mutableKey(Schema.String),
  runId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  piSessionId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  agentId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  userId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  type: Schema.mutableKey(Schema.String),
  source: Schema.mutableKey(Schema.String),
  traceLevel: Schema.mutableKey(Schema.Number),
  eventData: Schema.mutableKey(Schema.Unknown),
  spanId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  parentEventId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  timestamp: Schema.mutableKey(Schema.String)
})
export type KernelTraceEventPayload = typeof KernelTraceEventPayload.Type

export const KernelSessionMetaPayload = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  containerId: Schema.mutableKey(Schema.String),
  kind: Schema.mutableKey(Schema.String),
  label: Schema.mutableKey(Schema.NullOr(Schema.String)),
  topic: Schema.mutableKey(Schema.NullOr(Schema.String)),
  status: Schema.mutableKey(Schema.String),
  createdAt: Schema.mutableKey(Schema.NullOr(Schema.String)),
  updatedAt: Schema.mutableKey(Schema.NullOr(Schema.String))
})
export type KernelSessionMetaPayload = typeof KernelSessionMetaPayload.Type

export const KernelContainerTraceDetail = Schema.Struct({
  session: Schema.mutableKey(KernelSessionMetaPayload),
  container: Schema.mutableKey(KernelContainerSummaryPayload),
  containers: Schema.mutableKey(Schema.mutable(Schema.Array(KernelContainerSummaryPayload))),
  pi_sessions: Schema.mutableKey(Schema.mutable(Schema.Array(KernelPiSessionPayload))),
  agent_runs: Schema.mutableKey(Schema.mutable(Schema.Array(KernelAgentRunPayload))),
  events: Schema.mutableKey(Schema.mutable(Schema.Array(KernelTraceEventPayload)))
})
export type KernelContainerTraceDetail = typeof KernelContainerTraceDetail.Type

export const KernelSessionContainerSummary = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  containerId: Schema.mutableKey(Schema.String),
  kind: Schema.mutableKey(Schema.String),
  label: Schema.mutableKey(Schema.String),
  topic: Schema.mutableKey(Schema.NullOr(Schema.String)),
  status: Schema.mutableKey(Schema.String),
  phase: Schema.mutableKey(Schema.NullOr(Schema.String)),
  createdAt: Schema.mutableKey(Schema.NullOr(Schema.String)),
  updatedAt: Schema.mutableKey(Schema.NullOr(Schema.String)),
  piSessionCount: Schema.mutableKey(Schema.Number),
  eventCount: Schema.mutableKey(Schema.Number),
  latestEventAt: Schema.mutableKey(Schema.NullOr(Schema.String)),
  metadata: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown))),
  engine: Schema.mutableKey(Schema.NullOr(Schema.String)),
  runId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  nodePath: Schema.mutableKey(Schema.NullOr(Schema.String)),
  invocationId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  attemptId: Schema.mutableKey(Schema.NullOr(Schema.String)),
  loopPath: Schema.mutableKey(Schema.NullOr(Schema.String))
})
export type KernelSessionContainerSummary = typeof KernelSessionContainerSummary.Type

export const KernelSessionContainerList = Schema.Struct({
  trace_sessions: Schema.mutableKey(Schema.mutable(Schema.Array(KernelSessionContainerSummary)))
})
export type KernelSessionContainerList = typeof KernelSessionContainerList.Type

// TODO(port:S-STRUCT) KernelRunTurnContext stays a TypeScript type: it uses `PiRequestSnapshotData["message_refs"]`, which has no exact Schema.
/**
 * Resolved per-turn request snapshot: the exact context sent to the model for
 * one turn of one run, with blob references resolved into their payloads.
 * `messages` holds the sanitized pi message JSON, parsed, in context order —
 * image content blocks stay by-reference as
 * `{type: "image", blob_hash, mimeType, byte_length}` (fetch bytes via the
 * blob route). A missing message blob is tolerated: its slot becomes
 * `{missing_blob: <hash>}` and a note lands in `warnings`.
 */
export interface KernelRunTurnContext {
	run_id: string;
	turn_number: number;
	prompt_hash: string | null;
	/** Resolved from the system-prompt blob (utf-8); null when absent. */
	system_prompt: string | null;
	message_count: number;
	messages: unknown[];
	refs: PiRequestSnapshotData["message_refs"];
	totals: { text_chars: number; image_count: number };
	/**
	 * Section boundaries — half-open [start, end) ranges over `messages` —
	 * when the turn was assembled by the three-section builder. Absent on
	 * turns captured straight from the transcript (and on every snapshot
	 * written before section tags existed): treat that as "untagged".
	 */
	sections?: PiRequestSnapshotData["sections"];
	/**
	 * The tool roster this request went out with, resolved from the snapshot's
	 * tools blob — name, description, and parameter schema per tool, in
	 * provider-visible order. Absent when the snapshot did not capture a roster
	 * (and on every snapshot written before tool capture existed), and also when
	 * the blob it named could not be resolved — in which case a line lands in
	 * `warnings`. Absence never means "the agent had no tools".
	 */
	tools?: PiRequestSnapshotTool[];
	/** Present only when blob resolution was partial. */
	warnings?: string[];
}

export type KernelReadApiService = KernelTraceReadService<
	KernelContainerTraceDetail,
	KernelSessionContainerList
> & {
	getContainerTrace: (
		containerId: string,
		query?: KernelTraceReadQuery,
	) => Promise<KernelContainerTraceDetail | null>;
	listSessionContainers: (
		query?: KernelTraceReadQuery,
	) => Promise<KernelSessionContainerList>;
	getBlob: (hash: string) => Promise<KernelTraceBlobPayload | null>;
	getRunTurnContext: (
		runId: string,
		turnNumber: number,
	) => Promise<KernelRunTurnContext | null>;
};

export interface CreateContainerReadServiceOptions {
	db: KernelDatabase;
	/** Scope the trace-sessions list to one kernel's containers. */
	kernelId?: string;
	/** Awaited before every read — typically the trace writer's flush(). */
	beforeRead?: () => Promise<void>;
}

function metadataString(
	metadata: Record<string, unknown> | null | undefined,
	key: string,
): string | null {
	const value = metadata?.[key];
	return typeof value === "string" && value.length > 0 ? value : null;
}

function traceTags(row: Container) {
	return {
		engine: row.engine ?? null,
		runId: row.run_id ?? null,
		nodePath: row.node_path ?? null,
		invocationId: row.invocation_id ?? null,
		attemptId: row.attempt_id ?? null,
		loopPath: row.loop_path ?? null,
	};
}

function toContainer(row: Container): KernelContainerSummaryPayload {
	return {
		id: row.id,
		kind: row.kind,
		parentContainerId: row.parentContainerId ?? null,
		label: row.label ?? null,
		status: row.status,
		workingDir: row.workingDir ?? null,
		phase: row.phase ?? null,
		phaseVocabulary: row.phaseVocabulary ?? null,
		metadata: (row.metadata as Record<string, unknown> | null) ?? null,
		createdAt: row.createdAt,
		startedAt: row.startedAt ?? null,
		endedAt: row.endedAt ?? null,
		usageInputTokens: row.usageInputTokens,
		usageOutputTokens: row.usageOutputTokens,
		usageCacheRead: row.usageCacheRead,
		usageCacheWrite: row.usageCacheWrite,
		usageCostEstimate: row.usageCostEstimate ?? null,
		...traceTags(row),
	};
}

function toPiSession(
	row: KernelTraceReadRows["piSessions"][number],
): KernelPiSessionPayload {
	return {
		id: row.id,
		containerId: row.containerId,
		parentSessionId: row.parentSessionId ?? null,
		parentToolUseId: row.parentToolUseId ?? null,
		agentName: row.agentName,
		displayLabel: row.displayLabel ?? null,
		model: row.model ?? null,
		promptHash: row.promptHash ?? null,
		status: row.status,
		phase: row.phase ?? null,
		createdAt: row.createdAt,
		endedAt: row.endedAt ?? null,
		eventCount: row.eventCount,
		usageInputTokens: row.usageInputTokens,
		usageOutputTokens: row.usageOutputTokens,
		kind: row.kind ?? "pi",
	};
}

function toAgentRun(
	row: KernelTraceReadRows["agentRuns"][number],
): KernelAgentRunPayload {
	return {
		id: row.id,
		piSessionId: row.piSessionId,
		containerId: row.containerId,
		parentRunId: row.parentRunId ?? null,
		parentToolUseId: row.parentToolUseId ?? null,
		agentName: row.agentName,
		trigger: row.trigger,
		inboundEventId: row.inboundEventId ?? null,
		outboundEventId: row.outboundEventId ?? null,
		displayLabel: row.displayLabel ?? null,
		phase: row.phase ?? null,
		status: row.status,
		startedAt: row.startedAt,
		endedAt: row.endedAt ?? null,
		usageInputTokens: row.usageInputTokens,
		usageOutputTokens: row.usageOutputTokens,
		usageCacheRead: row.usageCacheRead,
		usageCacheWrite: row.usageCacheWrite,
		usageCostEstimate: row.usageCostEstimate ?? null,
	};
}

function toTraceEvent(
	row: KernelTraceReadRows["events"][number],
): KernelTraceEventPayload {
	return {
		eventId: row.eventId,
		containerId: row.containerId,
		runId: row.runId ?? null,
		piSessionId: row.piSessionId ?? null,
		agentId: row.agentId ?? null,
		userId: row.userId ?? null,
		type: row.type,
		source: row.source,
		traceLevel: row.traceLevel,
		eventData: row.eventData,
		spanId: row.spanId ?? null,
		parentEventId: row.parentEventId ?? null,
		timestamp: row.timestamp,
	};
}

function sessionUpdatedAt(
	container: Pick<Container, "endedAt" | "startedAt" | "createdAt">,
	latestEventAt: string | null,
): string {
	return latestEventAt ?? container.endedAt ?? container.startedAt ?? container.createdAt;
}

function toDetail(rows: KernelTraceReadResult): KernelContainerTraceDetail {
	const container = toContainer(rows.rootContainer);
	const events = rows.events.map(toTraceEvent);

	return {
		session: {
			id: container.id,
			containerId: container.id,
			kind: container.kind,
			label: container.label,
			topic: metadataString(container.metadata, "topic") ?? container.label,
			status: container.status,
			createdAt: container.createdAt,
			updatedAt: sessionUpdatedAt(rows.rootContainer, rows.latestEventAt),
		},
		container,
		containers: rows.containers.map(toContainer),
		pi_sessions: rows.piSessions.map(toPiSession),
		agent_runs: rows.agentRuns.map(toAgentRun),
		events,
	};
}

export function createContainerReadService(
	opts: CreateContainerReadServiceOptions,
): KernelReadApiService {
	const { db, kernelId, beforeRead } = opts;

	// TODO(port:A-CALLBACK): getContainerTrace: convertible: no await or throw in try, no runner in reach, no returned Promise
	// TODO(port:A-CALLBACK): listSessionContainers: convertible: no await or throw in try, no runner in reach, no returned Promise
	// TODO(port:A-CALLBACK): getBlob: convertible: no await or throw in try, no runner in reach, no returned Promise
	// TODO(port:A-CALLBACK): getRunTurnContext: convertible: no await or throw in try, no runner in reach, no returned Promise
	return {
		async getContainerTrace(
			containerId: string,
			query: KernelTraceReadQuery = {},
		): Promise<KernelContainerTraceDetail | null> {
			await beforeRead?.();
			const rows = await getKernelTraceReadRows(db, containerId, {
				after: query.after,
				limit: query.limit,
			});
			return rows ? toDetail(rows) : null;
		},

		async listSessionContainers(
			query: KernelTraceReadQuery = {},
		): Promise<KernelSessionContainerList> {
			await beforeRead?.();
			const rows = await listSessionContainersWithStats(db, {
				kernelId,
				kind: query.kind,
				engine: query.engine,
				runId: query.runId,
				limit: query.limit ?? 100,
			});

			const traceSessions = rows.map(
				({ container, piSessionCount, eventCount, latestEventAt }) => ({
					id: container.id,
					containerId: container.id,
					kind: container.kind,
					label: container.label ?? container.id,
					topic:
						metadataString(
							container.metadata as Record<string, unknown> | null,
							"topic",
						) ?? container.label ?? null,
					status: container.status,
					phase: container.phase ?? null,
					createdAt: container.createdAt,
					updatedAt: sessionUpdatedAt(container, latestEventAt),
					piSessionCount,
					eventCount,
					latestEventAt,
					metadata: (container.metadata as Record<string, unknown> | null) ?? {},
					...traceTags(container),
				}),
			);
			traceSessions.sort((a, b) =>
				(b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""),
			);

			return { trace_sessions: traceSessions };
		},

		async getBlob(hash: string): Promise<KernelTraceBlobPayload | null> {
			await beforeRead?.();
			const row = await getTraceBlob(db, hash);
			if (!row) return null;
			return { data: row.data, mimeType: row.mimeType, byteLength: row.byteLength };
		},

		async getRunTurnContext(
			runId: string,
			turnNumber: number,
		): Promise<KernelRunTurnContext | null> {
			await beforeRead?.();

			const row = await getLatestRunTurnSnapshot(db, runId, turnNumber);
			if (!row) return null;
			const snapshot = row.eventData as PiRequestSnapshotData;

			const warnings: string[] = [];
			const decode = (bytes: Uint8Array): string =>
				new TextDecoder().decode(bytes);

			let systemPrompt: string | null = null;
			if (snapshot.system_prompt_blob_hash) {
				const blob = await getTraceBlob(db, snapshot.system_prompt_blob_hash);
				if (blob) {
					systemPrompt = decode(blob.data);
				} else {
					warnings.push(
						`missing system prompt blob ${snapshot.system_prompt_blob_hash}`,
					);
				}
			}

			// Tool roster: only ever attempted when the snapshot named a blob.
			// A snapshot without the field predates tool capture (or came from a
			// session that does not expose its roster) — `tools` stays absent and
			// no warning is raised, because nothing is missing.
			let tools: PiRequestSnapshotTool[] | undefined;
			if (typeof snapshot.tools_blob_hash === "string") {
				const blob = await getTraceBlob(db, snapshot.tools_blob_hash);
				if (!blob) {
					warnings.push(`missing tools blob ${snapshot.tools_blob_hash}`);
				} else {
					try {
						const parsed = JSON.parse(decode(blob.data)) as unknown;
						if (Array.isArray(parsed)) {
							tools = parsed as PiRequestSnapshotTool[];
						} else {
							warnings.push(
								`tools blob ${snapshot.tools_blob_hash} is not a JSON array`,
							);
						}
					} catch {
						warnings.push(
							`tools blob ${snapshot.tools_blob_hash} is not valid JSON`,
						);
					}
				}
			}

			const refs = [...snapshot.message_refs].sort((a, b) => a.index - b.index);
			const messages: unknown[] = [];
			for (const ref of refs) {
				const blob = await getTraceBlob(db, ref.blob_hash);
				if (!blob) {
					messages.push({ missing_blob: ref.blob_hash });
					warnings.push(`missing message blob ${ref.blob_hash} (index ${ref.index})`);
					continue;
				}
				try {
					messages.push(JSON.parse(decode(blob.data)));
				} catch {
					messages.push({ missing_blob: ref.blob_hash });
					warnings.push(
						`message blob ${ref.blob_hash} (index ${ref.index}) is not valid JSON`,
					);
				}
			}

			return {
				run_id: runId,
				turn_number: turnNumber,
				prompt_hash: snapshot.prompt_hash ?? null,
				system_prompt: systemPrompt,
				message_count: snapshot.message_count,
				messages,
				refs,
				totals: {
					text_chars: snapshot.total_text_chars,
					image_count: snapshot.total_image_count,
				},
				...(snapshot.sections ? { sections: snapshot.sections } : {}),
				// Omitted, never nulled or emptied: a reader must be able to tell
				// "no roster captured" from "captured a roster of zero tools".
				...(tools ? { tools } : {}),
				...(warnings.length > 0 ? { warnings } : {}),
			};
		},
	};
}
