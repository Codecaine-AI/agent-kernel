// @vitest-environment node
import { describe, expect, it } from "@effect/vitest";

import { withFixture } from "../../../../testing/browser";
// The module under check: MoveInspectorFocus runs on the inspector the fixture renders.
import "./index";

const FIXTURE = "_components/AppShell/_components/Inspector/index.browser.fixture.ts";
const focusedName = () => document.activeElement?.getAttribute("aria-label") ?? document.activeElement?.textContent ?? null;

describe("MoveInspectorFocus", () => {
	it("moves focus into the close button on open, and back to the opener on close and on Escape", async () => {
		await withFixture(FIXTURE, async (page) => {
			await page.getByRole("button", { name: "Open" }).click();
			await page.waitForSelector("[data-open=true]");
			expect(await page.evaluate(focusedName)).toBe("Close Style");
			await page.getByRole("button", { name: "Close Style" }).click();
			await page.waitForSelector("[data-open=false]");
			expect(await page.evaluate(focusedName)).toBe("Open");

			await page.getByRole("button", { name: "Open" }).click();
			await page.getByRole("button", { name: "Inside" }).focus();
			await page.keyboard.press("Escape");
			await page.waitForSelector("[data-open=false]");
			expect(await page.evaluate(focusedName)).toBe("Open");
		});
	});

	it("leaves focus where it is when the inspector mounts open", async () => {
		await withFixture("_components/AppShell/_components/Inspector/index.open.browser.fixture.ts", async (page) => {
			await page.waitForSelector("[data-open=true]");
			expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
		});
	});
});
