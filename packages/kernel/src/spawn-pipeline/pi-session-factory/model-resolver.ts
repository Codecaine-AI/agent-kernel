import { Schema } from "effect"

export const ModelEntryLike = Schema.Struct({
  id: Schema.mutableKey(Schema.String),
  name: Schema.mutableKey(Schema.optionalKey(Schema.String)),
  provider: Schema.mutableKey(Schema.String)
})
export type ModelEntryLike = typeof ModelEntryLike.Type

export interface ModelRegistryLike<TModel extends ModelEntryLike = ModelEntryLike> {
	find(provider: string, modelId: string): TModel | undefined;
	getAvailable?(): TModel[];
	getAll?(): TModel[];
}

export function resolveModel<TModel extends ModelEntryLike>(
	input: string,
	registry: ModelRegistryLike<TModel>,
): TModel | string {
	const all = registry.getAvailable?.() ?? registry.getAll?.() ?? [];
	const availableSet = new Set(all.map((m) => `${m.provider}/${m.id}`.toLowerCase()));

	const slashIdx = input.indexOf("/");
	if (slashIdx !== -1) {
		const provider = input.slice(0, slashIdx);
		const modelId = input.slice(slashIdx + 1);
		if (availableSet.has(input.toLowerCase())) {
			const found = registry.find(provider, modelId);
			if (found) return found;
		}
	}

	const query = input.toLowerCase();
	let bestMatch: TModel | undefined;
	let bestScore = 0;

	for (const m of all) {
		const id = m.id.toLowerCase();
		const name = (m.name ?? m.id).toLowerCase();
		const full = `${m.provider}/${m.id}`.toLowerCase();

		let score = 0;
		if (id === query || full === query) {
			score = 100;
		} else if (id.includes(query) || full.includes(query)) {
			score = 60 + (query.length / id.length) * 30;
		} else if (name.includes(query)) {
			score = 40 + (query.length / name.length) * 20;
		} else if (
			query
				.split(/[\s\-/]+/)
				.every(
					(part) =>
						id.includes(part) ||
						name.includes(part) ||
						m.provider.toLowerCase().includes(part),
				)
		) {
			score = 20;
		}

		if (score > bestScore) {
			bestScore = score;
			bestMatch = m;
		}
	}

	if (bestMatch && bestScore >= 20) {
		const found = registry.find(bestMatch.provider, bestMatch.id);
		if (found) return found;
	}

	const modelList = all
		.map((m) => `  ${m.provider}/${m.id}`)
		.sort()
		.join("\n");
	return `Model not found: "${input}".\n\nAvailable models:\n${modelList}`;
}
