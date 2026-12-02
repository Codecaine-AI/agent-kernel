import { invariant } from "../../lib/invariant";
import type { AgentRegistry } from "./types";

let instance: AgentRegistry | null = null;

export function initAgentRegistry(registry: AgentRegistry): AgentRegistry {
	invariant(
		!instance,
		"initAgentRegistry: already initialised; call __resetAgentRegistryForTests first if intentional",
	);
	instance = registry;
	return instance;
}

export function getAgentRegistry(): AgentRegistry {
	invariant(
		instance,
		"AgentRegistry not initialized; call initAgentRegistry() during boot before handling requests",
	);
	return instance;
}

export function __resetAgentRegistryForTests(): void {
	instance = null;
}
