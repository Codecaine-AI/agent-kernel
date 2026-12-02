// generated from src/_components/ResearchWorkspace/_components/RunDetails/_components/RunTrace/index.tsx@12805ecb06168dfed24dabe721a23a8e60770eca87ae5c84ad807ce5e0fefd4c
// Rules V-VIEW, V-ATTR, V-EVENT, V-CHILD and V-LIST. Do not edit: fix the rule instead.

import type { Html } from "@effect/ui/html"
import type { KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core"
import { formatTraceDate } from "@/shared/trace-ui"
import type { ResearchRunSummary } from "@/shared/types"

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

export type RunTraceProps = {
	selectedTrace: KernelTraceSessionSummary | null;
	activeRun: ResearchRunSummary | null;
};

export const RunTrace = <M>(h: Html.H<M>, { selectedTrace, activeRun }: RunTraceProps) => {
  return (
		h.div.children(h.div.class("mb-2 text-ui-xs font-bold uppercase text-muted-foreground").children("Research Trace"), viewChild(selectedTrace ? (
				h.div.class("rounded border border-border bg-background/25 px-3.5 py-3.5").children(h.div.class("line-clamp-2 text-ui-lg font-bold leading-[var(--ds-space-5)]").children(viewChild(selectedTrace.label)), h.div.class("mt-1 line-clamp-2 text-ui-xs leading-[var(--ds-space-5)] text-muted-foreground").children(viewChild(selectedTrace.topic ?? selectedTrace.containerId)), h.div.class("mt-3 flex flex-wrap gap-x-3 gap-y-1 text-ui-xs text-muted-foreground").children(h.span.children(viewChild(selectedTrace.piSessionCount), " sessions"), h.span.children(viewChild(selectedTrace.eventCount), " events"), h.span.children(viewChild(formatTraceDate(selectedTrace.latestEventAt ?? selectedTrace.updatedAt)))))
			) : activeRun ? (
				h.div.class("rounded border border-status-info-border bg-status-info-fill px-3.5 py-3.5 text-ui-lg text-status-info").children(h.div.class("font-bold").children("Starting trace..."), h.div.class("mt-1 line-clamp-2 text-ui-xs leading-[var(--ds-space-5)]").children(viewChild(activeRun.prompt)))
			) : (
				h.div.class("rounded border border-border bg-background/25 px-3.5 py-3.5 text-ui-lg text-muted-foreground").children("No research run in progress.")
			)))
	);
}
