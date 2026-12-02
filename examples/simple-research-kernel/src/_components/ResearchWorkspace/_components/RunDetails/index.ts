import type { Html } from "@effect/ui/html";
import type { KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";

import type { ResearchHarnessInfo, ResearchRunSummary } from "@/shared/types";
import { ActiveRun } from "./_components/ActiveRun";
import { RunArtifacts } from "./_components/RunArtifacts";
import { RunTrace } from "./_components/RunTrace";

export type RunDetailsArgs<M> = {
	readonly info: ResearchHarnessInfo | null;
	readonly selectedTrace: KernelTraceSessionSummary | null;
	readonly activeRun: ResearchRunSummary | null;
	readonly activeRunError: string | null;
	readonly canOpenTrace: boolean;
	readonly onOpenTrace: M;
};

/** The scout report count of the run's session, or of the whole memory when no run is selected. */
const scoutReportCountOf = (
	info: ResearchHarnessInfo | null,
	selectedTrace: KernelTraceSessionSummary | null,
	activeRun: ResearchRunSummary | null
): number | undefined => {
	const containerId = selectedTrace?.containerId ?? activeRun?.containerId;
	return containerId
		? info?.scoutReportCounts?.find((session) => session.containerId === containerId)?.count
		: info?.artifacts.scoutReports.length;
};

/** The run column's scrolling body: the run's trace, the active run, the artifacts and Open Detailed Trace. */
export const RunDetails = <M>(h: Html.H<M>, { info, selectedTrace, activeRun, activeRunError, canOpenTrace, onOpenTrace }: RunDetailsArgs<M>) =>
	h.div.class("min-h-0 flex-1 overflow-y-auto p-4").children(
		h.div.class("space-y-5").children(
			RunTrace(h, { selectedTrace, activeRun }),
			activeRun !== null && ActiveRun(h, { activeRun, activeRunError }),
			RunArtifacts(h, { scoutReportCount: scoutReportCountOf(info, selectedTrace, activeRun), reportCount: info?.artifacts.reports.length ?? 0 }),
			h.button
				.attr("type", "button")
				.on("click", onOpenTrace)
				.disabled(!canOpenTrace)
				.class(
					"flex h-10 w-full items-center justify-center rounded border border-border px-3 text-ui-lg font-bold text-foreground transition-colors hover:border-accent hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-55"
				)
				.children("Open Detailed Trace")
		)
	);
