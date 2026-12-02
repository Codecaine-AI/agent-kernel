import { Html } from "@effect/ui/html";

/** The Style button. Every close path of the inspector returns focus to it. */
export const StyleButton = Html.ref("ResearchKernelLayout.styleButton", "button");

/** The topbar's Style button: opens and closes the style inspector, which returns focus here. */
export const StyleToggle = <M>(h: Html.H<M>, { open, onToggle }: { readonly open: boolean; readonly onToggle: M }) =>
	h.button
		.ref(StyleButton)
		.attrs({ type: "button", "aria-expanded": open ? "true" : "false", "aria-controls": "ds-inspector" })
		.class("ds-shell-button")
		.on("click", onToggle)
		.children("Style");
