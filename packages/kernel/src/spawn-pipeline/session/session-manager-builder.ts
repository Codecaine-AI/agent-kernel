import { join } from "node:path";

import { SessionManager } from "@earendil-works/pi-coding-agent";

import type { ResumeToolResultInput } from "../types";
import { appendResumeToolResult } from "./branch-based-resume";

// TODO(port:S-STRUCT) BuildSessionManagerOptions stays a TypeScript type: it uses the imported type SessionManager.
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

// TODO(port:A-FN): buildSessionManager: convertible: no await or throw in try, no runner in reach, no returned Promise
export async function buildSessionManager(
	name: string,
	opts: BuildSessionManagerOptions,
): Promise<SessionManager | undefined> {
	const manager = await openOrCreateSessionManager(name, opts);
	if (manager && opts.resumeFromToolResult) {
		appendResumeToolResult(manager, opts.resumeFromToolResult);
	}
	return manager;
}

// TODO(port:A-FN): openOrCreateSessionManager: it returns `SessionManager.open(existing[0].path, session...`, which may be a Promise
async function openOrCreateSessionManager(
	name: string,
	opts: BuildSessionManagerOptions,
): Promise<SessionManager | undefined> {
	if (opts.sessionManager) return opts.sessionManager;
	if (!opts.containerId || !opts.sessionDir) return undefined;
	if (!opts.piSessionsDir) {
		throw new Error("buildSessionManager requires opts.piSessionsDir when session storage is enabled");
	}
	const sessionsDir = join(opts.piSessionsDir, opts.containerId, name);
	const shouldReuse = Boolean(opts.reuseExistingSession || opts.resumeFromToolResult);
	if (shouldReuse) {
		const existing = await SessionManager.list(opts.sessionDir, sessionsDir);
		if (existing.length > 0) return SessionManager.open(existing[0]!.path, sessionsDir);
	}
	return SessionManager.create(opts.sessionDir, sessionsDir);
}
