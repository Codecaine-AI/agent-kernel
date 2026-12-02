// generated from src/_components/ResearchWorkspace/_components/RunDetails/_components/RunArtifacts/index.tsx@70ecaa6eb3029dbb4385152a4afa4de6e57d8d684f4ca9f983b64388828c657e
// Rules V-VIEW, V-ATTR, V-EVENT, V-CHILD and V-LIST. Do not edit: fix the rule instead.

import type { Html } from "@effect/ui/html"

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

export type RunArtifactsProps = {
	scoutReportCount: number | undefined;
	reportCount: number;
};

export const RunArtifacts = <M>(h: Html.H<M>, { scoutReportCount, reportCount }: RunArtifactsProps) => {
  return (
		h.div.children(h.div.class("mb-2 text-ui-xs font-bold uppercase text-muted-foreground").children("Artifacts"), h.div.class("grid grid-cols-2 gap-2 text-ui-lg").children(h.div.class("rounded border border-border bg-background/25 px-3.5 py-3").children(h.div.class("text-ui-lg font-bold").children(viewChild(scoutReportCount ?? "Unavailable")), h.div.class("mt-0.5 text-ui-xs text-muted-foreground").children("scout reports")), h.div.class("rounded border border-border bg-background/25 px-3.5 py-3").children(h.div.class("text-ui-lg font-bold").children(viewChild(reportCount)), h.div.class("mt-0.5 text-ui-xs text-muted-foreground").children("reports"))))
	);
}
