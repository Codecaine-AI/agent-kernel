import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Config, Effect } from "effect";
import { defineConfig } from "vite";

/** The environment, read once when Vite loads the config: the dev port and the API server it proxies to. */
const { port, apiTarget } = Effect.runSync(
	Config.all({
		port: Config.Port("FRONTEND_PORT").pipe(Config.withDefault(5174)),
		apiTarget: Config.String("API_TARGET").pipe(Config.withDefault("http://127.0.0.1:8788"))
	})
);

/**
 * @codecaine-ai/prompt-kit and @codecaine-ai/annotations are sibling checkouts
 * linked in as source, so Vite compiles their files straight from
 * `../../../prompt-kit/packages/prompt-kit/src` / `../../../annotations`. The
 * prompt-kit repo-root grant stays broad enough for that nested source. These
 * directories need fs.allow (they sit outside this repo, so the workspace root does
 * not cover them) and optimizeDeps exclusion: a prebundled linked dep is
 * served from a stale cache and never hot-reloads.
 */
const APP_DIR = dirname(fileURLToPath(import.meta.url));
const PROMPT_KIT_DIR = resolve(APP_DIR, "../../../prompt-kit");
const ANNOTATIONS_DIR = resolve(APP_DIR, "../../../annotations");
/**
 * The viewer packages (@codecaine-ai/agent-kernel-viewer-core, -ui, -shell) live in the sibling
 * trace-viewer checkout, outside this repo, so their source and CSS need the same grant.
 */
const TRACE_VIEWER_DIR = resolve(APP_DIR, "../../../trace-viewer");
/**
 * @codecaine-ai/design-system (fonts.css, tokens.css, host-contract.css) is a Core
 * workspace link whose real path is outside this repo: without this grant the dev
 * server answers 403 for its font files (design-system guide/consume.md §8).
 */
const DESIGN_SYSTEM_DIR = dirname(
	createRequire(import.meta.url).resolve("@codecaine-ai/design-system/package.json")
);

export default defineConfig({
	// EFFECT_UI_DEVTOOLS_SERVER reaches the dev build as import.meta.env (see src/main.ts).
	envPrefix: ["VITE_", "EFFECT_UI_"],
	resolve: {
		// `@/` is this app's src (design-system guide/code-structure.md); scoped packages such
		// as `@codecaine-ai/agent-kernel-viewer-shell` do not match the `@` key.
		alias: { "@": resolve(APP_DIR, "src") }
	},
	optimizeDeps: {
		exclude: ["@codecaine-ai/prompt-kit", "@codecaine-ai/annotations"]
	},
	server: {
		host: "127.0.0.1",
		port,
		strictPort: true,
		fs: {
			allow: [resolve(APP_DIR, "../.."), PROMPT_KIT_DIR, ANNOTATIONS_DIR, TRACE_VIEWER_DIR, DESIGN_SYSTEM_DIR]
		},
		proxy: {
			"/kernel": apiTarget,
			"/api": apiTarget
		}
	}
});
