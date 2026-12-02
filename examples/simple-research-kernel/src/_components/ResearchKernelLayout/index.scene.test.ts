import { Component } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { DrawGrainFilter, DrawNormalFilter } from "@codecaine-ai/agent-kernel-viewer-shell/effect";
import { Effect } from "effect";

import { AppShell, AppShellEvents } from "../AppShell";
import { DEFAULT_RESEARCH_STYLE_SETTINGS } from "@/shared/style-settings";
import { TrackInspectorResize } from "./_components/StylePanel";
import { ResearchKernelLayoutEvents, ResearchKernelLayoutNoDeps, StoreStyleRailCollapsed, StoreStyleRailWidth } from "./index";

const props = {
	activeWorkspace: "research" as const,
	styleSettings: DEFAULT_RESEARCH_STYLE_SETTINGS,
	initialStyleOpen: false,
	initialStyleRailWidth: null,
	initialCollapsed: false,
	shortcut: "Ctrl+\\"
};
const Slots = (h: Html.H<never>) => ({ main: h.p("Workspace") });
const style = HtmlLocator.role("button", { name: "Style" });
const { svgNormal, frequency, contrast } = DEFAULT_RESEARCH_STYLE_SETTINGS.grain;
// The style overlay's two SVG filters: each scene acknowledges them beside the inspector's drag edge.
const normalFilter = DrawNormalFilter({ frequency: svgNormal.frequency, depth: svgNormal.depth, azimuth: svgNormal.azimuth, elevation: svgNormal.elevation });
const grainFilter = DrawGrainFilter({ frequency, contrast });

/** A close stores the rail state and returns focus to the Style button. */
const CLOSING = [
	{ collapsed: true },
	{ ref: "ResearchKernelLayout.styleButton", options: { preventScroll: true } }
];
const closing = (pending: ReadonlyArray<{ readonly command: { readonly args: unknown } }>) =>
	pending.map(({ command }) => {
		const args = command.args as { readonly ref?: { readonly key: string } };
		return args.ref === undefined ? args : { ...args, ref: args.ref.key };
	});

describe("ResearchKernelLayout", () => {
	it.effect("opens the style inspector from Style and stores it, and closes it from Style with focus back on Style", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(ResearchKernelLayoutNoDeps, props, { slots: Slots });
			s.expectMount(TrackInspectorResize())
				.expectMount(normalFilter)
				.expectMount(grainFilter)
				.expect(style)
				.toHaveAttributes({ "aria-expanded": "false", "aria-controls": "ds-inspector", class: "ds-shell-button" })
				.click(style)
				.expectExact(StoreStyleRailCollapsed);
			assert.deepStrictEqual(s.current.pending[0]?.command.args, { collapsed: false });
			s.resolve(StoreStyleRailCollapsed, Component.noop).expect(style).toHaveAttributes({ "aria-expanded": "true" }).click(style);
			assert.deepStrictEqual(closing(s.current.pending), CLOSING);
			s.resolve(StoreStyleRailCollapsed, Component.noop)
				.resolve(HtmlCommand.Focus, { found: true })
				.expect(style)
				.toHaveAttributes({ "aria-expanded": "false" });
		})
	);

	it.effect("closes the inspector when the shell asks, and maps a nav link to its workspace", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(ResearchKernelLayoutNoDeps, { ...props, initialStyleOpen: true }, { slots: Slots });
			s.expectMount(TrackInspectorResize())
				.expectMount(normalFilter)
				.expectMount(grainFilter)
				.childEmit(AppShell, AppShellEvents.RequestedCloseInspector());
			assert.deepStrictEqual(closing(s.current.pending), CLOSING);
			s.resolve(StoreStyleRailCollapsed, Component.noop)
				.resolve(HtmlCommand.Focus, { found: true })
				.expect(style)
				.toHaveAttributes({ "aria-expanded": "false" })
				.childEmit(AppShell, AppShellEvents.RequestedNavigate({ href: "/agents" }))
				.emitted(ResearchKernelLayoutEvents.RequestedWorkspace({ workspace: "agents" }));
		})
	);

	it.effect("toggles the theme through the style settings", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(ResearchKernelLayoutNoDeps, props, { slots: Slots });
			s.expectMount(TrackInspectorResize())
				.expectMount(normalFilter)
				.expectMount(grainFilter)
				.expect(HtmlLocator.role("button", { name: "Dark theme" }))
				.toHaveAttributes({ "aria-pressed": "false", title: "Dark theme" })
				.click(HtmlLocator.role("button", { name: "Dark theme" }))
				.emitted(ResearchKernelLayoutEvents.RequestedStyleSettings({ patch: { theme: "dark" } }));
		})
	);

	it.effect("follows a drag of the inspector's edge, and stores the width it ends at", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(ResearchKernelLayoutNoDeps, { ...props, initialStyleOpen: true }, { slots: Slots });
			const shell = Locator.attr("class", /research-style-shell/);
			s.expectMount(TrackInspectorResize())
				.expectMount(normalFilter)
				.expectMount(grainFilter)
				.mounted(TrackInspectorResize, { _tag: "Started" })
				.expect(shell)
				.toHaveAttribute("class", /research-style-shell-resizing/)
				.mounted(TrackInspectorResize, { _tag: "Moved", width: 420 })
				.expect(shell)
				.toHaveStyle({ "--research-style-rail-width": "420px" })
				.mounted(TrackInspectorResize, { _tag: "Ended" })
				.expectExact(StoreStyleRailWidth);
			assert.deepStrictEqual(s.current.pending[0]?.command.args, { width: 420 });
			s.resolve(StoreStyleRailWidth, Component.noop).expect(shell).toHaveAttribute("class", /^(?!.*resizing)/);
		})
	);
});
