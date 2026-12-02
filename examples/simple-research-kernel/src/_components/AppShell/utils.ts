/** Mod+\ (⌘\ or Ctrl+\). Alt or Shift held means a different shortcut. */
export function isToggleShortcut(
	event: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey">
): boolean {
	return (
		(event.metaKey || event.ctrlKey) &&
		!event.altKey &&
		!event.shiftKey &&
		(event.key === "\\" || event.code === "Backslash")
	);
}

/** Shortcut text for tooltips: ⌘\ on Apple platforms, Ctrl+\ elsewhere. */
export function shortcutLabel(userAgent: string): string {
	return /Mac|iPhone|iPad/.test(userAgent) ? "⌘\\" : "Ctrl+\\";
}

/**
 * True for a click the page handles in place. A click with a modifier key or
 * another button belongs to the browser: a new tab, a new window, a download.
 */
export function isPlainClick(press: { readonly button: number; readonly meta: boolean; readonly ctrl: boolean; readonly shift: boolean; readonly alt: boolean }): boolean {
	return press.button === 0 && !press.meta && !press.ctrl && !press.shift && !press.alt;
}
