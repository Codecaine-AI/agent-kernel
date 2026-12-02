import type { KernelTraceSessionDetail, KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";
import { KernelTraceWorkspace, KernelTraceWorkspaceEvents } from "@codecaine-ai/agent-kernel-viewer-shell/effect";
import { AgentCatalogViewer, AgentCatalogViewerEvents } from "@codecaine-ai/agent-kernel-viewer-ui/effect";
import { HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { assert, describe, it } from "@effect/vitest";
import { Component } from "@effect/ui";
import { Effect } from "effect";

import { ResearchKernelLayout, ResearchKernelLayoutEvents } from "./_components/ResearchKernelLayout";
import { RunForm, RunFormEvents } from "./_components/ResearchWorkspace/_components/RunForm";
import {
	AppMessage,
	AppNoDeps,
	ConfirmDeleteTrace,
	DeleteTrace,
	LoadResearchState,
	PushWorkspacePath,
	ReplaceTraceIdInUrl,
	StartResearchRun
} from "./App";
import type { ResearchKernelState } from "@/shared/api";
import { DEFAULT_RESEARCH_STYLE_SETTINGS } from "@/shared/style-settings";
import type { ResearchAgentSummary, ResearchHarnessInfo, ResearchRunSummary } from "@/shared/types";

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
const detailOf = (summary: KernelTraceSessionSummary): KernelTraceSessionDetail =>
	({
		session: { id: summary.id, containerId: summary.id, kind: "session", label: summary.label, topic: summary.topic, status: summary.status, createdAt: AT, updatedAt: AT },
		container: null,
		pi_sessions: [],
		agent_runs: [],
		events: []
	}) as unknown as KernelTraceSessionDetail;
const agent = (name: string): ResearchAgentSummary => ({
	name,
	description: `The ${name}.`,
	model: "fixture/model",
	tools: ["read"],
	disallowedTools: [],
	extensions: false,
	spawnerTools: {},
	variables: [],
	maxTurns: 8,
	thinking: "low",
	runInBackground: false,
	hasContext: false,
	contextModule: null,
	agentFile: `agents/${name}.md`,
	source: "markdown",
	promptDocument: null,
	promptTemplate: `You are the ${name}.`,
	warnings: []
});
const infoOf = (activeRuns: ReadonlyArray<ResearchRunSummary> = []): ResearchHarnessInfo =>
	({
		kernelId: "simple-research-kernel",
		agents: [agent("researcher"), agent("scout")],
		activeRuns,
		artifacts: { scoutReports: [], reports: [] },
		scoutReportCounts: []
	}) as unknown as ResearchHarnessInfo;
const demo = trace("demo", "State demo run");
const empty = trace("empty", "Empty fixture run");
const stateOf = (selected: KernelTraceSessionSummary | null, info = infoOf()): ResearchKernelState => ({
	detail: selected === null ? null : detailOf(selected),
	info,
	selectedTraceSessionId: selected?.id ?? null,
	traceSessions: [demo, empty]
});
const run: ResearchRunSummary = {
	id: "run-1",
	containerId: "demo",
	sessionSlug: "demo",
	prompt: "Compare two fixture sources.",
	status: "running",
	startedAt: AT,
	completedAt: null,
	error: null
};

const props = (initialWorkspace: "research" | "trace" | "agents", initialTraceId: string | null = null) => ({
	initialWorkspace,
	initialTraceId,
	initialStyleSettings: DEFAULT_RESEARCH_STYLE_SETTINGS,
	initialStyleOpen: false,
	initialStyleRailWidth: null,
	initialCollapsed: false,
	shortcut: "Ctrl+\\"
});
const argsOf = (s: { readonly current: { readonly pending: ReadonlyArray<{ readonly command: { readonly args: unknown } }> } }) =>
	s.current.pending.map((pending) => pending.command.args);

describe("App", () => {
	it.effect("reads the state on load and shows the research run column", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppNoDeps, props("research"));
			assert.deepStrictEqual(argsOf(s), [{ requestId: 1, traceSessionId: null, selectActiveRunTrace: true, selectFallbackTrace: false }]);
			s.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 1, state: stateOf(null) }))
				.expect(Locator.text("2 agents · 2 traces"))
				.toExist()
				.expect(Locator.text("No research run in progress."))
				.toExist()
				.expect(Locator.text("Start a research run."))
				.toExist();
			// Nothing runs, so nothing polls.
			assert.deepStrictEqual(s.current.subscriptions(), ["history"]);
		})
	);

	it.effect("shows a failed read in the error banner", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppNoDeps, props("research"));
			s.resolve(LoadResearchState, AppMessage.FailedLoadResearchState({ requestId: 1, message: "Trace list failed: 503" }))
				.expect(Locator.text("Trace list failed: 503"))
				.toHaveAttributes({ class: "mb-4 rounded border border-destructive/40 bg-destructive/10 px-3.5 py-3 text-ui-lg text-destructive" });
		})
	);

	it.effect("starts a run, follows its trace, and polls while it runs", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppNoDeps, props("research"));
			s.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 1, state: stateOf(null) })).childEmit(
				RunForm,
				RunFormEvents.RequestedStartRun({ prompt: "Compare two fixture sources." })
			);
			assert.deepStrictEqual(argsOf(s), [{ requestId: 2, prompt: "Compare two fixture sources.", workspace: "research" }]);
			s.resolve(StartResearchRun, AppMessage.SucceededStartResearchRun({ requestId: 2, run, state: stateOf(demo, infoOf([run])) }));
			// The run's container and the selection changed: the state is read again for the run.
			assert.deepStrictEqual(argsOf(s), [{ requestId: 3, traceSessionId: "demo", selectActiveRunTrace: true, selectFallbackTrace: false }]);
			s.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 3, state: stateOf(demo, infoOf([run])) }))
				.expect(Locator.text("Active Run"))
				.toExist()
				.expect(Locator.text("Compare two fixture sources."))
				.toExist();
			assert.deepStrictEqual(s.current.subscriptions(), ["history", "poll"]);
			s.subscription("poll", AppMessage.TickedPoll());
			assert.deepStrictEqual(argsOf(s), [{ requestId: 4, traceSessionId: "demo", selectActiveRunTrace: true, selectFallbackTrace: false }]);
			// The run ended: the run summary closes and the poll stops.
			s.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 4, state: stateOf(demo) }))
				.expect(Locator.text("completed"))
				.toExist();
			assert.deepStrictEqual(s.current.subscriptions(), ["history"]);
		})
	);

	it.effect("switches workspace from the nav, pushes its path and reads the trace page's state", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppNoDeps, props("research"));
			s.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 1, state: stateOf(null) })).childEmit(
				ResearchKernelLayout,
				ResearchKernelLayoutEvents.RequestedWorkspace({ workspace: "trace" })
			);
			assert.deepStrictEqual(argsOf(s), [
				{ requestId: 2, traceSessionId: null, selectActiveRunTrace: false, selectFallbackTrace: true },
				{ workspace: "trace", traceId: null }
			]);
			s.resolve(PushWorkspacePath, Component.noop).resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 2, state: stateOf(demo) }));
			// The fallback trace became the selection: the state is read once more with it.
			assert.deepStrictEqual(argsOf(s), [{ requestId: 3, traceSessionId: "demo", selectActiveRunTrace: false, selectFallbackTrace: true }]);
			s.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 3, state: stateOf(demo) }));
			assert.deepStrictEqual(argsOf(s), []);
		})
	);

	it.effect("deletes a trace only once the user confirms it", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppNoDeps, props("trace", "demo"));
			assert.deepStrictEqual(argsOf(s), [{ requestId: 1, traceSessionId: "demo", selectActiveRunTrace: false, selectFallbackTrace: true }]);
			s.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 1, state: stateOf(demo) })).childEmit(
				KernelTraceWorkspace,
				KernelTraceWorkspaceEvents.RequestedDelete({ rowId: "empty" })
			);
			assert.deepStrictEqual(argsOf(s), [{ traceSessionId: "empty", label: "Empty fixture run" }]);
			s.resolve(ConfirmDeleteTrace, AppMessage.CompletedConfirmDeleteTrace({ traceSessionId: "empty", confirmed: false }));
			assert.deepStrictEqual(argsOf(s), []);
			s.childEmit(KernelTraceWorkspace, KernelTraceWorkspaceEvents.RequestedDelete({ rowId: "demo" })).resolve(
				ConfirmDeleteTrace,
				AppMessage.CompletedConfirmDeleteTrace({ traceSessionId: "demo", confirmed: true })
			);
			// Deleting the open trace keeps no selection and falls back to the first trace left.
			assert.deepStrictEqual(argsOf(s), [{ requestId: 2, traceSessionId: "demo", keepTraceSessionId: null, selectFallbackTrace: true }]);
			s.resolve(DeleteTrace, AppMessage.SucceededDeleteTrace({ requestId: 2, state: { ...stateOf(empty), traceSessions: [empty] } }));
			assert.deepStrictEqual(argsOf(s), [{ requestId: 3, traceSessionId: "empty", selectActiveRunTrace: false, selectFallbackTrace: true }]);
			s.resolve(LoadResearchState, AppMessage.FailedLoadResearchState({ requestId: 3, message: "Trace read failed: 404" }))
				.expect(Locator.text("Trace read failed: 404"))
				.toExist();
		})
	);

	it.effect("selects a trace row, and keeps the agent selection valid", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppNoDeps, props("trace", "demo"));
			s.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 1, state: stateOf(demo) })).childEmit(
				KernelTraceWorkspace,
				KernelTraceWorkspaceEvents.Selected({ rowId: "empty" })
			);
			assert.deepStrictEqual(argsOf(s), [
				{ traceId: "empty" },
				{ requestId: 2, traceSessionId: "empty", selectActiveRunTrace: false, selectFallbackTrace: true }
			]);
			s.resolve(ReplaceTraceIdInUrl, Component.noop)
				.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 2, state: stateOf(empty) }))
				.childEmit(ResearchKernelLayout, ResearchKernelLayoutEvents.RequestedWorkspace({ workspace: "agents" }))
				.resolve(PushWorkspacePath, Component.noop)
				.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 3, state: stateOf(empty) }))
				.childEmit(AgentCatalogViewer, AgentCatalogViewerEvents.RequestedSelectedName({ name: "scout" }));
			assert.deepStrictEqual(argsOf(s), []);
		})
	);

	it.effect("follows Back to the research page and drops the trace from its URL", () =>
		Effect.gen(function* () {
			const s = yield* HtmlScene.make(AppNoDeps, props("trace", "demo"));
			s.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 1, state: stateOf(demo) })).subscription(
				"history",
				AppMessage.ChangedHistory({ pathname: "/research", traceId: "demo" })
			);
			assert.deepStrictEqual(argsOf(s), [
				{ requestId: 2, traceSessionId: null, selectActiveRunTrace: true, selectFallbackTrace: false },
				{ traceId: null }
			]);
			s.resolve(ReplaceTraceIdInUrl, Component.noop)
				.resolve(LoadResearchState, AppMessage.SucceededLoadResearchState({ requestId: 2, state: stateOf(null) }))
				.expect(Locator.text("2 agents · 2 traces"))
				.toExist();
		})
	);
});
