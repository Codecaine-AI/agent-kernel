import type { View } from "@effect/ui";
import type { Html } from "@effect/ui/html";

/** The topbar: the page title as the `h1`, and the page's buttons on the right. */
export const Topbar = <M, C extends View.Children<M>>(h: Html.H<M>, options: { readonly title: string; readonly actions: C }) =>
	h.header
		.class("ds-topbar")
		.children(h.h1.class("ds-topbar-title").children(options.title), h.div.class("ds-topbar-actions").children(options.actions));
