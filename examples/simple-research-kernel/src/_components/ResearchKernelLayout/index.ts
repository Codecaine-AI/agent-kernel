/**
 * The design-system app shell (guide/layout.md) around the three workspaces, inside the
 * viewer-shell style engine's root.
 *
 * - The engine root wraps the whole shell, as the old <main> did: its knobs (inline vars)
 *   and effects (soften, bevel, grain overlay) reach the sidebar, topbar and inspector too.
 *   styles.css maps its Layout knobs onto the shell's layout tokens.
 * - The style rail is the shell's inspector: the Style button opens it, it keeps the stored
 *   open state and `?style=open` (main.ts reads both), and its width is the shell's token
 *   until the user drags it.
 * - The theme lives in the engine's settings (one source of truth); the topbar toggle and
 *   the inspector's Theme tab both write it. The head writes it to `data-theme` on <html>,
 *   and the page's nav label to the document title.
 *
 * Events (EVENT MAPPING RULE: the React prop -> the event):
 *
 *   | React                        | Event                              |
 *   |------------------------------|------------------------------------|
 *   | onWorkspaceChange(workspace) | RequestedWorkspace { workspace }   |
 *   | onStyleSettingsChange(patch) | RequestedStyleSettings { patch }   |
 *
 * Slot: `main`, the active workspace.
 */
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html, HtmlCommand, HtmlHead } from "@effect/ui/html";
import {
	StyleOverlay,
	StyleSettingsPatchSchema,
	StyleSettingsSchema,
	styleEffectClass
} from "@codecaine-ai/agent-kernel-viewer-shell/effect";
import { Effect, Layer, Schema } from "effect";

import { AppShell } from "../AppShell";
import { resolveNav } from "../AppShell/_components/Sidebar/utils";
import type { NavSection } from "../AppShell/_components/Sidebar/types";
import { researchStyleVars } from "@/shared/style-settings";
import { WorkspaceIdSchema, type WorkspaceId } from "@/shared/types";
import { pathnameForWorkspace, workspaceFromPathname } from "../../workspace-paths";
import "./styles.css";
import { StyleToggle, StyleButton } from "./_components/StyleToggle";
import { ThemeToggle } from "./_components/ThemeToggle";
import { StylePanel, type InspectorResize } from "./_components/StylePanel";
import { saveStyleRailCollapsed, saveStyleRailWidth } from "./style-rail-state";

/** The topbar h1 and the document title: the page's nav label. */
const PAGE_TITLES: Record<WorkspaceId, string> = {
	research: "Research Run",
	trace: "Trace Viewer",
	agents: "Agent Viewer"
};

/** The localStorage key of the sidebar state. main.ts reads it, and the shell writes it. */
export const SIDEBAR_STORAGE_KEY = "simple-research-kernel.sidebar";

const NAV_SECTIONS: NavSection[] = [
	{
		id: "workspaces",
		label: "Workspaces",
		items: [
			{ id: "research", label: PAGE_TITLES.research, href: pathnameForWorkspace("research"), icon: "research" },
			{ id: "trace", label: PAGE_TITLES.trace, href: pathnameForWorkspace("trace"), icon: "traces" },
			{ id: "agents", label: PAGE_TITLES.agents, href: pathnameForWorkspace("agents"), icon: "agents" }
		]
	}
];

/** The nav marked for each workspace, built once: the shell's props keep their identity across renders. */
const NAV_BY_WORKSPACE: Record<WorkspaceId, NavSection[]> = {
	research: resolveNav(NAV_SECTIONS, pathnameForWorkspace("research")),
	trace: resolveNav(NAV_SECTIONS, pathnameForWorkspace("trace")),
	agents: resolveNav(NAV_SECTIONS, pathnameForWorkspace("agents"))
};

