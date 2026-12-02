/**
 * text.ts — Inline-string loader.
 *
 * Carries a literal string baked into an agent's context manifest. Cannot fail
 * — empty content resolves to status='empty'; any other content to status='ok'.
 */

import { hashContent } from "./catalog";
import type { Loader, TextLoaderDeclaration } from "./types";

// Port note: these stay async functions over the Promise APIs they await (the db, Pi, the file system, the ported facades). They have no failure of their own; a rejection reaches the caller unchanged.

export const textLoader: Loader<TextLoaderDeclaration> = {
	kind: "text",
	resolve: async (decl) => {
		const content = decl.content;
		if (!content) {
			return { status: "empty", content: "", bytes: 0, hash: hashContent("") };
		}
		return {
			status: "ok",
			content,
			bytes: Buffer.byteLength(content, "utf8"),
			hash: hashContent(content),
		};
	},
};

export default textLoader;
