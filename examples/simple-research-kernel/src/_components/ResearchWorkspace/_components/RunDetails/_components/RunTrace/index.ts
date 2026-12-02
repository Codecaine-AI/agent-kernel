import type { Html } from "@effect/ui/html";
import type { KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";

import { formatTraceDate } from "@/shared/trace-ui";
import type { ResearchRunSummary } from "@/shared/types";

export type RunTraceArgs = {
	readonly selectedTrace: KernelTraceSessionSummary | null;
	readonly activeRun: ResearchRunSummary | null;
};

/** "Research Trace": the run's trace card, a starting notice, or the empty state. */
export const RunTrace = <M>(h: Html.H<M>, { selectedTrace, activeRun }: RunTraceArgs) =>
	h.div.children(
		h.div.class("mb-2 text-ui-xs font-bold uppercase text-muted-foreground").children("Research Trace"),
		selectedTrace !== null
			? h.div.class("rounded border border-border bg-background/25 px-3.5 py-3.5").children(
					h.div.class("line-clamp-2 text-ui-lg font-bold leading-[var(--ds-space-5)]").children(selectedTrace.label),
					h.div
						.class("mt-1 line-clamp-2 text-ui-xs leading-[var(--ds-space-5)] text-muted-foreground")
						.children(selectedTrace.topic ?? selectedTrace.containerId),
					h.div.class("mt-3 flex flex-wrap gap-x-3 gap-y-1 text-ui-xs text-muted-foreground").children(
						h.span.children(`${selectedTrace.piSessionCount} sessions`),
						h.span.children(`${selectedTrace.eventCount} events`),
						h.span.children(formatTraceDate(selectedTrace.latestEventAt ?? selectedTrace.updatedAt))
					)
				)
			: activeRun !== null
				? h.div.class("rounded border border-status-info-border bg-status-info-fill px-3.5 py-3.5 text-ui-lg text-status-info").children(
						h.div.class("font-bold").children("Starting trace..."),
						h.div.class("mt-1 line-clamp-2 text-ui-xs leading-[var(--ds-space-5)]").children(activeRun.prompt)
					)
				: h.div
						.class("rounded border border-border bg-background/25 px-3.5 py-3.5 text-ui-lg text-muted-foreground")
						.children("No research run in progress.")
	);
