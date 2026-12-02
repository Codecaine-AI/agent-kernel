import { newSpanId, type TraceEventIds } from "@codecaine-ai/agent-kernel-protocol";

import {
	createSpawnLifecycleEmitter,
	type LifecycleEmitter,
	type KernelLoggerLike,
} from "../../events";
import { runContextStore, traceIdsOf } from "../../run-context";
import type { TraceWriterSink } from "../../subagents/types";

export type { LifecycleEmitter, KernelLoggerLike };

// TODO(port:S-STRUCT) ResolveLifecycleEmitterOptions stays a TypeScript type: it uses the imported type TraceWriterSink.
export interface ResolveLifecycleEmitterOptions {
	traceWriter?: TraceWriterSink | undefined;
	/**
	 * Envelope identity for the spawn being traced. When omitted, identity is
	 * read from the ambient run context (currentTraceIds semantics).
	 */
	ids?: TraceEventIds;
	logger?: KernelLoggerLike | undefined;
}

export function resolveLifecycleEmitter(
	agentName: string,
	opts: ResolveLifecycleEmitterOptions = {},
): LifecycleEmitter | null {
	const store = runContextStore.getStore();
	const traceWriter = opts.traceWriter ?? store?.traceWriter;
	const ids = opts.ids ?? (store ? traceIdsOf(store) : undefined);
	if (!traceWriter || !ids) return null;
	return createSpawnLifecycleEmitter({
		ids,
		agentName,
		traceWriter,
		spawnSpanId: newSpanId(),
		logger: opts.logger,
	});
}
