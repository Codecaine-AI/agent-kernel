/**
 * Kernel catalog API (Phase 5) — an Elysia route factory over a
 * KernelCatalogService. Serves the KERNEL_CATALOG_PATHS contract (see
 * @codecaine-ai/agent-kernel-viewer-core api.ts — the paths are duplicated here because
 * the kernel does not depend on the viewer):
 *
 *   GET  <prefix>/catalog/agents                       registry listing
 *   GET  <prefix>/catalog/agents/:name                 manifest + prompt + validation
 *   PUT  <prefix>/catalog/agents/:name/prompt          body: PromptDocument (legacy)
 *                                                      or { document, expectedHash? }
 *   PUT  <prefix>/catalog/agents/:name/manifest        body: { description?, model? }
 *   GET  <prefix>/catalog/agents/:name/revisions       history (hash, source, date)
 *   GET  <prefix>/catalog/agents/:name/revisions/:hash/document
 *   GET  <prefix>/catalog/agents/:name/revisions/:hash/stats
 *   GET  <prefix>/catalog/agents/:name/fixtures/:fixtureId/state-preview
 *
 * The PUT mutates catalog files on disk, so it answers 403 unless writes are
 * enabled (local-dev trust model): production harnesses ship read-only
 * catalogs and never pass allowWrites.
 */
import { Elysia } from "elysia";

import { createKernelCatalogAnnotationsApi } from "./catalog-annotations-api";
import type { KernelCatalogService } from "./catalog-service";
import { createKernelPromptEditSessionApi } from "./prompt-edit-session-api";
import type { PromptEditSessionService } from "./prompt-edit-session/service";

// TODO(port:S-STRUCT) CreateKernelCatalogApiOptions stays a TypeScript type: it uses the imported type PromptEditSessionService.
export interface CreateKernelCatalogApiOptions {
	prefix?: string;
	/** Overrides the service's write gate when provided. */
	allowWrites?: boolean;
	/**
	 * Mounts the prompt-edit session routes (prompt-edit-session-api.ts) on
	 * the same prefix when a session service is provided (Phase 2).
	 */
	promptEditSessions?: PromptEditSessionService;
}

function normalizePrefix(prefix: string): string {
	if (prefix === "/") return "";
	return prefix.startsWith("/") ? prefix : `/${prefix}`;
}

function promptSaveInput(body: unknown):
	| { document: unknown; expectedHash?: string }
	| { errors: string[] } {
	if (
		typeof body !== "object" ||
		body === null ||
		Array.isArray(body) ||
		!("document" in body)
	) {
		// Backwards compatibility: the original route accepted a raw
		// PromptDocument as its body.
		return { document: body };
	}

	const request = body as Record<string, unknown>;
	if (request.expectedHash !== undefined && typeof request.expectedHash !== "string") {
		return { errors: ["expectedHash: expected a string"] };
	}
	return {
		document: request.document,
		...(request.expectedHash === undefined
			? {}
			: { expectedHash: request.expectedHash as string }),
	};
}

