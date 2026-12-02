/**
 * The research kernel app: the layout (shell, style engine, inspector) around the three
 * workspaces, and the state they share: the selected trace and its detail, the harness info,
 * the trace list, the current research run, and the style settings.
 *
 * The app has no router: the path names the workspace (`/research`, `/traces`, `/agents`)
 * and `?traceId=` the trace. A nav click pushes a history entry, Back and Forward arrive as
 * ChangedHistory, and main.ts canonicalizes the URL before the first render.
 *
 * Loading follows the React app: a change of the workspace, the run's container or the
 * selected trace reads the state again (with `loading`), a running run or trace polls every
 * 700 ms, and only the answer to the latest read applies. The Model keeps the last answer
 * (detail, info, trace list): the app's decisions (the fallback trace, the run's status, the
 * agent selection, the poll) read it in `update`, as the React state did.
 */
import { Command, Component, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { buildTraceSpans, type KernelTraceSessionDetail, type KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";
import { StyleSettingsPatchSchema, StyleSettingsSchema, type KernelTraceViewerProps } from "@codecaine-ai/agent-kernel-viewer-shell/effect";
import { Context, Effect, Layer, Queue, Schema, Stream } from "effect";

import { AgentsWorkspace } from "./_components/AgentsWorkspace";
import { ResearchKernelLayout } from "./_components/ResearchKernelLayout";
import { ResearchWorkspace } from "./_components/ResearchWorkspace";
import { TraceWorkspace } from "./_components/TraceWorkspace";
import {
	deleteTraceSession,
	fetchResearchKernelState,
	startResearchRun,
	type FetchResearchKernelStateOptions,
	type ResearchKernelState
} from "@/shared/api";
import { mergeResearchStyleSettings, saveResearchStyleSettings, type ResearchStyleSettings } from "@/shared/style-settings";
import { WorkspaceIdSchema, type ResearchHarnessInfo, type ResearchRunSummary, type WorkspaceId } from "@/shared/types";
import { replaceTraceIdInUrl, selectedTraceIdFromLocation } from "./trace-url";
import { pathnameForWorkspace, workspaceFromPathname } from "./workspace-paths";

// ---------------------------------------------------------------------------
// Schemas of the loaded data (plain JSON from the API, kept by identity)
// ---------------------------------------------------------------------------

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

const DetailValue = Schema.declare(
	(value: unknown): value is KernelTraceSessionDetail => isRecord(value) && isRecord(value["session"]) && Array.isArray(value["events"]),
	{ identifier: "KernelTraceSessionDetail" }
);
const InfoValue = Schema.declare(
	(value: unknown): value is ResearchHarnessInfo => isRecord(value) && Array.isArray(value["agents"]) && Array.isArray(value["activeRuns"]),
	{ identifier: "ResearchHarnessInfo" }
);
const TraceSessionsValue = Schema.declare(
	(value: unknown): value is ReadonlyArray<KernelTraceSessionSummary> => Array.isArray(value),
	{ identifier: "KernelTraceSessionSummaries" }
);
const RunValue = Schema.declare(
	(value: unknown): value is ResearchRunSummary => isRecord(value) && typeof value["id"] === "string" && typeof value["containerId"] === "string",
	{ identifier: "ResearchRunSummary" }
);
const StateValue = Schema.declare(
	(value: unknown): value is ResearchKernelState => isRecord(value) && Array.isArray(value["traceSessions"]) && isRecord(value["info"]),
	{ identifier: "ResearchKernelState" }
);

// ---------------------------------------------------------------------------
// Props, Model, messages
// ---------------------------------------------------------------------------

const AppProps = Schema.Struct({
	/** The workspace the path names (main.ts canonicalized it). */
	initialWorkspace: WorkspaceIdSchema,
	/** `?traceId=` (or the older `?containerId=`), outside the research page. */
	initialTraceId: Schema.NullOr(Schema.String),
	/** The stored style settings. */
	initialStyleSettings: StyleSettingsSchema,
	/** The style inspector on the first render: the stored rail state, or `?style=open`. */
	initialStyleOpen: Schema.Boolean,
	/** The width the user dragged the inspector to, or null. */
	initialStyleRailWidth: Schema.NullOr(Schema.Number),
	/** The sidebar on the first render: the stored choice, else the viewport. */
	initialCollapsed: Schema.Boolean,
	/** Shortcut text for the sidebar button's tooltip: ⌘\ or Ctrl+\. */
	shortcut: Schema.String
});

const AppModel = Schema.Struct({
	activeWorkspace: WorkspaceIdSchema,
	selectedAgentName: Schema.NullOr(Schema.String),
	selectedTraceSessionId: Schema.NullOr(Schema.String),
	detail: Schema.NullOr(DetailValue),
	info: Schema.NullOr(InfoValue),
	traceSessions: TraceSessionsValue,
	currentResearchRun: Schema.NullOr(RunValue),
	loading: Schema.Boolean,
	startingRun: Schema.Boolean,
	deletingTraceId: Schema.NullOr(Schema.String),
	error: Schema.NullOr(Schema.String),
	styleSettings: StyleSettingsSchema,
	/** The number of the latest state read: an older read's answer is dropped. */
	requestId: Schema.Number
});
type AppModel = typeof AppModel.Type;

export const AppMessage = UiSchema.TaggedEnum({
	ChangedHistory: { pathname: Schema.String, traceId: Schema.NullOr(Schema.String) },
	TickedPoll: {},
	RequestedLayoutWorkspace: { workspace: WorkspaceIdSchema },
	RequestedLayoutStyleSettings: { patch: StyleSettingsPatchSchema },
	ClickedOpenTrace: {},
	RequestedStartRunForm: { prompt: Schema.String },
	SelectedTraceWorkspaceRow: { traceSessionId: Schema.String },
	RequestedDeleteTraceWorkspaceRow: { traceSessionId: Schema.String },
	RequestedSelectedAgentCatalogName: { name: Schema.String },
	SucceededLoadResearchState: { requestId: Schema.Number, state: StateValue },
	FailedLoadResearchState: { requestId: Schema.Number, message: Schema.String },
	CompletedConfirmDeleteTrace: { traceSessionId: Schema.String, confirmed: Schema.Boolean },
	SucceededDeleteTrace: { requestId: Schema.Number, state: StateValue },
	FailedDeleteTrace: { message: Schema.String },
	SucceededStartResearchRun: { requestId: Schema.Number, run: RunValue, state: StateValue },
	FailedStartResearchRun: { message: Schema.String }
});
export type AppMessage = typeof AppMessage.Type;

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

/** Reads the trace list, the harness info and the selected trace's detail. */
export class LoadResearchState extends Command.Service<LoadResearchState>()("research/LoadResearchState", {
	args: {
		requestId: Schema.Number,
		traceSessionId: Schema.NullOr(Schema.String),
		selectActiveRunTrace: Schema.Boolean,
		selectFallbackTrace: Schema.Boolean
	},
	success: AppMessage
}) {
	static readonly layer = this.toLayer(({ requestId, traceSessionId, selectActiveRunTrace, selectFallbackTrace }) =>
		fetchResearchKernelState(traceSessionId, { selectActiveRunTrace, selectFallbackTrace }).pipe(
			Effect.match({
				onSuccess: (state) => AppMessage.SucceededLoadResearchState({ requestId, state }),
				onFailure: (failure) => AppMessage.FailedLoadResearchState({ requestId, message: failure.message })
			})
		)
	);
}

/** Starts a research run, points the URL at its trace (outside the research page), and reads the state with it selected. */
export class StartResearchRun extends Command.Service<StartResearchRun>()("research/StartResearchRun", {
	args: { requestId: Schema.Number, prompt: Schema.String, workspace: WorkspaceIdSchema },
	success: AppMessage
}) {
	static readonly layer = this.toLayer(({ requestId, prompt, workspace }) =>
		Effect.gen(function* () {
			const result = yield* startResearchRun(prompt);
			const nextTraceId = result.trace?.id ?? result.run.containerId;
			yield* Effect.sync(() => replaceTraceIdInUrl(workspace === "research" ? null : nextTraceId));
			const state = yield* fetchResearchKernelState(nextTraceId, { selectFallbackTrace: false });
			return { run: result.run, state };
		}).pipe(
			Effect.match({
				onSuccess: ({ run, state }) => AppMessage.SucceededStartResearchRun({ requestId, run, state }),
				onFailure: (failure) => AppMessage.FailedStartResearchRun({ message: failure.message })
			})
		)
	);
}

/** Asks the user to confirm a trace's delete, in the browser's dialog. */
export class ConfirmDeleteTrace extends Command.Service<ConfirmDeleteTrace>()("research/ConfirmDeleteTrace", {
	args: { traceSessionId: Schema.String, label: Schema.String },
	success: AppMessage
}) {
	static readonly layer = this.toLayer(({ traceSessionId, label }) =>
		Effect.sync(() =>
			AppMessage.CompletedConfirmDeleteTrace({
				traceSessionId,
				confirmed: window.confirm(
					[`Delete "${label}" from the database?`, "", "This removes its containers, Pi sessions, agent runs, and trace events."].join("\n")
				)
			})
		)
	);
}

/** Deletes a trace, reads the state again, and points the URL at the trace it selected. */
export class DeleteTrace extends Command.Service<DeleteTrace>()("research/DeleteTrace", {
	args: {
		requestId: Schema.Number,
		traceSessionId: Schema.String,
		keepTraceSessionId: Schema.NullOr(Schema.String),
		selectFallbackTrace: Schema.Boolean
	},
	success: AppMessage
}) {
	static readonly layer = this.toLayer(({ requestId, traceSessionId, keepTraceSessionId, selectFallbackTrace }) =>
		Effect.gen(function* () {
			yield* deleteTraceSession(traceSessionId);
			const state = yield* fetchResearchKernelState(keepTraceSessionId, { selectFallbackTrace });
			yield* Effect.sync(() => replaceTraceIdInUrl(state.selectedTraceSessionId));
			return state;
		}).pipe(
			Effect.match({
				onSuccess: (state) => AppMessage.SucceededDeleteTrace({ requestId, state }),
				onFailure: (failure) => AppMessage.FailedDeleteTrace({ message: failure.message })
			})
		)
	);
}

/** Writes the selected trace to `?traceId=` (null removes it) without a history entry. */
export class ReplaceTraceIdInUrl extends Command.Service<ReplaceTraceIdInUrl>()("research/ReplaceTraceIdInUrl", {
	args: { traceId: Schema.NullOr(Schema.String) }
}) {
	static readonly layer = this.toLayer(({ traceId }) => Effect.sync(() => replaceTraceIdInUrl(traceId)));
}

/**
 * Pushes the workspace's path as a new history entry, keeping `?traceId=` on the trace page.
 * `traceId`, when set, is written to the URL first (Open Detailed Trace carries its trace).
 */
export class PushWorkspacePath extends Command.Service<PushWorkspacePath>()("research/PushWorkspacePath", {
	args: { workspace: WorkspaceIdSchema, traceId: Schema.NullOr(Schema.String) }
}) {
	static readonly layer = this.toLayer(({ workspace, traceId }) =>
		Effect.sync(() => {
			if (traceId !== null) replaceTraceIdInUrl(traceId);
			const nextPath = pathnameForWorkspace(workspace);
			if (window.location.pathname === nextPath) return;
			const currentTraceId = new URLSearchParams(window.location.search).get("traceId");
			const nextSearch = workspace === "trace" && currentTraceId ? `?traceId=${encodeURIComponent(currentTraceId)}` : "";
			window.history.pushState(null, "", `${nextPath}${nextSearch}`);
		})
	);
}

/** Stores the style settings. */
class StoreStyleSettings extends Command.Service<StoreStyleSettings>()("research/StoreStyleSettings", {
	args: { settings: StyleSettingsSchema }
}) {
	static readonly layer = this.toLayer(({ settings }) => Effect.sync(() => saveResearchStyleSettings(settings)));
}

/** Back and Forward: the path and `?traceId=` of the entry the browser moved to. */
class HistoryEvents extends Context.Service<
	HistoryEvents,
	{ readonly moves: Stream.Stream<{ readonly pathname: string; readonly traceId: string | null }> }
>()("research/HistoryEvents") {
	static readonly layer = Layer.sync(this, () => ({
		moves: Stream.callback<{ readonly pathname: string; readonly traceId: string | null }>((queue) =>
			Effect.acquireRelease(
				Effect.sync(() => {
					const moved = () => {
						Queue.offerUnsafe(queue, { pathname: window.location.pathname, traceId: selectedTraceIdFromLocation() });
					};
					window.addEventListener("popstate", moved);
					return moved;
				}),
				(moved) => Effect.sync(() => window.removeEventListener("popstate", moved))
			)
		)
	}));
}

// ---------------------------------------------------------------------------
// Pure rules
// ---------------------------------------------------------------------------

/** The read the app makes for its current workspace, run and selection (the React `refresh()`). */
const defaultRead = (model: AppModel): { readonly traceSessionId: string | null } & Required<FetchResearchKernelStateOptions> => {
	const research = model.activeWorkspace === "research";
	return {
		traceSessionId: research ? (model.currentResearchRun?.containerId ?? null) : model.selectedTraceSessionId,
		selectActiveRunTrace: research,
		selectFallbackTrace: !research
	};
};

/** The fields whose change reads the state again, as the React `refresh` dependencies did. */
const readKey = (model: AppModel) => `${model.activeWorkspace}\u0000${model.currentResearchRun?.containerId ?? ""}\u0000${model.selectedTraceSessionId ?? ""}`;

/** Polls while the current run, an active run or the selected trace runs. */
const shouldPoll = (model: AppModel): boolean => {
	const selectedTrace = model.traceSessions.find(
		(trace) => trace.id === model.selectedTraceSessionId || trace.containerId === model.selectedTraceSessionId
	);
	return model.currentResearchRun?.status === "running" || (model.info?.activeRuns.length ?? 0) > 0 || selectedTrace?.status === "running";
};

/** The current run, refreshed from the active runs, or closed once its session container is. */
const syncCurrentRun = (model: AppModel): ResearchRunSummary | null => {
	const run = model.currentResearchRun;
	if (run === null) return null;
	const refreshed = model.info?.activeRuns.find((active) => active.id === run.id || active.containerId === run.containerId);
	if (refreshed !== undefined) return refreshed;
	const detail = model.detail;
	const detailMatchesRun = detail !== null && (detail.session.id === run.containerId || detail.container?.id === run.containerId);
	if (!detailMatchesRun) return run;
	// Session containers close with "done" | "error" (container status
	// vocabulary); the run summary uses "completed" | "error".
	if (detail.session.status === "done" || detail.session.status === "error") {
		return { ...run, status: detail.session.status === "done" ? "completed" : "error", completedAt: detail.session.updatedAt };
	}
	return run;
};

/** The selected agent, or the first agent when none is selected or the selected one is gone. */
const syncSelectedAgent = (model: AppModel): string | null => {
	const firstAgent = model.info?.agents[0]?.name ?? null;
	if (firstAgent === null) return model.selectedAgentName;
	const selected = model.selectedAgentName;
	return selected === null || !model.info?.agents.some((agent) => agent.name === selected) ? firstAgent : selected;
};

/** A read answer applied: the data, the selection it settled on, and what follows from them. */
const applyState = (model: AppModel, state: ResearchKernelState): AppModel => {
	const next: AppModel = {
		...model,
		detail: state.detail,
		info: state.info,
		traceSessions: state.traceSessions,
		selectedTraceSessionId: state.selectedTraceSessionId
	};
	const withRun: AppModel = { ...next, currentResearchRun: syncCurrentRun(next) };
	return { ...withRun, selectedAgentName: syncSelectedAgent(withRun) };
};

/** The spans of a detail, built once per detail (React memoized them). */
const spansByDetail = new WeakMap<KernelTraceSessionDetail, KernelTraceViewerProps["spans"]>();
const NO_SPANS: KernelTraceViewerProps["spans"] = [];
const spansOf = (detail: KernelTraceSessionDetail | null): KernelTraceViewerProps["spans"] => {
	if (detail === null) return NO_SPANS;
	let spans = spansByDetail.get(detail);
	if (spans === undefined) {
		spans = buildTraceSpans(detail.events, detail.pi_sessions, detail.agent_runs);
		spansByDetail.set(detail, spans);
	}
	return spans;
};

// ---------------------------------------------------------------------------
// The component
// ---------------------------------------------------------------------------

const AppDef = Html.component({
	name: "App",
	props: AppProps,
	model: AppModel,
	message: AppMessage
});

const toRequestedStartRunForm = (prompt: string) => AppMessage.RequestedStartRunForm({ prompt });
const toSelectedTraceWorkspaceRow = (traceSessionId: string) => AppMessage.SelectedTraceWorkspaceRow({ traceSessionId });
const toRequestedDeleteTraceWorkspaceRow = (traceSessionId: string) => AppMessage.RequestedDeleteTraceWorkspaceRow({ traceSessionId });
const toRequestedSelectedAgentCatalogName = (name: string) => AppMessage.RequestedSelectedAgentCatalogName({ name });

const readOf = (model: AppModel, requestId: number, read = defaultRead(model)) => LoadResearchState.make({ requestId, ...read });

export const AppNoDeps = AppDef.make({
	init: ($) => {
		const model: AppModel = {
			activeWorkspace: $.props.initialWorkspace,
			selectedAgentName: null,
			selectedTraceSessionId: $.props.initialWorkspace === "research" ? null : $.props.initialTraceId,
			detail: null,
			info: null,
			traceSessions: [],
			currentResearchRun: null,
			loading: true,
			startingRun: false,
			deletingTraceId: null,
			error: null,
			styleSettings: $.props.initialStyleSettings,
			requestId: 1
		};
		return $.set(model).run(readOf(model, 1));
	},
	update: ($, message) => {
		/** Sets the next Model, and reads the state again when its workspace, run or selection changed. */
		const settle = (next: AppModel) => {
			if (readKey(next) === readKey($.model)) return $.set(next);
			const requestId = next.requestId + 1;
			const withRead: AppModel = { ...next, requestId, loading: true };
			return $.set(withRead).run(readOf(withRead, requestId));
		};
		switch (message._tag) {
			case "ChangedHistory": {
				const workspace = workspaceFromPathname(message.pathname);
				const step = settle({ ...$.model, activeWorkspace: workspace, selectedTraceSessionId: workspace === "research" ? null : message.traceId });
				return workspace === "research" && message.traceId !== null ? step.run(ReplaceTraceIdInUrl.make({ traceId: null })) : step;
			}
			case "TickedPoll": {
				const requestId = $.model.requestId + 1;
				return $.evolve({ requestId }).run(readOf($.model, requestId));
			}
			case "RequestedLayoutWorkspace":
				return message.workspace === $.model.activeWorkspace
					? $.model
					: settle({ ...$.model, activeWorkspace: message.workspace }).run(PushWorkspacePath.make({ workspace: message.workspace, traceId: null }));
			case "ClickedOpenTrace": {
				const traceId = $.model.selectedTraceSessionId ?? $.model.detail?.session.id ?? null;
				const push = PushWorkspacePath.make({ workspace: "trace", traceId });
				return $.model.activeWorkspace === "trace" ? $.run(push) : settle({ ...$.model, activeWorkspace: "trace" }).run(push);
			}
			case "RequestedLayoutStyleSettings": {
				const settings: ResearchStyleSettings = mergeResearchStyleSettings($.model.styleSettings, message.patch);
				return $.evolve({ styleSettings: settings }).run(StoreStyleSettings.make({ settings }));
			}
			case "RequestedSelectedAgentCatalogName":
				return $.evolve({ selectedAgentName: message.name });
			case "SelectedTraceWorkspaceRow": {
				const requestId = $.model.requestId + 1;
				const next: AppModel = { ...$.model, selectedTraceSessionId: message.traceSessionId, loading: true, error: null, requestId };
				return $.set(next)
					.run(ReplaceTraceIdInUrl.make({ traceId: message.traceSessionId }))
					.run(readOf(next, requestId, { traceSessionId: message.traceSessionId, selectActiveRunTrace: false, selectFallbackTrace: true }));
			}
			case "RequestedDeleteTraceWorkspaceRow": {
				const id = message.traceSessionId;
				const trace = $.model.traceSessions.find((item) => item.id === id || item.containerId === id);
				return $.run(ConfirmDeleteTrace.make({ traceSessionId: id, label: trace?.topic ?? trace?.label ?? id }));
			}
			case "CompletedConfirmDeleteTrace": {
				if (!message.confirmed) return $.model;
				const id = message.traceSessionId;
				const selected = $.model.selectedTraceSessionId;
				const trace = $.model.traceSessions.find((item) => item.id === id || item.containerId === id);
				const deletingSelectedTrace = selected === id || (trace ? trace.id === selected || trace.containerId === selected : false);
				const requestId = $.model.requestId + 1;
				return $.evolve({ deletingTraceId: id, loading: true, error: null, requestId }).run(
					DeleteTrace.make({
						requestId,
						traceSessionId: id,
						keepTraceSessionId: deletingSelectedTrace ? null : selected,
						selectFallbackTrace: deletingSelectedTrace || $.model.activeWorkspace === "trace"
					})
				);
			}
			case "SucceededDeleteTrace": {
				const done: AppModel = { ...$.model, deletingTraceId: null, loading: false };
				return settle(message.requestId === $.model.requestId ? applyState(done, message.state) : done);
			}
			case "FailedDeleteTrace":
				return $.evolve({ deletingTraceId: null, loading: false, error: message.message });
			case "RequestedStartRunForm": {
				const requestId = $.model.requestId + 1;
				return $.evolve({ startingRun: true, error: null, requestId }).run(
					StartResearchRun.make({ requestId, prompt: message.prompt, workspace: $.model.activeWorkspace })
				);
			}
			case "SucceededStartResearchRun": {
				const started: AppModel = { ...$.model, startingRun: false, currentResearchRun: message.run };
				return settle(message.requestId === $.model.requestId ? applyState(started, message.state) : started);
			}
			case "FailedStartResearchRun":
				return $.evolve({ startingRun: false, error: message.message });
			case "SucceededLoadResearchState":
				return message.requestId === $.model.requestId ? settle(applyState({ ...$.model, loading: false }, message.state)) : $.model;
			case "FailedLoadResearchState":
				return message.requestId === $.model.requestId ? $.evolve({ loading: false, error: message.message }) : $.model;
		}
	},
	subscriptions: ({ model }) => [
		Subscription.make(
			"history",
			Stream.unwrap(
				Effect.gen(function* () {
					const history = yield* HistoryEvents;
					return history.moves;
				})
			).pipe(
				Stream.map((move) => AppMessage.ChangedHistory({ pathname: move.pathname, traceId: move.traceId }))
			)
		),
		shouldPoll(model) && Subscription.make("poll", Stream.tick("700 millis").pipe(Stream.drop(1), Stream.map(() => AppMessage.TickedPoll())))
	],
	view: (h, model) => {
		const spans = spansOf(model.detail);
		const traceIcons = model.styleSettings.traceIcons;
		const main =
			model.activeWorkspace === "research"
				? ResearchWorkspace(h, {
						detail: model.detail,
						info: model.info,
						spans,
						traceSessions: model.traceSessions,
						selectedTraceSessionId: model.selectedTraceSessionId,
						currentResearchRun: model.currentResearchRun,
						loading: model.loading,
						startingRun: model.startingRun,
						onStartRun: toRequestedStartRunForm,
						onOpenTrace: AppMessage.ClickedOpenTrace(),
						traceIcons
					})
				: model.activeWorkspace === "trace"
					? TraceWorkspace(h, {
							detail: model.detail,
							spans,
							traceSessions: model.traceSessions,
							selectedTraceSessionId: model.selectedTraceSessionId,
							loading: model.loading,
							deletingTraceId: model.deletingTraceId,
							onTraceSelect: toSelectedTraceWorkspaceRow,
							onTraceDelete: toRequestedDeleteTraceWorkspaceRow,
							traceIcons
						})
					: AgentsWorkspace(h, {
							agents: model.info?.agents,
							detail: model.detail,
							selectedAgentName: model.selectedAgentName,
							onAgentSelect: toRequestedSelectedAgentCatalogName
						});
		return ResearchKernelLayout(h, {
			props: {
				activeWorkspace: model.activeWorkspace,
				styleSettings: model.styleSettings,
				initialStyleOpen: h.props.initialStyleOpen,
				initialStyleRailWidth: h.props.initialStyleRailWidth,
				initialCollapsed: h.props.initialCollapsed,
				shortcut: h.props.shortcut
			},
			onEmit: (event) =>
				event._tag === "RequestedWorkspace"
					? AppMessage.RequestedLayoutWorkspace({ workspace: event.workspace })
					: AppMessage.RequestedLayoutStyleSettings({ patch: event.patch }),
			slots: {
				main: [
					model.error !== null &&
						h.div
							.class("mb-4 rounded border border-destructive/40 bg-destructive/10 px-3.5 py-3 text-ui-lg text-destructive")
							.children(model.error),
					main
				]
			}
		});
	}
});

export const App = AppNoDeps.pipe(
	Component.provide(
		Layer.mergeAll(
			LoadResearchState.layer,
			StartResearchRun.layer,
			ConfirmDeleteTrace.layer,
			DeleteTrace.layer,
			ReplaceTraceIdInUrl.layer,
			PushWorkspacePath.layer,
			StoreStyleSettings.layer,
			HistoryEvents.layer
		)
	)
);
