import { join } from "node:path";

import { SessionManager } from "@earendil-works/pi-coding-agent";

import type { ResumeToolResultInput } from "../types";
import { resumeToolResult } from "./branch-based-resume";
import { Effect } from "effect";

import { attempt, ForeignFailure, fromPromise, runPromise } from "../../lib/run";
import { SpawnAgentError } from "../errors";

export interface BuildSessionManagerOptions {
	sessionManager?: SessionManager | undefined;
	/** Primary grouping identity — namespaces the Pi session storage path. */
	containerId?: string;
	/** Session working directory (SessionManager root). */
	sessionDir?: string | undefined;
	piSessionsDir?: string | undefined;
	reuseExistingSession?: boolean | undefined;
	resumeFromToolResult?: ResumeToolResultInput | undefined;
}

/** The Pi SessionManager of a spawn, or undefined when the spawn stores no session. */
export const sessionManagerFor = Effect.fnUntraced(function* (
	name: string,
	opts: BuildSessionManagerOptions,
): Effect.fn.Return<SessionManager | undefined, SpawnAgentError | ForeignFailure> {
	const manager = yield* openOrCreateSessionManager(name, opts);
	if (manager && opts.resumeFromToolResult) {
		yield* resumeToolResult(manager, opts.resumeFromToolResult);
	}
	return manager;
});

/** The Promise API of sessionManagerFor. */
export function buildSessionManager(name: string, opts: BuildSessionManagerOptions): Promise<SessionManager | undefined> {
	return runPromise(sessionManagerFor(name, opts));
}

const openOrCreateSessionManager = Effect.fnUntraced(function* (
	name: string,
	opts: BuildSessionManagerOptions,
): Effect.fn.Return<SessionManager | undefined, SpawnAgentError | ForeignFailure> {
	if (opts.sessionManager) return opts.sessionManager;
	if (!opts.containerId || !opts.sessionDir) return undefined;
	if (!opts.piSessionsDir) {
		return yield* new SpawnAgentError({
			message: "buildSessionManager requires opts.piSessionsDir when session storage is enabled",
		});
	}
	const sessionDir = opts.sessionDir;
	const sessionsDir = join(opts.piSessionsDir, opts.containerId, name);
	const shouldReuse = Boolean(opts.reuseExistingSession || opts.resumeFromToolResult);
	if (shouldReuse) {
		const existing = yield* fromPromise("SessionManager.list", () => SessionManager.list(sessionDir, sessionsDir));
		if (existing.length > 0) return yield* attempt("SessionManager.open", () => SessionManager.open(existing[0]!.path, sessionsDir));
	}
	return yield* attempt("SessionManager.create", () => SessionManager.create(sessionDir, sessionsDir));
});
