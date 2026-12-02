import type { Html } from "@effect/ui/html";

export type RunArtifactsArgs = {
	readonly scoutReportCount: number | undefined;
	readonly reportCount: number;
};

/** "Artifacts": the counts of scout reports and reports. */
export const RunArtifacts = <M>(h: Html.H<M>, { scoutReportCount, reportCount }: RunArtifactsArgs) =>
	h.div.children(
		h.div.class("mb-2 text-ui-xs font-bold uppercase text-muted-foreground").children("Artifacts"),
		h.div.class("grid grid-cols-2 gap-2 text-ui-lg").children(
			h.div.class("rounded border border-border bg-background/25 px-3.5 py-3").children(
				h.div.class("text-ui-lg font-bold").children(scoutReportCount === undefined ? "Unavailable" : String(scoutReportCount)),
				h.div.class("mt-0.5 text-ui-xs text-muted-foreground").children("scout reports")
			),
			h.div.class("rounded border border-border bg-background/25 px-3.5 py-3").children(
				h.div.class("text-ui-lg font-bold").children(String(reportCount)),
				h.div.class("mt-0.5 text-ui-xs text-muted-foreground").children("reports")
			)
		)
	);
