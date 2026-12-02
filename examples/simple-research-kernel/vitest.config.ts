import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const APP_DIR = dirname(fileURLToPath(import.meta.url));

// The app suite: the model tests and the Story and Scene tests beside each Effect UI
// component (happy-dom), and the browser checks (*.browser.test.ts), which drive Chromium
// one file at a time so their Vite pages do not race for ports.
export default defineConfig({
	resolve: { alias: { "@": resolve(APP_DIR, "src") } },
	test: {
		// Bun runs vitest on dev-01, which has no Node. Bun cannot start vitest's fork workers.
		pool: "threads",
		projects: [
			{
				extends: true,
				test: {
					name: "unit",
					include: ["src/**/*.test.ts"],
					exclude: ["src/**/*.browser.test.ts", "src/agent-catalog/**", "src/run-artifacts.test.ts"],
					environment: "happy-dom",
					testTimeout: 15_000
				}
			},
			{
				extends: true,
				test: {
					name: "browser",
					include: ["src/**/*.browser.test.ts"],
					environment: "node",
					fileParallelism: false,
					testTimeout: 120_000
				}
			}
		]
	}
});
