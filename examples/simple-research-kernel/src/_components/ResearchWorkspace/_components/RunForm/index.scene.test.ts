import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { describe, it } from "@effect/vitest";
import { Effect } from "effect";

import { DEFAULT_RESEARCH_PROMPT, RunForm, RunFormEvents } from "./index";

const prompt = HtmlLocator.role("textbox", { name: "Research prompt" });
const start = HtmlLocator.role("button", { name: "Start Research Run" });

describe("RunForm", () => {
	it.effect("starts a run with the trimmed prompt on submit and on Mod+Enter", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(RunForm, { startingRun: false });
			s.expect(prompt)
				.toHaveValue(DEFAULT_RESEARCH_PROMPT)
				.type(prompt, "  Compare two fixture sources.  ")
				.click(start)
				.emitted(RunFormEvents.RequestedStartRun({ prompt: "Compare two fixture sources." }))
				.keydown(prompt, "Enter", { ctrl: true })
				.emitted(RunFormEvents.RequestedStartRun({ prompt: "Compare two fixture sources." }))
				.keydown(prompt, "Enter", { meta: true })
				.emitted(RunFormEvents.RequestedStartRun({ prompt: "Compare two fixture sources." }))
				.keydown(prompt, "Enter")
				.expectIgnored();
		})
	);

	it.effect("disables Start for an empty prompt and while a run starts, and starts nothing then", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(RunForm, { startingRun: false });
			s.type(prompt, "   ").expect(start).toBeDisabled().submit(prompt).expectHandled();
			const starting = yield* HtmlScene.make(RunForm, { startingRun: true });
			starting
				.expect(HtmlLocator.role("button", { name: "Starting Run" }))
				.toBeDisabled()
				.expect(HtmlLocator.role("form"))
				.toHaveAttributes({ "aria-busy": "true" })
				.keydown(prompt, "Enter", { ctrl: true })
				.expectHandled();
		})
	);
});
