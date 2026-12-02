import { Component, Mount, type View } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { Effect, Schema, Stream } from "effect";

/**
 * Moves focus with the inspector, as the React shell did: into the panel's close button when
 * it opens, and back to the element that had focus before it opened when it closes while focus
 * sits in it (or nowhere). A panel that mounts open, such as a deep link, leaves focus where it is.
 */
export const MoveInspectorFocus = Mount.make("MoveInspectorFocus", { args: { open: Schema.Boolean } }, (panel: HTMLElement, { open }, changes) =>
	Effect.suspend(() => {
		const doc = panel.ownerDocument;
		let wasOpen = open;
		let opener: HTMLElement | null = null;
		return Stream.runForEach(changes, (next) =>
			Effect.sync(() => {
				if (next.open === wasOpen) return;
				wasOpen = next.open;
				if (next.open) {
					const active = doc.activeElement;
					opener = active !== null && "focus" in active && active !== doc.body ? (active as HTMLElement) : null;
					panel.querySelector<HTMLElement>(".ds-inspector-header button")?.focus({ preventScroll: true });
					return;
				}
				const focused = doc.activeElement;
				if (focused === null || focused === doc.body || panel.contains(focused)) opener?.focus({ preventScroll: true });
				opener = null;
			})
		).pipe(Effect.as(Component.noop));
	})
);

/** The shell's right-hand panel. It stays mounted while closed, so it can slide out. */
export const Inspector = <M, C extends View.Children<M>>(
	h: Html.H<M>,
	options: {
		readonly id: string;
		readonly title: string;
		/** Mirrors `data-inspector` on the shell. Drives focus in and out. */
		readonly open: boolean;
		/** The close button. */
		readonly onClose: M;
		/** Escape inside the panel; an Escape that ends an input method's composition does not close it. */
		readonly onEscape: M;
		readonly children: C;
	}
) =>
	h.aside
		.class("ds-inspector")
		.id(options.id)
		.attr("aria-label", options.title)
		.on("keydown", (key) => (key.key === "Escape" && !key.composing ? options.onEscape : undefined))
		.onMount(MoveInspectorFocus({ open: options.open }))
		.children(
			h.div.class("ds-inspector-header").children(
				h.h2.class("ds-inspector-title").children(options.title),
				h.button
					.class("ds-shell-icon-button")
					.attrs({ type: "button", "aria-label": `Close ${options.title}` })
					.on("click", options.onClose)
					.children(
						h.svg
							.attrs({
								viewBox: "0 0 24 24",
								fill: "none",
								stroke: "currentColor",
								"stroke-width": "1.75",
								"stroke-linecap": "round",
								"stroke-linejoin": "round",
								"aria-hidden": "true"
							})
							.children(h.path.attr("d", "M6 6l12 12M18 6 6 18"))
					)
			),
			h.div.class("ds-inspector-body").children(options.children)
		);
