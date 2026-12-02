/**
 * The browser entry: canonicalizes the URL, reads the stored choices once (the style settings,
 * the style inspector and its width, the sidebar), mounts the App on #root, and provides platform
 * Layers only. The design system loads in its order (guide/consume.md): fonts, tokens, the
 * agent-viewer host contract, the shell layout, then the viewer and app sheets.
 */
import "@codecaine-ai/design-system/fonts.css";
import "@codecaine-ai/design-system/tokens.css";
import "@codecaine-ai/design-system/host-contract.css";
import "@codecaine-ai/design-system/layout.css";
import "@codecaine-ai/agent-kernel-viewer-ui/styles";
import "./styles.css";
import "@codecaine-ai/agent-kernel-viewer-shell/styles";
// After every stylesheet above: App's component sheets (styles.css beside each component) load last.
import { BrowserHost } from "@effect/ui/html";
import { Effect, Layer } from "effect";

import { NARROW_VIEWPORT_QUERY } from "./_components/AppShell/constants";
import { shortcutLabel } from "./_components/AppShell/utils";
import { SIDEBAR_STORAGE_KEY } from "./_components/ResearchKernelLayout";
import { loadStoredStyleRailWidth, loadStyleRailCollapsed } from "./_components/ResearchKernelLayout/style-rail-state";
import { App } from "./App";
import { loadResearchStyleSettings } from "@/shared/style-settings";
import { selectedTraceIdFromLocation } from "./trace-url";
import { isCanonicalPath, workspaceFromPathname } from "./workspace-paths";

// Canonicalize the URL on load: anything that isn't a known workspace path
// (including the bare root "/") lands at /research, preserving any query/hash.
{
	const { pathname, search, hash } = window.location;
	if (!isCanonicalPath(pathname)) window.history.replaceState(null, "", `/research${search}${hash}`);
}

const readStored = (key: string): string | null => {
	try {
		return window.localStorage.getItem(key);
	} catch {
		return null; // Storage is blocked (privacy settings, sandboxed iframe).
	}
};

const workspace = workspaceFromPathname(window.location.pathname);
// The research page never carries a trace in its URL.
if (workspace === "research" && selectedTraceIdFromLocation() !== null) {
	const url = new URL(window.location.href);
	url.searchParams.delete("traceId");
	window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
}

const stored = readStored(SIDEBAR_STORAGE_KEY);
const styleSettings = loadResearchStyleSettings();
// data-theme on <html> switches the design-system tokens and the host contract. It is set
// before the first paint, so a stored dark theme never shows light first; the layout's head
// keeps it in step afterwards.
document.documentElement.dataset["theme"] = styleSettings.theme;

const props = {
	initialWorkspace: workspace,
	initialTraceId: selectedTraceIdFromLocation(),
	initialStyleSettings: styleSettings,
	initialStyleOpen: !loadStyleRailCollapsed(),
	initialStyleRailWidth: loadStoredStyleRailWidth(),
	// The stored choice, else the viewport: collapsed at 800px or less.
	initialCollapsed:
		stored === "collapsed" || stored === "expanded"
			? stored === "collapsed"
			: typeof window.matchMedia === "function" && window.matchMedia(NARROW_VIEWPORT_QUERY).matches,
	shortcut: shortcutLabel(navigator.userAgent)
};

Layer.launch(BrowserHost.mount(App, props, document.getElementById("root")!)).pipe(Effect.runFork);
