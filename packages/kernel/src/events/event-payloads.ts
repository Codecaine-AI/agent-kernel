import type {
	ContextBuildCompletedData,
	ContextBuildStartedData,
	ContextInputResolvedData,
	SystemPromptResolvedData,
} from "@codecaine-ai/agent-kernel-protocol";

// TODO(port:S-ALIAS) SystemPromptResolvedInput stays a TypeScript type: it uses the imported type SystemPromptResolvedData.
export type SystemPromptResolvedInput = SystemPromptResolvedData;
// TODO(port:S-ALIAS) ContextBuildStartedInput stays a TypeScript type: it uses the imported type ContextBuildStartedData.
export type ContextBuildStartedInput = ContextBuildStartedData;
// TODO(port:S-ALIAS) ContextInputResolvedInput stays a TypeScript type: it uses the imported type ContextInputResolvedData.
export type ContextInputResolvedInput = ContextInputResolvedData;
// TODO(port:S-ALIAS) ContextBuildCompletedInput stays a TypeScript type: it uses the imported type ContextBuildCompletedData.
export type ContextBuildCompletedInput = ContextBuildCompletedData;

export type {
	ContextBuildCompletedData,
	ContextBuildStartedData,
	ContextInputResolvedData,
	SystemPromptResolvedData,
};
