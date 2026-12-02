import type { Html } from "@effect/ui/html";

import { NavItem } from "./_components/NavItem";
import { SidebarToggle } from "./_components/SidebarToggle";
import { SubNav } from "./_components/SubNav";
import type { NavSection } from "./types";

/** The shell's sidebar: the app name and its toggle, then one `<nav>` per section. */
export const Sidebar = <M>(
	h: Html.H<M>,
	options: {
		readonly id: string;
		readonly appName: string;
		readonly sections: ReadonlyArray<NavSection>;
		readonly collapsed: boolean;
		readonly onToggle: M;
		/** Toggle shortcut for the tooltip: ⌘\ or Ctrl+\. */
		readonly shortcut: string;
		/** A plain click on a nav link: the link's href. */
		readonly onNavigate: (href: string) => M;
	}
) =>
	h.aside
		.class("ds-sidebar")
		.id(options.id)
		.attr("aria-label", "Sidebar")
		.children(
			h.div.class("ds-sidebar-header").children(
				h.span.class("ds-sidebar-title").children(options.appName),
				SidebarToggle(h, { collapsed: options.collapsed, controls: options.id, shortcut: options.shortcut, onToggle: options.onToggle })
			),
			h.div.class("ds-sidebar-body").children(
				...options.sections.map((section) => {
					const headingId = `${options.id}-heading-${section.id}`;
					return h.nav
						.key(section.id)
						.class("ds-nav")
						.attr("data-placement", section.placement === "end" ? "end" : undefined)
						.attr("aria-label", section.showHeading ? undefined : section.label)
						.attr("aria-labelledby", section.showHeading ? headingId : undefined)
						.children(
							section.showHeading === true && h.p.class("ds-nav-heading").id(headingId).children(section.label),
							...section.items.flatMap((item) => [
								NavItem(h, item, options.collapsed, options.onNavigate).key(item.id),
								item.children !== undefined &&
									item.children.length > 0 &&
									(item.current || item.active) &&
									SubNav(h, item.label, item.children, options.onNavigate),
								item.dividerAfter === true && h.hr.class("ds-sidebar-divider")
							])
						);
				})
			)
		);
