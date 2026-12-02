// generated from src/_components/ResearchWorkspace/_components/RunHeader/index.tsx@83e477da4eb836aac2fec1d07aa804637920c7de695c9bd3d19cab17a8a857df
// Rules V-VIEW, V-ATTR, V-EVENT, V-CHILD and V-LIST. Do not edit: fix the rule instead.

import type { Html } from "@effect/ui/html"
import type { KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core"
import { traceStatusClass } from "@/shared/trace-ui"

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

export type RunHeaderProps = {
	agentCount: number;
	traceCount: number;
	selectedTrace: KernelTraceSessionSummary | null;
};

export const RunHeader = <M>(h: Html.H<M>, { agentCount, traceCount, selectedTrace }: RunHeaderProps) => {
  return (
		h.div.class("flex min-h-[var(--research-header-height)] items-center border-b border-border px-4").children(h.div.class("flex w-full items-center justify-between gap-3").children(h.div.class("min-w-0").children(h.h2.class("font-display text-reading font-bold leading-title text-ink").children("Research Run"), h.p.class("mt-1 text-ui-xs text-muted-foreground").children(viewChild(agentCount), " agents · ", viewChild(traceCount), " traces")), viewChild(selectedTrace && (
					h.span.class(`shrink-0 rounded border px-1.5 py-0.5 text-ui-2xs font-bold ${traceStatusClass(
							selectedTrace.status
						)}`).children(viewChild(selectedTrace.status))
				))))
	);
}
