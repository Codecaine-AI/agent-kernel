/**
 * Thin app binding over the SHARED KernelTraceWorkspace: this file only maps
 * the research app's data (trace sessions, detail, delete rules) onto the
 * workspace's props. All list/drill-in/split UX lives in
 * @codecaine-ai/agent-kernel-viewer-shell.
 */
import type { Html } from "@effect/ui/html";
import type { KernelTraceSessionDetail, KernelTraceSessionSummary } from "@codecaine-ai/agent-kernel-viewer-core";
import { DoctorPanel } from "@codecaine-ai/agent-kernel-viewer-ui/effect";
import {
	KernelTraceWorkspace,
	type KernelTraceViewerProps,
	type TraceIconSettings,
	type TraceWorkspaceDetail,
	type TraceWorkspaceRow,
	type TraceWorkspaceUsageData
} from "@codecaine-ai/agent-kernel-viewer-shell/effect";

import { KERNEL_TRACE_API_BASE } from "@/shared/api";
import { isSelectedTrace, traceStatusClass } from "@/shared/trace-ui";
import { isActiveTrace, sessionLabelOf } from "./utils";

export type TraceWorkspaceArgs<M> = {
	readonly detail: KernelTraceSessionDetail | null;
	readonly spans: KernelTraceViewerProps["spans"];
	readonly traceSessions: ReadonlyArray<KernelTraceSessionSummary>;
	readonly selectedTraceSessionId: string | null;
	readonly loading: boolean;
	readonly deletingTraceId: string | null;
	readonly onTraceSelect: (traceSessionId: string) => M;
	readonly onTraceDelete: (traceSessionId: string) => M;
	readonly traceIcons: TraceIconSettings;
};

const LABELS = { listTitle: "Traces", countNoun: "database trace", rowColumnLabel: "Research" };

const traceWorkspaceRows = (
	traceSessions: ReadonlyArray<KernelTraceSessionSummary>,
	deletingTraceId: string | null
): ReadonlyArray<TraceWorkspaceRow> =>
	traceSessions.map((trace) => ({
		id: trace.id,
		title: trace.topic ?? trace.label,
		subtitle: `Session ${sessionLabelOf(trace)}`,
		status: trace.status,
		deleteDisabled: isActiveTrace(trace.status),
		deleting: deletingTraceId === trace.id || deletingTraceId === trace.containerId
	}));

const traceWorkspaceDetail = (
	detail: KernelTraceSessionDetail,
	selectedTrace: KernelTraceSessionSummary | null
): TraceWorkspaceDetail => ({
	id: selectedTrace?.id ?? detail.session.id,
	title: selectedTrace?.topic ?? selectedTrace?.label ?? "Trace",
	status: selectedTrace?.status ?? detail.session.status ?? "unknown",
	subtitle: selectedTrace ? `Session ${sessionLabelOf(selectedTrace)}` : null
});

/** The badge classes of each status the rows and the detail show. */
const statusClassesOf = (rows: ReadonlyArray<TraceWorkspaceRow>, detail: TraceWorkspaceDetail | null): Record<string, string> => {
	const classes: Record<string, string> = {};
	for (const status of [...rows.map((row) => row.status), ...(detail?.status === undefined ? [] : [detail.status])]) {
		classes[status] ??= traceStatusClass(status);
	}
	return classes;
};

/** The usage data of a detail, kept by its identity so the workspace's props stay equal across renders. */
const usageByDetail = new WeakMap<KernelTraceSessionDetail, TraceWorkspaceUsageData>();
const usageDataOf = (detail: KernelTraceSessionDetail): TraceWorkspaceUsageData => {
	let usage = usageByDetail.get(detail);
	if (usage === undefined) {
		usage = { container: detail.container ?? null, runs: detail.agent_runs, sessions: detail.pi_sessions };
		usageByDetail.set(detail, usage);
	}
	return usage;
};

export const TraceWorkspace = <M>(h: Html.H<M>, args: TraceWorkspaceArgs<M>) => {
	const { detail, spans, traceSessions, selectedTraceSessionId, loading, deletingTraceId, onTraceSelect, onTraceDelete, traceIcons } = args;
	const rows = traceWorkspaceRows(traceSessions, deletingTraceId);
	const selectedTrace = traceSessions.find((trace) => isSelectedTrace(trace, selectedTraceSessionId, detail)) ?? null;
	const workspaceDetail = detail === null ? null : traceWorkspaceDetail(detail, selectedTrace);
	return KernelTraceWorkspace(h, {
		props: {
			rows,
			selectedRowId: selectedTrace?.id ?? null,
			detail: workspaceDetail,
			spans,
			loading,
			handlesDelete: true,
			statusClasses: statusClassesOf(rows, workspaceDetail),
			...(detail === null ? {} : { usageData: usageDataOf(detail) }),
			apiBase: KERNEL_TRACE_API_BASE,
			iconSide: traceIcons.side,
			iconStyle: traceIcons.style,
			labels: LABELS,
			hasListExtras: true
		},
		onEmit: (event) =>
			event._tag === "Selected" ? onTraceSelect(event.rowId) : event._tag === "RequestedDelete" ? onTraceDelete(event.rowId) : undefined,
		slots: { listExtras: DoctorPanel(h, { props: { endpoint: "/api/doctor" } }) }
	});
};
