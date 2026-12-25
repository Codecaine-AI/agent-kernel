export const DEFAULT_MAX_BACKGROUND_AGENTS = 4;

/** The background limit in use: a whole number of at least 1, or the default for no number. */
export function normalizeBackgroundAgentLimit(limit: number | undefined): number {
	if (limit === undefined) return DEFAULT_MAX_BACKGROUND_AGENTS;
	if (!Number.isFinite(limit)) return DEFAULT_MAX_BACKGROUND_AGENTS;
	return Math.max(1, Math.floor(limit));
}
