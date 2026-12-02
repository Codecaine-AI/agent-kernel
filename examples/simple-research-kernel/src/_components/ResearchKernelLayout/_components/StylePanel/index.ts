import { Mount } from "@effect/ui";
import type { Html } from "@effect/ui/html";
import { StyleSettingsPanel, type StyleSettingsPatch } from "@codecaine-ai/agent-kernel-viewer-shell/effect";
import { Effect, Queue, Stream } from "effect";

import type { ResearchStyleSettings } from "@/shared/style-settings";
import { clampStyleRailWidth } from "../../style-rail-state";

/** One step of a drag on the inspector's edge. */
export type InspectorResize =
	| { readonly _tag: "Started" }
	| { readonly _tag: "Moved"; readonly width: number }
	| { readonly _tag: "Ended" };

/**
 * Drags the inspector's edge, as the React layout did: a press on the handle starts the drag,
 * each pointer move anywhere in the window reports the inspector's width (the root's client
 * edge minus the pointer, clamped to the rail's bounds), and the release or a cancel ends it.
 */
export const TrackInspectorResize = Mount.makeStream("TrackInspectorResize", {}, (handle: HTMLElement) =>
	Stream.callback<InspectorResize>((queue) =>
		Effect.gen(function* () {
			const doc = handle.ownerDocument;
			const view = doc.defaultView;
			let stop: (() => void) | null = null;
			const down = (event: PointerEvent) => {
				event.preventDefault();
				stop?.();
				Queue.offerUnsafe(queue, { _tag: "Started" });
				const move = (moveEvent: PointerEvent) => {
					// The inspector ends at the root's client edge, left of a classic vertical scrollbar.
					Queue.offerUnsafe(queue, { _tag: "Moved", width: clampStyleRailWidth(doc.documentElement.clientWidth - moveEvent.clientX) });
				};
				const up = () => {
					stop?.();
					Queue.offerUnsafe(queue, { _tag: "Ended" });
				};
				view?.addEventListener("pointermove", move);
				view?.addEventListener("pointerup", up);
				view?.addEventListener("pointercancel", up);
				stop = () => {
					view?.removeEventListener("pointermove", move);
					view?.removeEventListener("pointerup", up);
					view?.removeEventListener("pointercancel", up);
					stop = null;
				};
			};
			yield* Effect.acquireRelease(
				Effect.sync(() => handle.addEventListener("pointerdown", down)),
				() =>
					Effect.sync(() => {
						handle.removeEventListener("pointerdown", down);
						stop?.();
					})
			);
		})
	)
);

/** The style inspector's content: the drag edge that resizes the inspector, and viewer-shell's style panel. */
export const StylePanel = <M>(
	h: Html.H<M>,
	options: {
		readonly settings: ResearchStyleSettings;
		readonly onChange: (patch: StyleSettingsPatch) => M;
		readonly onResize: (step: InspectorResize) => M;
	}
) =>
	h.div.children(
		h.div
			.attrs({ "aria-hidden": "true", title: "Drag to resize" })
			.class("style-settings-rail-resize-handle")
			.onMount(TrackInspectorResize().pipe(Mount.map(options.onResize))),
		StyleSettingsPanel(h, { props: { settings: options.settings }, onEmit: (event) => options.onChange(event.patch) })
	);
