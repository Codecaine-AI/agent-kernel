import { defineSpawnerTool } from "@codecaine-ai/agent-kernel/agent-definition";
import { Type } from "typebox";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Data, Effect, Schema } from "effect";

import { invariant } from "../lib/invariant";
import { fromPromise, runPromise } from "../lib/run";

/** A spawn_scouts call with no assignment. */
class ScoutAssignmentError extends Data.TaggedError("ScoutAssignmentError")<{ readonly message: string }> {}

export const ToolTextResult = Schema.Struct({
  content: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.Struct({ type: Schema.mutableKey(Schema.Literal("text")), text: Schema.mutableKey(Schema.String) })))),
  details: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)))
})
export type ToolTextResult = typeof ToolTextResult.Type

export const ToolResponse = Schema.Struct({
  text: Schema.mutableKey(Schema.String),
  details: Schema.mutableKey(Schema.Record(Schema.String, Schema.mutableKey(Schema.Unknown)))
})
export type ToolResponse = typeof ToolResponse.Type

export const ContextSnapshot = Schema.Struct({
  text: Schema.mutableKey(Schema.String),
  files: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.Struct({ path: Schema.mutableKey(Schema.String), bytes: Schema.mutableKey(Schema.Number), truncated: Schema.mutableKey(Schema.Boolean) }))))
})
export type ContextSnapshot = typeof ContextSnapshot.Type

export interface SimpleResearchToolRuntime {
	readContextSnapshot(paths?: string[]): ContextSnapshot;
	reviewResearchReports(question?: string): ToolResponse;
	writeResearchReport(title: string | undefined, content: string): ToolResponse;
	writeFinalReport(title: string | undefined, content: string): ToolResponse;
}

export type SimpleResearchAgentRegisterFn = (
	pi: ExtensionAPI,
	runtime?: SimpleResearchToolRuntime
) => void | Promise<void>;

function requireRuntime(runtime: SimpleResearchToolRuntime | undefined): SimpleResearchToolRuntime {
	invariant(runtime, "Simple Research Kernel private tool runtime was not provided by the app adapter.");
	return runtime;
}

function toolTextResult(text: string, details: Record<string, unknown>): ToolTextResult {
	return {
		content: [{ type: "text", text }],
		details
	};
}

function normalizeScoutArguments(args: unknown): { assignments: Array<{ focus: string; prompt?: string }> } {
	const normalizeOne = (value: unknown): { focus: string; prompt?: string } => {
		if (typeof value === "string") return { focus: value, prompt: value };
		if (value && typeof value === "object") {
			const record = value as Record<string, unknown>;
			const focus = record.focus ?? record.assignment ?? record.question ?? record.prompt;
			const prompt = record.prompt ?? record.assignment ?? record.focus ?? record.question;
			return {
				focus: String(focus ?? prompt ?? "Research assignment"),
				...(prompt == null ? {} : { prompt: String(prompt) })
			};
		}
		return { focus: "Research assignment" };
	};

	if (Array.isArray(args)) return { assignments: args.map(normalizeOne) };
	if (args && typeof args === "object") {
		const record = args as Record<string, unknown>;
		const raw = record.assignments ?? record.scouts ?? record.prompts ?? record.questions;
		if (Array.isArray(raw)) return { assignments: raw.map(normalizeOne) };
		if (typeof raw === "string") return { assignments: [normalizeOne(raw)] };
		if (record.focus || record.prompt || record.assignment || record.question) {
			return { assignments: [normalizeOne(record)] };
		}
	}
	return { assignments: [] };
}

export function registerReadContextTool(
	pi: ExtensionAPI,
	runtime?: SimpleResearchToolRuntime
): void {
	// TODO(port:A-CALLBACK): execute: convertible: no await or throw in try, no runner in reach, no returned Promise
	pi.registerTool({
		name: "read_context",
		label: "Read context",
		description:
			"Read local research memory files, including the brief, source notes, scout reports, and final reports.",
		promptSnippet: "Read the local research context from working memory.",
		parameters: Type.Object({
			paths: Type.Optional(Type.Array(Type.String()))
		}),
		executionMode: "sequential",
		execute: async (_toolCallId, params) => {
			const snapshot = requireRuntime(runtime).readContextSnapshot(params.paths);
			return toolTextResult(snapshot.text, {
				files: snapshot.files
			});
		}
	});
}

/** Prompt variables the catalog agents declare (see their agent.json files). */
const RESEARCH_MEMORY_DIR = "research-memory";
const RESEARCH_PHASE = "research";

function subagentVariables(focus: string): Record<string, unknown> {
	return {
		researchMemoryDir: RESEARCH_MEMORY_DIR,
		phase: RESEARCH_PHASE,
		focus
	};
}

/**
 * Scout fan-out as a first-class spawner tool (D77): the tool declares that
 * it may dispatch exactly the "source-scout" agent, and the kernel-injected
 * `dispatch` handle enforces that allowlist and forwards parentToolUseId,
 * trigger, and run-context identity automatically.
 */
