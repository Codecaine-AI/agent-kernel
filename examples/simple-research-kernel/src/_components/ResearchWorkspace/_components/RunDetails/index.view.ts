// generated from src/_components/ResearchWorkspace/_components/RunDetails/index.tsx@b2938f9b5ab4d49f5befcb8efe627d9d8f5ec545b5cbc25437a63bbf2ff359b3
// Rules V-VIEW, V-ATTR, V-EVENT, V-CHILD and V-LIST. Do not edit: fix the rule instead.

import type { Html } from "@effect/ui/html"
import type { KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core"
import type { ResearchHarnessInfo, ResearchRunSummary } from "@/shared/types"
import { ActiveRun } from "./_components/ActiveRun.view.ts"
import { RunArtifacts } from "./_components/RunArtifacts.view.ts"
import { RunTrace } from "./_components/RunTrace.view.ts"

// A React child as an Effect UI child: a number is text, a boolean renders nothing, and nested lists are flattened.
type ViewFlat<T> = T extends ReadonlyArray<infer U> ? ViewFlat<U> : T
type ViewChild<T> = T extends number ? string : T extends boolean ? undefined : T extends ReadonlyArray<infer U> ? Array<ViewFlat<ViewChild<U>>> : T
const viewChild = <T>(value: T): ViewChild<T> =>
  (Array.isArray(value)
    ? value.flat(Infinity).map(viewChild)
    : typeof value === "number"
    ? String(value)
    : typeof value === "boolean"
    ? undefined
    : value) as ViewChild<T>

export type RunDetailsProps<M> = {
	info: ResearchHarnessInfo | null;
	selectedTrace: KernelTraceSessionSummary | null;
	activeRun: ResearchRunSummary | null;
	activeRunError: string | null;
	canOpenTrace: boolean;
	onOpenTrace: () => M;
};

export const RunDetails = <M>(h: Html.H<M>, {
	info,
	selectedTrace,
	activeRun,
	activeRunError,
	canOpenTrace,
	onOpenTrace
}: RunDetailsProps<M>) => {
  const containerId = selectedTrace?.containerId ?? activeRun?.containerId;
  const scoutReportCount = containerId
		? info?.scoutReportCounts?.find((session) => session.containerId === containerId)?.count
		: info?.artifacts.scoutReports.length;
  return (
		h.div.class("min-h-0 flex-1 overflow-y-auto p-4").children(h.div.class("space-y-5").children(RunTrace(h, { selectedTrace: selectedTrace, activeRun: activeRun }), viewChild(activeRun && ActiveRun(h, { activeRun: activeRun, activeRunError: activeRunError })), RunArtifacts(h, { scoutReportCount: scoutReportCount, reportCount: info?.artifacts.reports.length ?? 0 }), h.button.attr("type", "button").on("click", onOpenTrace).disabled(Boolean(!canOpenTrace)).class("flex h-10 w-full items-center justify-center rounded border border-border px-3 text-ui-lg font-bold text-foreground transition-colors hover:border-accent hover:bg-muted/30 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-55").children("Open Detailed Trace")))
	);
}
