import type { Html } from "@effect/ui/html";
import type { KernelTraceSessionDetail, KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";
import type { KernelTraceViewerProps, TraceIconSettings } from "@codecaine-ai/agent-kernel-viewer-shell/effect";

import type { ResearchHarnessInfo, ResearchRunSummary } from "@/shared/types";
import "./styles.css";
import { LiveTrace } from "./_components/LiveTrace";
import { RunDetails } from "./_components/RunDetails";
import { RunForm } from "./_components/RunForm";
import { RunHeader } from "./_components/RunHeader";
import { runErrorFromDetail } from "./utils";

export type ResearchWorkspaceArgs<M> = {
	readonly detail: KernelTraceSessionDetail | null;
	readonly info: ResearchHarnessInfo | null;
	readonly spans: KernelTraceViewerProps["spans"];
	readonly traceSessions: ReadonlyArray<KernelTraceSessionSummary>;
	readonly selectedTraceSessionId: string | null;
	readonly currentResearchRun: ResearchRunSummary | null;
	readonly loading: boolean;
	readonly startingRun: boolean;
	readonly onStartRun: (prompt: string) => M;
	readonly onOpenTrace: M;
	readonly traceIcons: TraceIconSettings;
};

/** What the run column shows: the run, its trace, its detail (when the loaded detail is the run's) and its error. */
interface ResearchRunView {
	readonly activeRun: ResearchRunSummary | null;
	readonly selectedTrace: KernelTraceSessionSummary | null;
	readonly activeDetail: KernelTraceSessionDetail | null;
	readonly activeRunError: string | null;
}

const researchRunView = (args: {
	readonly detail: KernelTraceSessionDetail | null;
	readonly info: ResearchHarnessInfo | null;
	readonly traceSessions: ReadonlyArray<KernelTraceSessionSummary>;
	readonly selectedTraceSessionId: string | null;
	readonly currentResearchRun: ResearchRunSummary | null;
}): ResearchRunView => {
	const { detail, info, traceSessions, selectedTraceSessionId, currentResearchRun } = args;
	const activeRun =
		currentResearchRun ??
		(info?.activeRuns.length
			? (info.activeRuns.find((run) => run.containerId === selectedTraceSessionId || run.containerId === detail?.session.id) ??
				info.activeRuns[0] ??
				null)
			: null);
	const selectedTrace = activeRun === null ? null : (traceSessions.find((trace) => trace.containerId === activeRun.containerId) ?? null);
	const activeDetail =
		activeRun === null || detail === null
			? null
			: detail.session.id === activeRun.containerId || detail.container?.id === activeRun.containerId
				? detail
				: null;
	const activeRunError = activeRun?.error ? activeRun.error : activeDetail === null ? null : runErrorFromDetail(activeDetail);
	return { activeRun, selectedTrace, activeDetail, activeRunError };
};

/** The research page: the run column (header, prompt form, run details) beside the live trace. */
export const ResearchWorkspace = <M>(h: Html.H<M>, args: ResearchWorkspaceArgs<M>) => {
	const { info, traceSessions, loading, startingRun, onStartRun, onOpenTrace, spans, traceIcons } = args;
	const { activeRun, selectedTrace, activeDetail, activeRunError } = researchRunView(args);
	return h.section
		.class(
			"research-run-grid grid h-[var(--research-workspace-height)] min-h-[var(--research-workspace-min-height)] min-w-0 overflow-hidden rounded border border-border bg-card"
		)
		.children(
			h.aside.class("flex min-h-0 min-w-0 flex-col border-b border-border xl:border-b-0 xl:border-r").children(
				RunHeader(h, { agentCount: info?.agents.length ?? 0, traceCount: traceSessions.length, selectedTrace }),
				RunForm(h, { props: { startingRun }, onEmit: (event) => onStartRun(event.prompt) }),
				RunDetails(h, { info, selectedTrace, activeRun, activeRunError, canOpenTrace: activeDetail !== null, onOpenTrace })
			),
			LiveTrace(h, { loading, hasActiveRun: activeRun !== null, hasActiveDetail: activeDetail !== null, spans, traceIcons })
		);
};
