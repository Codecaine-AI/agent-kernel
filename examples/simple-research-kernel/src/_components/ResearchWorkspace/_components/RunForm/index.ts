/**
 * The research prompt and the Start button. Mod+Enter in the prompt submits too.
 *
 * Events (EVENT MAPPING RULE: the React prop -> the event):
 *
 *   | React              | Event                       |
 *   |--------------------|-----------------------------|
 *   | onStartRun(prompt) | RequestedStartRun { prompt } |
 */
import { UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";

import "./styles.css";

export const DEFAULT_RESEARCH_PROMPT = "Research the next step for turning this simple kernel into a richer agent experience.";

export const RunFormProps = Schema.Struct({ startingRun: Schema.Boolean });
export type RunFormProps = typeof RunFormProps.Type;

const RunFormModel = Schema.Struct({ prompt: Schema.String });

const RunFormMessage = UiSchema.TaggedEnum({
	ChangedPrompt: { value: Schema.String },
	SubmittedRunForm: {},
	PressedSubmitShortcut: {}
});

export const RunFormEvents = UiSchema.TaggedEnum({ RequestedStartRun: { prompt: Schema.String } });
export type RunFormEvents = typeof RunFormEvents.Type;

const RunFormDef = Html.component({
	name: "RunForm",
	props: RunFormProps,
	model: RunFormModel,
	message: RunFormMessage,
	events: RunFormEvents
});

/** A submit starts a run with the trimmed prompt, unless it is empty or a run is starting. */
const submitted = ($: { readonly model: { readonly prompt: string }; readonly props: RunFormProps }) => {
	const prompt = $.model.prompt.trim();
	return prompt.length === 0 || $.props.startingRun ? undefined : RunFormEvents.RequestedStartRun({ prompt });
};

export const RunForm = RunFormDef.make({
	init: () => ({ prompt: DEFAULT_RESEARCH_PROMPT }),
	update: {
		ChangedPrompt: ($, { value }) => $.evolve({ prompt: value }),
		SubmittedRunForm: ($) => {
			const event = submitted($);
			return event === undefined ? $.model : $.emit(event);
		},
		PressedSubmitShortcut: ($) => {
			const event = submitted($);
			return event === undefined ? $.model : $.emit(event);
		}
	},
	view: (h, model) =>
		h.form
			.on("submit", RunFormMessage.SubmittedRunForm(), { preventDefault: "always" })
			.attr("aria-busy", h.props.startingRun ? "true" : "false")
			.class("border-b border-border bg-background/35 p-4")
			.children(
				h.div.class("grid gap-3").children(
					h.textarea
						.attrs({ "aria-label": "Research prompt", placeholder: "Research prompt" })
						.value(model.prompt)
						.on("input", (input) => RunFormMessage.ChangedPrompt({ value: input.value }))
						.on("keydown", (key) => (key.key === "Enter" && (key.meta || key.ctrl) ? RunFormMessage.PressedSubmitShortcut() : undefined), {
							preventDefault: true
						})
						.class(
							"research-prompt-input w-full min-w-0 resize-none rounded border border-border bg-background px-3 py-2 text-ui-lg leading-[var(--ds-space-5)] text-foreground outline-none transition-colors placeholder:text-muted-foreground focus:border-ring"
						),
					h.button
						.attr("type", "submit")
						.disabled(h.props.startingRun || model.prompt.trim().length === 0)
						.class(
							"flex h-10 w-full min-w-0 items-center justify-center rounded border border-accent/60 bg-accent px-3 text-ui-lg font-bold leading-none text-accent-foreground transition-colors hover:border-accent hover:bg-accent/90 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-55"
						)
						.children(h.props.startingRun ? "Starting Run" : "Start Research Run")
				)
			)
});
