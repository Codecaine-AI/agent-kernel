/**
 * The research app's reads and writes against its API server (/api) and the kernel trace read
 * API (/kernel), as Effects. Each fails with a ResearchApiError whose message is the text the
 * app shows in its error banner: the status line of a failed response, or the network error.
 */
import {
	KERNEL_TRACE_READ_PATHS,
	type KernelTraceSessionDetail,
	type KernelTraceSessionSummary
} from "@codecaine-ai/agent-kernel-viewer-core";
import { Data, Effect } from "effect";

import type { ResearchHarnessInfo, ResearchRunSummary } from "./types";

/**
 * Base URL handed to KernelTraceViewer so the detail-panel renderers can fetch
 * content-addressed payloads — snapshot blobs and the per-turn request context
 * behind the three-section turn view.
 *
 * "" is same-origin: the renderers gate on `apiBase === null`, so an empty
 * prefix stays online and yields relative "/kernel/…" URLs. Vite proxies
 * /kernel to the API server in dev, and prod serves both together, so
 * same-origin is right in both — and it needs no `window` at import time.
 */
export const KERNEL_TRACE_API_BASE = "";

/** A read or write of the research API failed. `message` is the banner text. */
class ResearchApiError extends Data.TaggedError("ResearchApiError")<{ readonly message: string }> {}

export type ResearchKernelState = {
	detail: KernelTraceSessionDetail | null;
	info: ResearchHarnessInfo;
	selectedTraceSessionId: string | null;
	traceSessions: KernelTraceSessionSummary[];
};

export type StartResearchRunResponse = {
	ok: boolean;
	run: ResearchRunSummary;
	trace: KernelTraceSessionSummary | null;
};

export type DeleteTraceSessionResponse = {
	ok: boolean;
	containerIds: string[];
	piSessionIds: string[];
	deleted: {
		traceEvents: number;
		agentRuns: number;
		piAgentSessions: number;
		containers: number;
	};
};

export type FetchResearchKernelStateOptions = {
	selectActiveRunTrace?: boolean;
	selectFallbackTrace?: boolean;
};

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** One request. A network failure fails with its own message. */
const request = (url: string, init?: RequestInit) =>
	Effect.tryPromise({
		try: (signal) => fetch(url, { ...init, signal }),
		catch: (cause) => new ResearchApiError({ message: messageOf(cause) })
	});

/** A response's JSON body, as the API's type (the API is this app's own server). */
const bodyOf = <A>(response: Response) =>
	Effect.tryPromise({
		try: () => response.json() as Promise<A>,
		catch: (cause) => new ResearchApiError({ message: messageOf(cause) })
	});

/** The body of an ok response; any other status fails with `<what> failed: <status>`. */
const okBody = <A>(response: Response, what: string) =>
	response.ok ? bodyOf<A>(response) : Effect.fail(new ResearchApiError({ message: `${what} failed: ${response.status}` }));

function fallbackTraceId(sessions: ReadonlyArray<KernelTraceSessionSummary>): string | null {
	const trace = sessions[0] ?? null;
	return trace?.id ?? trace?.containerId ?? null;
}

const fetchTraceSessionDetail = (traceSessionId: string) =>
	request(KERNEL_TRACE_READ_PATHS.traceSessionDetail(traceSessionId)).pipe(
		Effect.flatMap((response) => okBody<KernelTraceSessionDetail>(response, "Trace read"))
	);

export const startResearchRun = (prompt: string) =>
	request("/api/run", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ prompt })
	}).pipe(Effect.flatMap((response) => okBody<StartResearchRunResponse>(response, "Research run")));

export const deleteTraceSession = (traceSessionId: string) =>
	request(`/api/traces/${encodeURIComponent(traceSessionId)}`, { method: "DELETE" }).pipe(
		Effect.flatMap((response) => {
			if (response.ok) return bodyOf<DeleteTraceSessionResponse>(response);
			const message = `Trace delete failed: ${response.status}`;
			// Keep the status-only error if the response is not JSON.
			return bodyOf<{ error?: unknown }>(response).pipe(
				Effect.map((payload) => (typeof payload.error === "string" ? `${message}: ${payload.error}` : message)),
				Effect.orElseSucceed(() => message),
				Effect.flatMap((text) => Effect.fail(new ResearchApiError({ message: text })))
			);
		})
	);

/**
 * The trace list, the harness info and the selected trace's detail. The selection is the
 * given trace, else (by option) the first active run's, else (by option) the first trace. A
 * given trace that fails to read falls back to the first trace.
 */
export const fetchResearchKernelState = (traceSessionId: string | null = null, options: FetchResearchKernelStateOptions = {}) =>
	Effect.gen(function* () {
		const [traceSessions, info] = yield* Effect.all([request(KERNEL_TRACE_READ_PATHS.listTraceSessions), request("/api/research")], {
			concurrency: 2
		});
		const list = yield* okBody<{ trace_sessions: KernelTraceSessionSummary[] }>(traceSessions, "Trace list");
		const researchInfo = yield* okBody<ResearchHarnessInfo>(info, "Research read");
		const sessions = list.trace_sessions;
		const activeRunTraceId = researchInfo.activeRuns[0]?.containerId ?? null;
		const selectedTraceSessionId =
			traceSessionId ??
			(options.selectActiveRunTrace ? activeRunTraceId : null) ??
			(options.selectFallbackTrace ? fallbackTraceId(sessions) : null);
		const fallbackId = fallbackTraceId(sessions);
		const detail: KernelTraceSessionDetail | null =
			selectedTraceSessionId === null
				? null
				: yield* fetchTraceSessionDetail(selectedTraceSessionId).pipe(
						Effect.catch((error) =>
							!traceSessionId || !fallbackId || fallbackId === selectedTraceSessionId ? Effect.fail(error) : fetchTraceSessionDetail(fallbackId)
						)
					);
		return {
			detail,
			info: researchInfo,
			selectedTraceSessionId: detail?.session.id ?? selectedTraceSessionId ?? null,
			traceSessions: sessions
		} satisfies ResearchKernelState;
	});
