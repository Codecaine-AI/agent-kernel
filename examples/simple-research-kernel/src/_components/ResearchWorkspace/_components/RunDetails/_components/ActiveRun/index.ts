import type { Html } from "@effect/ui/html";

import type { ResearchRunSummary } from "@/shared/types";

export type ActiveRunArgs = {
	readonly activeRun: ResearchRunSummary;
	readonly activeRunError: string | null;
};

/** "Active Run": the run's status with a live pulse, its prompt and its error. */
export const ActiveRun = <M>(h: Html.H<M>, { activeRun, activeRunError }: ActiveRunArgs) =>
	h.div.children(
		h.div.class("mb-2 text-ui-xs font-bold uppercase text-muted-foreground").children("Active Run"),
		h.div
			.class(
				`rounded border px-3.5 py-3.5 text-ui-lg ${
					activeRun.status === "error"
						? "border-destructive/40 bg-destructive/10 text-destructive"
						: "border-status-info-border bg-status-info-fill text-status-info"
				}`
			)
			.children(
				h.div.class("flex items-center gap-2 font-bold").children(
					h.span
						.class(`h-1.5 w-1.5 rounded-full ${activeRun.status === "error" ? "bg-destructive" : "bg-status-info tk-pulse"}`)
						.attr("aria-hidden", "true"),
					h.span.children(activeRun.status)
				),
				h.div.class("mt-1 line-clamp-3 text-ui-xs leading-[var(--ds-space-5)]").children(activeRun.prompt),
				activeRunError !== null &&
					activeRunError !== "" &&
					h.div
						.class("mt-2 rounded border border-current/25 bg-background/45 px-2 py-1.5 text-ui-xs leading-[var(--ds-space-5)]")
						.children(activeRunError)
			)
	);