export function createSpawnScoutsTool(toolName: "spawn_research_scouts" | "spawn_followup_scouts") {
	// TODO(port:A-CALLBACK): execute: convertible: no await or throw in try, no runner in reach, no returned Promise
	return defineSpawnerTool({
		name: toolName,
		label: toolName === "spawn_research_scouts" ? "Spawn research scouts" : "Spawn follow-up scouts",
		description:
			"Spawn one or more source-scout agents, wait for them to finish, and return their completion summaries.",
		promptSnippet: "Spawn source-scout subagents for focused research assignments.",
		parameters: Type.Object({
			assignments: Type.Array(
				Type.Object({
					focus: Type.String(),
					prompt: Type.Optional(Type.String())
				}),
				{ minItems: 1 }
			)
		}),
		spawns: ["source-scout"],
		prepareArguments: (args) => normalizeScoutArguments(args),
		execute: (_toolCallId, params, { dispatch }) =>
			runPromise(
				Effect.gen(function* () {
					const assignments = params.assignments.map((assignment) => ({
						focus: assignment.focus,
						prompt: assignment.prompt ?? assignment.focus
					}));
					if (assignments.length === 0) {
						return yield* new ScoutAssignmentError({ message: `${toolName} requires at least one scout assignment.` });
					}
					const records = yield* fromPromise("dispatch source scouts", () =>
						Promise.all(
							assignments.map((assignment) =>
								dispatch("source-scout", assignment.prompt, {
									description: assignment.focus,
									displayLabel: "Source Scout",
									variables: subagentVariables(assignment.prompt)
								})
							)
						)
					);
					const summary = records
						.map((record, index) => {
							const result = record.result?.trim() || record.error || record.status;
							return `${index + 1}. ${record.status}: ${result}`;
						})
						.join("\n");
					return toolTextResult(`Completed ${records.length} source-scout run(s).\n${summary}`, {
						records: records.map((record) => ({
							id: record.id,
							status: record.status,
							result: record.result,
							error: record.error
						}))
					});
				})
			)
	});
}

export function registerReviewReportsTool(
	pi: ExtensionAPI,
	runtime?: SimpleResearchToolRuntime
): void {
	// TODO(port:A-CALLBACK): execute: convertible: no await or throw in try, no runner in reach, no returned Promise
	pi.registerTool({
		name: "review_research_reports",
		label: "Review research reports",
		description: "Read scout reports from working memory and summarize coverage, gaps, and report paths.",
		promptSnippet: "Review completed source-scout reports before deciding whether more scouting is needed.",
		parameters: Type.Object({
			question: Type.Optional(Type.String())
		}),
		executionMode: "sequential",
		execute: async (_toolCallId, params) => {
			const response = requireRuntime(runtime).reviewResearchReports(params.question);
			return toolTextResult(response.text, response.details);
		}
	});
}

// TODO(port:A-CALLBACK): execute: convertible: no await or throw in try, no runner in reach, no returned Promise
/** Final synthesis as a spawner tool scoped to the "report-writer" agent. */
export const queueReportWriterTool = defineSpawnerTool({
	name: "queue_report_writer",
	label: "Queue report writer",
	description: "Spawn the report-writer agent, wait for it to write the final report, and return the writer output.",
	promptSnippet: "Queue the report-writer subagent for final synthesis.",
	parameters: Type.Object({
		focus: Type.String()
	}),
	spawns: ["report-writer"],
	prepareArguments: (args) => {
		if (typeof args === "string") return { focus: args };
		if (args && typeof args === "object" && "prompt" in args && !("focus" in args)) {
			return { focus: String((args as { prompt: unknown }).prompt) };
		}
		return args as { focus: string };
	},
	execute: async (_toolCallId, params, { dispatch }) => {
		const record = await dispatch("report-writer", params.focus, {
			description: "Write the final research report",
			displayLabel: "Report Writer",
			variables: subagentVariables(params.focus)
		});
		const result = record.result?.trim() || record.error || record.status;
		return toolTextResult(`Report writer ${record.status}.\n\n${result}`, {
			id: record.id,
			status: record.status,
			result: record.result,
			error: record.error
		});
	}
});

export function registerWriteResearchReportTool(
	pi: ExtensionAPI,
	runtime?: SimpleResearchToolRuntime
): void {
	// TODO(port:A-CALLBACK): execute: convertible: no await or throw in try, no runner in reach, no returned Promise
	pi.registerTool({
		name: "write_research_report",
		label: "Write research report",
		description:
			"Write one source-scout markdown report into the active research session's research-memory/scout-reports directory.",
		promptSnippet: "Persist a source-scout markdown report.",
		parameters: Type.Object({
			title: Type.Optional(Type.String()),
			content: Type.String()
		}),
		executionMode: "sequential",
		execute: async (_toolCallId, params) => {
			const response = requireRuntime(runtime).writeResearchReport(params.title, params.content);
			return toolTextResult(response.text, response.details);
		}
	});
}

export function registerWriteReportTool(
	pi: ExtensionAPI,
	runtime?: SimpleResearchToolRuntime
): void {
	// TODO(port:A-CALLBACK): execute: convertible: no await or throw in try, no runner in reach, no returned Promise
	pi.registerTool({
		name: "write_report",
		label: "Write report",
		description:
			"Write the final markdown report into the active research session's research-memory/reports directory.",
		promptSnippet: "Persist the final research report.",
		parameters: Type.Object({
			title: Type.Optional(Type.String()),
			content: Type.String()
		}),
		executionMode: "sequential",
		execute: async (_toolCallId, params) => {
			const response = requireRuntime(runtime).writeFinalReport(params.title, params.content);
			return toolTextResult(response.text, response.details);
		}
	});
}
