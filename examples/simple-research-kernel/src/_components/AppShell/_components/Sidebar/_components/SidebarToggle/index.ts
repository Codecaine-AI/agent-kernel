import type { Html } from "@effect/ui/html";

/** The sidebar's collapse button, with the Mod+\ shortcut in its tooltip. */
export const SidebarToggle = <M>(
	h: Html.H<M>,
	options: {
		readonly collapsed: boolean;
		/** Id of the sidebar this button collapses. */
		readonly controls: string;
		/** Shortcut text for the tooltip: ⌘\ or Ctrl+\. */
		readonly shortcut: string;
		readonly onToggle: M;
	}
) =>
	h.button
		.class("ds-shell-icon-button ds-sidebar-toggle")
		.attrs({
			type: "button",
			"aria-label": "Toggle sidebar",
			"aria-expanded": options.collapsed ? "false" : "true",
			"aria-controls": options.controls,
			"aria-keyshortcuts": "Meta+\\ Control+\\",
			title: `${options.collapsed ? "Expand" : "Collapse"} sidebar (${options.shortcut})`
		})
		.on("click", options.onToggle)
		.children(
			h.svg
				.attrs({
					viewBox: "0 0 24 24",
					fill: "none",
					stroke: "currentColor",
					"stroke-width": "1.75",
					"stroke-linecap": "round",
					"stroke-linejoin": "round",
					"aria-hidden": "true"
				})
				.children(
					h.rect.attrs({ x: "3", y: "3", width: "18", height: "18", rx: "2" }),
					h.path.attr("d", "M9 3v18"),
					h.path.class("ds-sidebar-toggle-arrow").attr("d", "m16 9-3 3 3 3")
				)
		);
