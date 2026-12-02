import type { Html } from "@effect/ui/html";

import { Icon } from "@/shared/_components/Icon";

/** The topbar's theme toggle. The theme is the style engine's setting; the parent writes it. */
export const ThemeToggle = <M>(h: Html.H<M>, { dark, onToggle }: { readonly dark: boolean; readonly onToggle: M }) =>
	h.button
		.attrs({ type: "button", "aria-label": "Dark theme", "aria-pressed": dark ? "true" : "false", title: "Dark theme" })
		.class("ds-shell-icon-button")
		.on("click", onToggle)
		.children(Icon(h, { name: "moon" }));
