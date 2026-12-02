// @vitest-environment node
import { describe, expect, it } from "@effect/vitest";

import { clampStyleRailWidth } from "../../style-rail-state";
import { withFixture } from "../../../../testing/browser";
// The module under check: TrackInspectorResize runs on the drag edge the fixture renders.
import "./index";

const FIXTURE = "_components/ResearchKernelLayout/_components/StylePanel/index.browser.fixture.ts";

describe("TrackInspectorResize", () => {
	it("reports a drag of the inspector's edge as widths from the window's right edge, and stops at the release", async () => {
		await withFixture(FIXTURE, async (page) => {
			const handle = page.locator(".style-settings-rail-resize-handle");
			await expect(handle.getAttribute("aria-hidden")).resolves.toBe("true");
			const box = await handle.boundingBox();
			expect(box).not.toBeNull();
			const x = (box?.x ?? 0) + (box?.width ?? 0) / 2;
			const y = (box?.y ?? 0) + (box?.height ?? 0) / 2;
			await page.mouse.move(x, y);
			await page.mouse.down();
			await page.mouse.move(x - 60, y, { steps: 3 });
			await page.mouse.move(x - 2000, y);
			await page.mouse.up();
			// A move after the release reports nothing.
			await page.mouse.move(x - 100, y);
			const clientWidth = await page.evaluate(() => document.documentElement.clientWidth);
			const steps = (await page.locator("output").getAttribute("data-steps"))?.split(" ") ?? [];
			expect(steps[0]).toBe("Started");
			expect(steps.at(-1)).toBe("Ended");
			expect(steps.at(-2)).toBe(`Moved:${clampStyleRailWidth(clientWidth - (x - 2000))}`);
			expect(steps).toContain(`Moved:${clampStyleRailWidth(clientWidth - (x - 60))}`);
			expect(steps.filter((step) => step === "Ended")).toHaveLength(1);
		});
	});
});
