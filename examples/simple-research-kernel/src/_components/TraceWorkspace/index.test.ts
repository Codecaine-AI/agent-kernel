import type { KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";
import { checkPlaceIds } from "@codecaine-ai/design-system/place";
import { describe, expect, it } from "@effect/vitest";

import { DEFAULT_RESEARCH_STYLE_SETTINGS } from "@/shared/style-settings";
import { viewMarkup } from "@/testing/markup";
import { TraceWorkspace } from "./index";

const AT = "2026-07-27T16:10:21.976Z";
const trace = (id: string, topic: string, status = "done"): KernelTraceSessionSummary => ({
	id,
	containerId: id,
	kind: "session",
	label: id,
	topic,
	status,
	phase: null,
	createdAt: AT,
	updatedAt: AT,
	piSessionCount: 0,
	eventCount: 0,
	latestEventAt: AT,
	metadata: {}
});

describe("TraceWorkspace", () => {
	it("lists each trace session in a row that carries the session place id it inherits from the shared workspace", async () => {
		const html = await viewMarkup((h) =>
			TraceWorkspace(h, {
				detail: null,
				spans: [],
				traceSessions: [trace("ses_0042", "State demo run"), trace("ses_0043", "Live run", "running")],
				selectedTraceSessionId: null,
				loading: false,
				deletingTraceId: null,
				onTraceSelect: () => undefined,
				onTraceDelete: () => undefined,
				traceIcons: DEFAULT_RESEARCH_STYLE_SETTINGS.traceIcons
			})
		);
		const root = new DOMParser().parseFromString(html, "text/html").body;
		const rows = [...root.querySelectorAll('[id^="session:"]')].map((row) => [row.id, row.querySelector("button")?.textContent]);
		expect(rows).toEqual([
			["session:ses_0042", "State demo runSession ses_0042done"],
			["session:ses_0043", "Live runSession ses_0043running"]
		]);
		expect(checkPlaceIds(root)).toEqual([]);
	});
});
