import type { Html } from "@effect/ui/html";
import type { KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";

import { traceStatusClass } from "@/shared/trace-ui";

export type RunHeaderArgs = {
	readonly agentCount: number;
	readonly traceCount: number;
	readonly selectedTrace: KernelTraceSessionSummary | null;
};

/** The run column's header: the panel title, the catalog counts and the run's trace status. */
export const RunHeader = <M>(h: Html.H<M>, { agentCount, traceCount, selectedTrace }: RunHeaderArgs) =>
	h.div.class("flex min-h-[var(--research-header-height)] items-center border-b border-border px-4").children(
		h.div.class("flex w-full items-center justify-between gap-3").children(
			h.div.class("min-w-0").children(
				h.h2.class("font-display text-reading font-bold leading-title text-ink").children("Research Run"),
				h.p.class("mt-1 text-ui-xs text-muted-foreground").children(`${agentCount} agents · ${traceCount} traces`)
			),
			selectedTrace !== null &&
				h.span
					.class(`shrink-0 rounded border px-1.5 py-0.5 text-ui-2xs font-bold ${traceStatusClass(selectedTrace.status)}`)
					.children(selectedTrace.status)
		)
	);
