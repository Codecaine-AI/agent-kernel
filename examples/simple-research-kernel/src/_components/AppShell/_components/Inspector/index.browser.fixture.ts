/** An Open button and an inspector, for MoveInspectorFocus: focus moves in on open and back on close. */
import { UiSchema } from "@effect/ui";
import { BrowserHost, Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";

import { Inspector } from "./index";

const Message = UiSchema.TaggedEnum({ ClickedOpen: {}, ClickedClose: {}, PressedEscape: {} });

const Host = Html.component({
	name: "InspectorHost",
	props: Schema.Struct({ initialOpen: Schema.Boolean }),
	model: Schema.Struct({ open: Schema.Boolean }),
	message: Message
}).make({
	init: ($) => ({ open: $.props.initialOpen }),
	update: {
		ClickedOpen: ($) => $.evolve({ open: true }),
		ClickedClose: ($) => $.evolve({ open: false }),
		PressedEscape: ($) => $.evolve({ open: false })
	},
	view: (h, model) =>
		// The shell's data-inspector shows and hides the panel (design-system layout.css).
		h.div.class("ds-shell").attr("data-inspector", model.open ? "open" : "closed").attr("data-open", model.open ? "true" : "false").children(
			h.button.attr("type", "button").on("click", Message.ClickedOpen()).children("Open"),
			Inspector(h, {
				id: "ds-inspector",
				title: "Style",
				open: model.open,
				onClose: Message.ClickedClose(),
				onEscape: Message.PressedEscape(),
				children: [h.button.attr("type", "button").children("Inside")]
			})
		)
});

/** Mounts the host with the inspector closed, or open as a deep link mounts it. */
export const mountInspectorHost = (root: HTMLElement, initialOpen: boolean) => {
	Layer.launch(BrowserHost.mount(Host, { initialOpen }, root)).pipe(Effect.runFork);
};

export default (root: HTMLElement) => mountInspectorHost(root, false);
