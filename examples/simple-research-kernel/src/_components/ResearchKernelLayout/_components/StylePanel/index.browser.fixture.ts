/** The style panel's drag edge on the page's right edge, for TrackInspectorResize: each step it reports, as text. */
import { UiSchema } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";

import { DEFAULT_RESEARCH_STYLE_SETTINGS } from "@/shared/style-settings";
import { StylePanel, type InspectorResize } from "./index";

const Message = UiSchema.TaggedEnum({ ReportedResize: { step: Schema.String }, RequestedStyleSettings: {} });

const Host = Html.component({
	name: "StylePanelHost",
	props: Schema.Struct({}),
	model: Schema.Struct({ steps: Schema.Array(Schema.String), mounted: Schema.Boolean }),
	message: Message
}).make({
	init: () => ({ steps: [], mounted: true }),
	update: {
		ReportedResize: ($, { step }) => $.evolve({ steps: (steps) => [...steps, step] }),
		RequestedStyleSettings: ($) => $.model
	},
	view: (h, model) =>
		h.div.children(
			h.output.attr("data-steps", model.steps.join(" ")),
			h.aside
				.style({ position: "fixed", top: "0", right: "0", width: "360px", height: "100vh" })
				.children(
					StylePanel(h, {
						settings: DEFAULT_RESEARCH_STYLE_SETTINGS,
						onChange: () => Message.RequestedStyleSettings(),
						onResize: (step: InspectorResize) => Message.ReportedResize({ step: step._tag === "Moved" ? `Moved:${step.width}` : step._tag })
					})
				)
		)
});

export default (root: HTMLElement) => {
	Layer.launch(BrowserHost.mount(Host, {}, root)).pipe(Effect.runFork);
};
