/**
 * The design-system app shell (guide/layout.md): the sidebar with its toggle and nav, the
 * topbar with the page title and actions, the main lane, and the inspector on the right. The
 * shell owns the sidebar state and its Mod+\ shortcut. main.ts reads the stored choice (else
 * the viewport: collapsed at 800px or less) and passes it as the seed. Only an explicit choice
 * is stored, so the viewport default stays live.
 *
 * Events (EVENT MAPPING RULE: the React prop -> the event):
 *
 *   | React                              | Event                       |
 *   |------------------------------------|-----------------------------|
 *   | linkComponent (a plain link click) | RequestedNavigate { href }  |
 *   | inspector.onClose                  | RequestedCloseInspector {}  |
 *
 * Slots: `actions` (the topbar buttons), `main` (the page) and `inspector` (the panel body).
 */
import { Command, Component, UiSchema } from "@effect/ui";
import { Html, HtmlSubscription } from "@effect/ui/html";
import { Effect, Schema } from "effect";

import { Inspector } from "./_components/Inspector";
import { Sidebar } from "./_components/Sidebar";
import { NavSection } from "./_components/Sidebar/types";
import { Topbar } from "./_components/Topbar";
import { isToggleShortcut } from "./utils";

/** Content measure of `.ds-main`. Absent: the default (`wide`). */
const Lane = Schema.Literals(["text", "code", "wide", "full"]);

const AppShellProps = Schema.Struct({
	appName: Schema.String,
	/** Nav config, usually passed through `resolveNav(sections, pathname)`. */
	sections: Schema.Array(NavSection),
	/** Page title: the topbar `h1`. */
	title: Schema.String,
	lane: Schema.optionalKey(Lane),
	/** localStorage key for the sidebar state. Use `<app>.sidebar`. */
	storageKey: Schema.String,
	/** The sidebar state on the first render: the stored choice, else the viewport. */
	initialCollapsed: Schema.Boolean,
	/** Toggle shortcut for the tooltip: ⌘\ or Ctrl+\. */
	shortcut: Schema.String,
	/** The inspector's title: its heading and accessible name. */
	inspectorTitle: Schema.String,
	/** Whether the inspector is open. The parent owns it. */
	inspectorOpen: Schema.Boolean
});
type AppShellProps = typeof AppShellProps.Type;

const AppShellModel = Schema.Struct({ collapsed: Schema.Boolean });

const AppShellMessage = UiSchema.TaggedEnum({
	ClickedToggleSidebar: {},
	PressedSidebarShortcut: {},
	ClickedNavLink: { href: Schema.String },
	ClickedCloseInspector: {},
	PressedEscapeInInspector: {}
});

export const AppShellEvents = UiSchema.TaggedEnum({
	RequestedNavigate: { href: Schema.String },
	RequestedCloseInspector: {}
});
export type AppShellEvents = typeof AppShellEvents.Type;

/** Stores the sidebar choice. Silent: with storage blocked the choice lasts until the page reloads. */
export class StoreSidebarState extends Command.Service<StoreSidebarState>()("research/StoreSidebarState", {
	args: { key: Schema.String, collapsed: Schema.Boolean }
}) {
	static readonly layer = this.toLayer(({ key, collapsed }) =>
		Effect.sync(() => {
			try {
				window.localStorage.setItem(key, collapsed ? "collapsed" : "expanded");
			} catch {
				// Blocked or full: the choice lasts until the page reloads.
			}
		})
	);
}

const AppShellDef = Html.component({
	name: "AppShell",
	props: AppShellProps,
	model: AppShellModel,
	message: AppShellMessage,
	events: AppShellEvents,
	slots: ["actions", "main", "inspector"]
});

const toggled = ($: { readonly model: { readonly collapsed: boolean }; readonly props: { readonly storageKey: string } }) =>
	StoreSidebarState.make({ key: $.props.storageKey, collapsed: !$.model.collapsed });

const toClickedNavLink = (href: string) => AppShellMessage.ClickedNavLink({ href });

export const AppShellNoDeps = AppShellDef.make({
	init: ($) => ({ collapsed: $.props.initialCollapsed }),
	update: {
		ClickedToggleSidebar: ($) => $.evolve({ collapsed: !$.model.collapsed }).run(toggled($)),
		PressedSidebarShortcut: ($) => $.evolve({ collapsed: !$.model.collapsed }).run(toggled($)),
		ClickedNavLink: ($, { href }) => $.emit(AppShellEvents.RequestedNavigate({ href })),
		ClickedCloseInspector: ($) => $.emit(AppShellEvents.RequestedCloseInspector()),
		PressedEscapeInInspector: ($) => $.emit(AppShellEvents.RequestedCloseInspector())
	},
	subscriptions: () => [
		HtmlSubscription.onDocument(
			"keydown",
			(key) =>
				!key.defaultPrevented &&
				!key.repeat &&
				isToggleShortcut({ key: key.key, code: key.code, metaKey: key.meta, ctrlKey: key.ctrl, altKey: key.alt, shiftKey: key.shift })
					? AppShellMessage.PressedSidebarShortcut()
					: undefined,
			{ preventDefault: true }
		)
	],
	view: (h, model) =>
		h.div
			.class("ds-shell")
			.attr("data-sidebar", model.collapsed ? "collapsed" : "expanded")
			.attr("data-inspector", h.props.inspectorOpen ? "open" : "closed")
			.children(
				h.a.class("ds-skip-link").attr("href", "#ds-main").children("Skip to content"),
				Sidebar(h, {
					id: "ds-sidebar",
					appName: h.props.appName,
					sections: h.props.sections,
					collapsed: model.collapsed,
					onToggle: AppShellMessage.ClickedToggleSidebar(),
					shortcut: h.props.shortcut,
					onNavigate: toClickedNavLink
				}),
				h.div.class("ds-workspace").children(
					Topbar(h, { title: h.props.title, actions: [h.slots.actions] }),
					h.main.class("ds-main").id("ds-main").attr("tabindex", "-1").attr("data-lane", h.props.lane).children(h.slots.main)
				),
				Inspector(h, {
					id: "ds-inspector",
					title: h.props.inspectorTitle,
					open: h.props.inspectorOpen,
					onClose: AppShellMessage.ClickedCloseInspector(),
					onEscape: AppShellMessage.PressedEscapeInInspector(),
					children: [h.slots.inspector]
				})
			)
});

export const AppShell = AppShellNoDeps.pipe(Component.provide(StoreSidebarState.layer));
