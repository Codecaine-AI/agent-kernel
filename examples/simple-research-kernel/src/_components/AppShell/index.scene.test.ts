import { Component } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { MoveInspectorFocus } from "./_components/Inspector";
import { resolveNav } from "./_components/Sidebar/utils";
import { AppShellEvents, AppShellNoDeps, StoreSidebarState } from "./index";

const sections = resolveNav(
	[
		{
			id: "workspaces",
			label: "Workspaces",
			items: [
				{ id: "research", label: "Research Run", href: "/research", icon: "research" },
				{ id: "trace", label: "Trace Viewer", href: "/traces", icon: "traces" }
			]
		}
	],
	"/traces"
);

const props = {
	appName: "Research Kernel",
	sections,
	title: "Trace Viewer",
	lane: "full" as const,
	storageKey: "simple-research-kernel.sidebar",
	initialCollapsed: false,
	shortcut: "Ctrl+\\",
	inspectorTitle: "Style",
	inspectorOpen: false
};
const Slots = (h: Html.H<never>) => ({
	actions: h.button.attr("type", "button").children("Style"),
	main: h.p("Body"),
	inspector: h.p("Panel")
});
const toggle = HtmlLocator.role("button", { name: "Toggle sidebar" });
const traces = HtmlLocator.role("link", { name: "Trace Viewer" });

describe("AppShell", () => {
	it.effect("draws the sidebar nav with the current page, the topbar, the main lane and the closed inspector", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppShellNoDeps, props, { slots: Slots });
			s.expectMount(MoveInspectorFocus({ open: false }))
				.expect(Locator.attr("data-sidebar", "expanded"))
				.toHaveAttributes({ class: "ds-shell", "data-inspector": "closed" })
				.expect(HtmlLocator.role("link", { name: "Skip to content" }))
				.toHaveAttributes({ href: "#ds-main", class: "ds-skip-link" })
				.expect(HtmlLocator.role("navigation", { name: "Workspaces" }))
				.toExist()
				.expect(traces)
				.toHaveAttributes({ href: "/traces", class: "ds-nav-item", "aria-current": "page", title: false })
				.expect(HtmlLocator.role("link", { name: "Research Run" }))
				.toHaveAttributes({ href: "/research", "aria-current": false })
				.expect(HtmlLocator.role("heading", { level: 1 }))
				.toHaveText("Trace Viewer")
				.expect(HtmlLocator.role("main"))
				.toHaveAttributes({ id: "ds-main", tabindex: "-1", "data-lane": "full" })
				.expect(Locator.inside(HtmlLocator.role("main"), Locator.tag("p")))
				.toHaveText("Body")
				.expect(HtmlLocator.role("complementary", { name: "Style" }))
				.toHaveAttributes({ id: "ds-inspector", class: "ds-inspector" })
				.expect(HtmlLocator.role("heading", { level: 2 }))
				.toHaveText("Style")
				.expect(HtmlLocator.role("button", { name: "Close Style" }))
				.toExist();
		})
	);

	it.effect("asks to navigate on a plain nav click, and leaves a modifier click to the browser", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppShellNoDeps, props, { slots: Slots });
			s.expectMount(MoveInspectorFocus({ open: false })).click(traces).emitted(AppShellEvents.RequestedNavigate({ href: "/traces" }));
			assert.isTrue(s.defaultPrevented);
			s.fire(traces, "click", { button: 0, meta: true, ctrl: false, shift: false, alt: false }).expectIgnored();
		})
	);

	it.effect("asks to close the inspector from its close button and from Escape, but not from an Escape that ends a composition", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppShellNoDeps, { ...props, inspectorOpen: true }, { slots: Slots });
			const inspector = HtmlLocator.role("complementary", { name: "Style" });
			s.expectMount(MoveInspectorFocus({ open: true }))
				.expect(Locator.attr("data-inspector", "open"))
				.toExist()
				.click(HtmlLocator.role("button", { name: "Close Style" }))
				.emitted(AppShellEvents.RequestedCloseInspector())
				.keydown(inspector, "Escape")
				.emitted(AppShellEvents.RequestedCloseInspector())
				.keydown(inspector, "Escape", { composing: true })
				.expectIgnored();
		})
	);

	it.effect("collapses to the icon rail on a click and on Mod+\\, and stores each choice", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppShellNoDeps, props, { slots: Slots });
			s.expectMount(MoveInspectorFocus({ open: false }))
				.expect(toggle)
				.toHaveAttributes({ "aria-expanded": "true", "aria-controls": "ds-sidebar", title: "Collapse sidebar (Ctrl+\\)" })
				.click(toggle)
				.expectExact(StoreSidebarState);
			assert.deepStrictEqual(s.current.pending[0]?.command.args, { key: "simple-research-kernel.sidebar", collapsed: true });
			s.resolve(StoreSidebarState, Component.noop)
				.expect(Locator.attr("data-sidebar", "collapsed"))
				.toExist()
				.expect(traces)
				.toHaveAttributes({ title: "Trace Viewer" })
				.fireDocument("keydown", { key: "\\", code: "Backslash", ctrl: true });
			assert.isTrue(s.defaultPrevented);
			assert.deepStrictEqual(s.current.pending[0]?.command.args, { key: "simple-research-kernel.sidebar", collapsed: false });
			s.resolve(StoreSidebarState, Component.noop)
				.expect(Locator.attr("data-sidebar", "expanded"))
				.toExist()
				.fireDocument("keydown", { key: "\\", code: "Backslash", ctrl: true, shift: true })
				.expectIgnored();
		})
	);
});
