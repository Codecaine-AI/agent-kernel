import type { Html } from "@effect/ui/html";
import { KernelTraceViewer, type KernelTraceViewerProps, type TraceIconSettings } from "@codecaine-ai/agent-kernel-viewer-shell/effect";

import { KERNEL_TRACE_API_BASE } from "@/shared/api";

export type LiveTraceArgs = {
	readonly loading: boolean;
	readonly hasActiveRun: boolean;
	readonly hasActiveDetail: boolean;
	readonly spans: KernelTraceViewerProps["spans"];
	readonly traceIcons: TraceIconSettings;
};

const Notice = <M>(h: Html.H<M>, text: string) =>
	h.div.class("flex h-full items-center justify-center text-ui-lg text-muted-foreground").children(text);

/** The live trace beside the run column, or the state that stands in for it. */
export const LiveTrace = <M>(h: Html.H<M>, { loading, hasActiveRun, hasActiveDetail, spans, traceIcons }: LiveTraceArgs) =>
	h.div.class("min-h-0 overflow-hidden").children(
		loading && hasActiveRun && !hasActiveDetail
			? Notice(h, "Loading live trace...")
			: !hasActiveRun
				? Notice(h, "Start a research run.")
				: !hasActiveDetail
					? Notice(h, "Waiting for live trace...")
					: KernelTraceViewer(h, {
							props: {
								className: "flex h-full flex-col",
								spans,
								initialTraceLevel: 3,
								apiBase: KERNEL_TRACE_API_BASE,
								iconSide: traceIcons.side,
								iconStyle: traceIcons.style
							}
						})
	);
