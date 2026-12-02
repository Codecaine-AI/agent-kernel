import type { Html } from "@effect/ui/html";
import type { KernelTraceSessionDetail } from "@codecaine-ai/agent-kernel-viewer-core";
import { AgentCatalogViewer, type AgentViewerDefinition } from "@codecaine-ai/agent-kernel-viewer-ui/effect";

import type { ResearchAgentSummary } from "@/shared/types";
import { toAgentViewerDefinitions } from "./agent-viewer-adapter";
import { collectLatestContextPreviews, collectLatestRenderedPrompts } from "./trace-selectors";

export type AgentsWorkspaceArgs<M> = {
	readonly agents: ReadonlyArray<ResearchAgentSummary> | undefined;
	readonly detail: KernelTraceSessionDetail | null;
	readonly selectedAgentName: string | null;
	readonly onAgentSelect: (agentName: string) => M;
};

const NO_AGENTS: ReadonlyArray<ResearchAgentSummary> = [];

/** The viewer definitions, kept by the identity of their inputs: the catalog's props stay equal across renders. */
const definitionsByAgents = new WeakMap<ReadonlyArray<ResearchAgentSummary>, WeakMap<object, AgentViewerDefinition[]>>();
const NO_DETAIL = {};
const agentViewerDefinitionsOf = (
	agents: ReadonlyArray<ResearchAgentSummary>,
	detail: KernelTraceSessionDetail | null
): AgentViewerDefinition[] => {
	let byDetail = definitionsByAgents.get(agents);
	if (byDetail === undefined) {
		byDetail = new WeakMap();
		definitionsByAgents.set(agents, byDetail);
	}
	const key = detail ?? NO_DETAIL;
	let definitions = byDetail.get(key);
	if (definitions === undefined) {
		definitions = toAgentViewerDefinitions([...agents], collectLatestRenderedPrompts(detail), collectLatestContextPreviews(detail));
		byDetail.set(key, definitions);
	}
	return definitions;
};

/**
 * Agents workspace: a single surface — the agent list (navigation) beside the
 * prompt lab shell (pure editor + AGENT/VIEW/PROMPT/DETAILS sidebar). The lab
 * talks to the kernel catalog API — served by the same API server as the trace
 * reads and reached through the Vite `/kernel` proxy, hence the empty baseUrl —
 * and prompt/manifest edits land on disk with live registry hot-swap.
 */
export const AgentsWorkspace = <M>(h: Html.H<M>, { agents, detail, selectedAgentName, onAgentSelect }: AgentsWorkspaceArgs<M>) =>
	h.div
		.class("flex h-[var(--research-workspace-height)] min-h-[var(--research-workspace-min-height)] w-full flex-col")
		.children(
			AgentCatalogViewer(h, {
				props: {
					agents: agentViewerDefinitionsOf(agents ?? NO_AGENTS, detail),
					baseUrl: "",
					selectedName: selectedAgentName,
					className: "h-full"
				},
				onEmit: (event) => (event._tag === "RequestedSelectedName" ? onAgentSelect(event.name) : undefined)
			})
		);
