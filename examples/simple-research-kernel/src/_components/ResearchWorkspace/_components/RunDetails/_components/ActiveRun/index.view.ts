// generated from src/_components/ResearchWorkspace/_components/RunDetails/_components/ActiveRun/index.tsx@69708432434f3a7f192dd1f7150079e1d09a6ed9bb44a23b6aba3311dd7a8132
// Rules V-VIEW, V-ATTR, V-EVENT, V-CHILD and V-LIST. Do not edit: fix the rule instead.

import type { Html } from "@effect/ui/html"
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

// A React aria-, data- or booleanish value: booleans render as "true" and "false".
const viewAria = (value: unknown): string | undefined => (value === null || value === undefined ? undefined : String(value))

export type ActiveRunProps = {
	activeRun: ResearchRunSummary;
	activeRunError: string | null;
};

export const ActiveRun = <M>(h: Html.H<M>, { activeRun, activeRunError }: ActiveRunProps) => {
  return (
		h.div.children(h.div.class("mb-2 text-ui-xs font-bold uppercase text-muted-foreground").children("Active Run"), h.div.class(`rounded border px-3.5 py-3.5 text-ui-lg ${
					activeRun.status === "error"
						? "border-destructive/40 bg-destructive/10 text-destructive"
						: "border-status-info-border bg-status-info-fill text-status-info"
				}`).children(h.div.class("flex items-center gap-2 font-bold").children(h.span.class(`h-1.5 w-1.5 rounded-full ${
							activeRun.status === "error" ? "bg-destructive" : "bg-status-info tk-pulse"
						}`).attr("aria-hidden", viewAria(true) as Html.Attributes["aria-hidden"]), h.span.children(viewChild(activeRun.status))), h.div.class("mt-1 line-clamp-3 text-ui-xs leading-[var(--ds-space-5)]").children(viewChild(activeRun.prompt)), viewChild(activeRunError && (
					h.div.class("mt-2 rounded border border-current/25 bg-background/45 px-2 py-1.5 text-ui-xs leading-[var(--ds-space-5)]").children(viewChild(activeRunError))
				))))
	);
}
