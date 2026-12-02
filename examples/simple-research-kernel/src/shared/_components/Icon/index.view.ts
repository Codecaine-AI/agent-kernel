// generated from src/shared/_components/Icon/index.tsx@d446ee9e2d9d087c2aeed625cd561dcaf4c9c8611f3531b98b0790ccbf7dd821
// Rules V-VIEW, V-ATTR, V-EVENT, V-CHILD and V-LIST. Do not edit: fix the rule instead.

import type { View } from "@effect/ui"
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

export type IconName = "research" | "traces" | "agents" | "moon";

export type IconProps = {
	name: IconName;
};

const glyphs = <M>(h: Html.H<M>): Record<IconName, View.Input<M>> => ({
	research: (
		[h.circle.attr("cx", "10.5").attr("cy", "10.5").attr("r", "6"), h.path.attr("d", "m15 15 5 5")]
	),
	traces: h.path.attr("d", "M3 12h4l3-7 4 14 3-7h4"),
	agents: (
		[h.rect.attr("x", "4.5").attr("y", "8").attr("width", "15").attr("height", "11").attr("rx", "3"), h.path.attr("d", "M12 8V5M10.5 16h3"), h.circle.attr("cx", "12").attr("cy", "4").attr("r", "1"), h.circle.attr("cx", "9.5").attr("cy", "13").attr("r", "1").attr("fill", "currentColor").attr("stroke", "none"), h.circle.attr("cx", "14.5").attr("cy", "13").attr("r", "1").attr("fill", "currentColor").attr("stroke", "none")]
	),
	moon: h.path.attr("d", "M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5Z")
})

export const Icon = <M>(h: Html.H<M>, { name }: IconProps) => {
  return (
		h.svg.attr("width", "24").attr("height", "24").attr("viewBox", "0 0 24 24").attr("fill", "none").attr("stroke", "currentColor").attr("stroke-width", "1.75").attr("stroke-linecap", "round").attr("stroke-linejoin", "round").attr("aria-hidden", "true").attr("focusable", "false").children(viewChild(glyphs(h)[name]))
	);
}