const ResearchKernelLayoutProps = Schema.Struct({
	activeWorkspace: WorkspaceIdSchema,
	styleSettings: StyleSettingsSchema,
	/** The inspector on the first render: the stored rail state, or `?style=open`. */
	initialStyleOpen: Schema.Boolean,
	/** The width the user dragged the inspector to, or null: the shell's width token applies. */
	initialStyleRailWidth: Schema.NullOr(Schema.Number),
	/** The sidebar on the first render: the stored choice, else the viewport. */
	initialCollapsed: Schema.Boolean,
	/** Shortcut text for the sidebar button's tooltip: ⌘\ or Ctrl+\. */
	shortcut: Schema.String
});
type ResearchKernelLayoutProps = typeof ResearchKernelLayoutProps.Type;

const ResearchKernelLayoutModel = Schema.Struct({
	styleOpen: Schema.Boolean,
	styleRailWidth: Schema.NullOr(Schema.Number),
	/** A drag of the inspector's edge is under way. */
	styleRailResizing: Schema.Boolean,
	/** The width this drag reached, saved when it ends. */
	draggedWidth: Schema.NullOr(Schema.Number)
});

const ResearchKernelLayoutMessage = UiSchema.TaggedEnum({
	ClickedStyleToggle: {},
	ClickedThemeToggle: {},
	RequestedNavigateShell: { href: Schema.String },
	RequestedCloseShellInspector: {},
	RequestedStylePanelSettings: { patch: StyleSettingsPatchSchema },
	StartedInspectorResize: {},
	MovedInspectorResize: { width: Schema.Number },
	EndedInspectorResize: {}
});
type ResearchKernelLayoutMessage = typeof ResearchKernelLayoutMessage.Type;

export const ResearchKernelLayoutEvents = UiSchema.TaggedEnum({
	RequestedWorkspace: { workspace: WorkspaceIdSchema },
	RequestedStyleSettings: { patch: StyleSettingsPatchSchema }
});
export type ResearchKernelLayoutEvents = typeof ResearchKernelLayoutEvents.Type;

/** Stores the inspector's open state under the style engine's rail key. */
export class StoreStyleRailCollapsed extends Command.Service<StoreStyleRailCollapsed>()("research/StoreStyleRailCollapsed", {
	args: { collapsed: Schema.Boolean }
}) {
	static readonly layer = this.toLayer(({ collapsed }) => Effect.sync(() => saveStyleRailCollapsed(collapsed)));
}

/** Stores the width the user dragged the inspector to. */
export class StoreStyleRailWidth extends Command.Service<StoreStyleRailWidth>()("research/StoreStyleRailWidth", {
	args: { width: Schema.Number }
}) {
	static readonly layer = this.toLayer(({ width }) => Effect.sync(() => saveStyleRailWidth(width)));
}

const ResearchKernelLayoutDef = Html.component({
	name: "ResearchKernelLayout",
	props: ResearchKernelLayoutProps,
	model: ResearchKernelLayoutModel,
	message: ResearchKernelLayoutMessage,
	events: ResearchKernelLayoutEvents,
	slots: ["main"]
});

/** Every close path (the inspector's close button, Escape inside it, the Style button) returns focus to Style. */
const focusStyleButton = HtmlCommand.Focus.make({ ref: StyleButton, options: { preventScroll: true } }).pipe(Command.asNoop);

const toResize = (step: InspectorResize): ResearchKernelLayoutMessage =>
	step._tag === "Started"
		? ResearchKernelLayoutMessage.StartedInspectorResize()
		: step._tag === "Moved"
			? ResearchKernelLayoutMessage.MovedInspectorResize({ width: step.width })
			: ResearchKernelLayoutMessage.EndedInspectorResize();

const toRequestedStylePanelSettings = (patch: typeof StyleSettingsPatchSchema.Type) =>
	ResearchKernelLayoutMessage.RequestedStylePanelSettings({ patch });

