import type { Html } from "@effect/ui/html";

import { Icon } from "@/shared/_components/Icon";
import { isPlainClick } from "../../../../utils";
import type { NavItemConfig } from "../../types";

/**
 * One top-level nav row: a real link (a modifier click opens it in a new tab), and a plain
 * click sends `onNavigate(href)` in place of the page load. In the icon rail the label is
 * hidden, so the row carries a native tooltip.
 */
export const NavItem = <M>(h: Html.H<M>, item: NavItemConfig, collapsed: boolean, onNavigate: (href: string) => M) =>
	h.a
		.class("ds-nav-item")
		.attr("href", item.href)
		.attr("aria-current", item.current ? "page" : undefined)
		.attr("data-active", item.active && !item.current ? "true" : undefined)
		.attr("title", collapsed ? item.label : undefined)
		.on("click", (press) => (isPlainClick(press) ? onNavigate(item.href) : undefined), { preventDefault: true })
		.children(
			item.icon !== undefined && h.span.class("ds-nav-icon").attr("aria-hidden", "true").children(Icon(h, { name: item.icon })),
			h.span.class("ds-nav-label").children(item.label)
		);
