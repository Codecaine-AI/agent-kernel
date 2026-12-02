import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const HERE = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(HERE, "..");
/** Codecaine Core: the dev server serves the linked sibling sources (design-system, viewer packages, prompt-kit) from it. */
const CORE_DIR = resolve(APP_DIR, "../../..");

// The browser-check page. src/testing/browser.ts starts it on a free port in 4846-4849.
export default defineConfig({
	root: HERE,
	appType: "spa",
	resolve: { alias: { "@": resolve(APP_DIR, "src") } },
	css: { postcss: APP_DIR },
	optimizeDeps: { exclude: ["@codecaine-ai/prompt-kit", "@codecaine-ai/annotations"] },
	server: { host: "127.0.0.1", strictPort: true, fs: { allow: [CORE_DIR] } }
});