export function createKernelCatalogApi(
	service: KernelCatalogService,
	options: CreateKernelCatalogApiOptions = {},
) {
	const prefix = normalizePrefix(options.prefix ?? "/kernel");
	const allowWrites = options.allowWrites ?? service.allowWrites;

	const promptEditSessionsApi = options.promptEditSessions
		? createKernelPromptEditSessionApi(options.promptEditSessions, {
				prefix: options.prefix,
				allowWrites,
			})
		: new Elysia();

	// TODO(port:A-CALLBACK): get callback: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
	// TODO(port:A-CALLBACK): put callback: it awaits or throws inside `try`, and a failed `yield*` never reaches `catch` or `finally`
	return new Elysia()
		.use(createKernelCatalogAnnotationsApi(service, { prefix: options.prefix, allowWrites }))
		.use(promptEditSessionsApi)
		.get(`${prefix}/catalog/agents`, async ({ set }) => {
			try {
				return { agents: await service.listAgents() };
			} catch (error) {
				console.error("Error listing kernel catalog agents:", error);
				set.status = 500;
				return { error: "Failed to list kernel catalog agents" };
			}
		})
		.get(`${prefix}/catalog/agents/:name`, async ({ params, set }) => {
			try {
				const detail = await service.getAgentDetail(params.name);
				if (!detail) {
					set.status = 404;
					return { error: `Agent ${params.name} not found in catalog` };
				}
				return detail;
			} catch (error) {
				console.error("Error fetching kernel catalog agent:", error);
				set.status = 500;
				return { error: "Failed to fetch kernel catalog agent" };
			}
		})
		.put(`${prefix}/catalog/agents/:name/prompt`, async ({ params, body, set }) => {
			if (!allowWrites) {
				set.status = 403;
				return {
					error:
						"Catalog writes are disabled — the kernel is not running in dev mode",
				};
			}
			try {
				const input = promptSaveInput(body);
				if ("errors" in input) {
					set.status = 400;
					return { errors: input.errors };
				}
				const result = await service.savePrompt(
					params.name,
					input.document,
					input.expectedHash,
				);
				if (result === null) {
					set.status = 404;
					return { error: `Agent ${params.name} not found in catalog` };
				}
				if (!result.ok) {
					if ("currentHash" in result) {
						set.status = 409;
						return { currentHash: result.currentHash };
					}
					set.status = result.committed ? 500 : 400;
					return {
						errors: result.errors,
						...(result.committed
							? { committed: true, hash: result.hash }
							: {}),
					};
				}
				return { hash: result.hash };
			} catch (error) {
				console.error("Error saving kernel catalog prompt:", error);
				set.status = 500;
				return { error: "Failed to save kernel catalog prompt" };
			}
		})
		.put(`${prefix}/catalog/agents/:name/manifest`, async ({ params, body, set }) => {
			if (!allowWrites) {
				set.status = 403;
				return {
					error:
						"Catalog writes are disabled — the kernel is not running in dev mode",
				};
			}
			try {
				const result = await service.saveManifest(params.name, body);
				if (result === null) {
					set.status = 404;
					return { error: `Agent ${params.name} not found in catalog` };
				}
				if (!result.ok) {
					set.status = 400;
					return { errors: result.errors };
				}
				return { manifest: result.manifest };
			} catch (error) {
				console.error("Error saving kernel catalog manifest:", error);
				set.status = 500;
				return { error: "Failed to save kernel catalog manifest" };
			}
		})
		.get(`${prefix}/catalog/agents/:name/revisions`, async ({ params, set }) => {
			try {
				const revisions = await service.listRevisions(params.name);
				if (revisions === null) {
					set.status = 404;
					return { error: `Agent ${params.name} not found in catalog` };
				}
				return { revisions };
			} catch (error) {
				console.error("Error listing kernel prompt revisions:", error);
				set.status = 500;
				return { error: "Failed to list kernel prompt revisions" };
			}
		})
		.get(
			`${prefix}/catalog/agents/:name/revisions/:hash/document`,
			async ({ params, set }) => {
				try {
					const revision = await service.getRevisionDocument(
						params.name,
						params.hash,
					);
					if (revision === null) {
						set.status = 404;
						return {
							error: `Prompt revision ${params.hash} not found for agent ${params.name}`,
						};
					}
					return revision;
				} catch (error) {
					console.error("Error fetching kernel prompt revision document:", error);
					set.status = 500;
					return { error: "Failed to fetch kernel prompt revision document" };
				}
			},
		)
		.get(
			`${prefix}/catalog/agents/:name/revisions/:hash/stats`,
			async ({ params, set }) => {
				try {
					const stats = await service.getRevisionStats(params.name, params.hash);
					if (stats === null) {
						set.status = 404;
						return { error: `Agent ${params.name} not found in catalog` };
					}
					return stats;
				} catch (error) {
					console.error("Error fetching kernel prompt revision stats:", error);
					set.status = 500;
					return { error: "Failed to fetch kernel prompt revision stats" };
				}
			},
		)
		.get(
			`${prefix}/catalog/agents/:name/fixtures/:fixtureId/state-preview`,
			async ({ params, set }) => {
				try {
					const preview = await service.getStatePreview(
						params.name,
						params.fixtureId,
					);
					if (preview === null) {
						set.status = 404;
						return {
							error: `Fixture ${params.fixtureId} not found for agent ${params.name}`,
						};
					}
					return preview;
				} catch (error) {
					console.error("Error building kernel state preview:", error);
					set.status = 500;
					return { error: "Failed to build kernel state preview" };
				}
			},
		);
}