export const ResearchKernelLayoutNoDeps = ResearchKernelLayoutDef.make({
	init: ($) => ({
		styleOpen: $.props.initialStyleOpen,
		styleRailWidth: $.props.initialStyleRailWidth,
		styleRailResizing: false,
		draggedWidth: null
	}),
	update: {
		ClickedStyleToggle: ($) =>
			$.model.styleOpen
				? $.evolve({ styleOpen: false }).run(StoreStyleRailCollapsed.make({ collapsed: true })).run(focusStyleButton)
				: $.evolve({ styleOpen: true }).run(StoreStyleRailCollapsed.make({ collapsed: false })),
		RequestedCloseShellInspector: ($) =>
			$.evolve({ styleOpen: false }).run(StoreStyleRailCollapsed.make({ collapsed: true })).run(focusStyleButton),
		ClickedThemeToggle: ($) =>
			$.emit(ResearchKernelLayoutEvents.RequestedStyleSettings({ patch: { theme: $.props.styleSettings.theme === "dark" ? "light" : "dark" } })),
		RequestedNavigateShell: ($, { href }) => $.emit(ResearchKernelLayoutEvents.RequestedWorkspace({ workspace: workspaceFromPathname(href) })),
		RequestedStylePanelSettings: ($, { patch }) => $.emit(ResearchKernelLayoutEvents.RequestedStyleSettings({ patch })),
		StartedInspectorResize: ($) => $.evolve({ styleRailResizing: true, draggedWidth: null }),
		MovedInspectorResize: ($, { width }) => $.evolve({ styleRailWidth: width, draggedWidth: width }),
		EndedInspectorResize: ($) => {
			const step = $.evolve({ styleRailResizing: false, draggedWidth: null });
			return $.model.draggedWidth === null ? step : step.run(StoreStyleRailWidth.make({ width: $.model.draggedWidth }));
		}
	},
	head: ($) => [Head.title(PAGE_TITLES[$.props.activeWorkspace]), HtmlHead.htmlData("data-theme", $.props.styleSettings.theme)],
	view: (h, model) => {
		const { styleSettings, activeWorkspace } = h.props;
		const engineStyle = {
			...researchStyleVars(styleSettings),
			...(model.styleRailWidth === null ? {} : { "--research-style-rail-width": `${model.styleRailWidth}px` })
		};
		return h.div
			.class(
				`research-style-shell ${styleEffectClass(styleSettings)} ${model.styleRailResizing ? "research-style-shell-resizing" : ""} bg-background text-foreground`
			)
			.style(engineStyle)
			.children(
				AppShell(h, {
					props: {
						appName: "Research Kernel",
						storageKey: SIDEBAR_STORAGE_KEY,
						sections: NAV_BY_WORKSPACE[activeWorkspace],
						title: PAGE_TITLES[activeWorkspace],
						lane: "full",
						initialCollapsed: h.props.initialCollapsed,
						shortcut: h.props.shortcut,
						inspectorTitle: "Style",
						inspectorOpen: model.styleOpen
					},
					onEmit: (event) =>
						event._tag === "RequestedNavigate"
							? ResearchKernelLayoutMessage.RequestedNavigateShell({ href: event.href })
							: ResearchKernelLayoutMessage.RequestedCloseShellInspector(),
					slots: {
						actions: [
							StyleToggle(h, { open: model.styleOpen, onToggle: ResearchKernelLayoutMessage.ClickedStyleToggle() }).key("style"),
							ThemeToggle(h, { dark: styleSettings.theme === "dark", onToggle: ResearchKernelLayoutMessage.ClickedThemeToggle() }).key("theme")
						],
						main: h.slots.main,
						inspector: StylePanel(h, { settings: styleSettings, onChange: toRequestedStylePanelSettings, onResize: toResize })
					}
				}),
				...StyleOverlay(h, { settings: styleSettings.grain })
			);
	}
});

export const ResearchKernelLayout = ResearchKernelLayoutNoDeps.pipe(
	Component.provide(Layer.mergeAll(StoreStyleRailCollapsed.layer, StoreStyleRailWidth.layer))
);
