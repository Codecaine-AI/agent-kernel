import { Schema } from "effect"

/**
 * types.ts — Loader contract surface for the v1 context-builder loader catalog.
 *
 * Each LoaderDeclaration variant names a loader kind plus the parameters that
 * kind consumes. A Loader resolves one declaration to a LoaderResult; the
 * Context Builder (CP4) walks an agent's declared context manifest, dispatches
 * each declaration to the catalog, and composes the returned content strings.
 *
 * LoaderResolveContext is intentionally narrow — cwd + activeSessionDir is the
 * minimum CP3's six loaders need. CP4 can widen it (or pass a superset) without
 * breaking this module.
 */

export const FileLoaderDeclaration = Schema.Struct({
  kind: Schema.mutableKey(Schema.Literal("file")),
  path: Schema.mutableKey(Schema.String)
})
export type FileLoaderDeclaration = typeof FileLoaderDeclaration.Type

export const DirectoryLoaderDeclaration = Schema.Struct({
  kind: Schema.mutableKey(Schema.Literal("directory")),
  pattern: Schema.mutableKey(Schema.String),
  extensions: Schema.mutableKey(Schema.optional(Schema.mutable(Schema.Array(Schema.String))))
})
export type DirectoryLoaderDeclaration = typeof DirectoryLoaderDeclaration.Type

export const SkillLoaderMode = Schema.Literals(["force", "dynamic"])
export type SkillLoaderMode = typeof SkillLoaderMode.Type

// `mode` omitted ⇒ treated as "dynamic" (progressive disclosure default).
export const SkillLoaderDeclaration = Schema.Struct({
  kind: Schema.mutableKey(Schema.Literal("skill")),
  name: Schema.mutableKey(Schema.String),
  mode: Schema.mutableKey(Schema.optional(SkillLoaderMode))
})
export type SkillLoaderDeclaration = typeof SkillLoaderDeclaration.Type

export const CommandLoaderDeclaration = Schema.Struct({
  kind: Schema.mutableKey(Schema.Literal("command")),
  command: Schema.mutableKey(Schema.String),
  args: Schema.mutableKey(Schema.optional(Schema.mutable(Schema.Array(Schema.String)))),
  timeoutMs: Schema.mutableKey(Schema.optional(Schema.Number))
})
export type CommandLoaderDeclaration = typeof CommandLoaderDeclaration.Type

export const TextLoaderDeclaration = Schema.Struct({
  kind: Schema.mutableKey(Schema.Literal("text")),
  content: Schema.mutableKey(Schema.String),
  label: Schema.mutableKey(Schema.optional(Schema.String))
})
export type TextLoaderDeclaration = typeof TextLoaderDeclaration.Type

export const KernelLoaderDeclaration = Schema.Union([FileLoaderDeclaration, DirectoryLoaderDeclaration, SkillLoaderDeclaration, CommandLoaderDeclaration, TextLoaderDeclaration])
export type KernelLoaderDeclaration = typeof KernelLoaderDeclaration.Type

// TODO(port:S-STRUCT) CustomLoaderDeclaration stays a TypeScript type: it mixes an index signature with named keys.
export interface CustomLoaderDeclaration {
	kind: string;
	[key: string]: unknown;
}

// TODO(port:S-ALIAS) LoaderDeclaration stays a TypeScript type: it uses CustomLoaderDeclaration, which stays a TypeScript type.
export type LoaderDeclaration =
	| KernelLoaderDeclaration
	| CustomLoaderDeclaration;

export type LoaderOfKind<K extends LoaderDeclaration["kind"]> = Extract<
	LoaderDeclaration,
	{ kind: K }
>;

// TODO(port:S-STRUCT) LoaderResolveContext stays a TypeScript type: it uses `Record<string, any> & { _syntheticState?: Record<string, unknown> }`, which has no exact Schema.
export interface LoaderResolveContext {
	cwd: string;
	activeSessionDir?: string;
	/** Primary grouping identity (container) for app-defined loaders. */
	containerId?: string | undefined;
	/** Pre-fetched session data — synthetic sessions set _syntheticState to bypass DB. */
	sessionData?: Record<string, any> & { _syntheticState?: Record<string, unknown> } | undefined;
}

export const LoaderResult = Schema.Struct({
  status: Schema.mutableKey(Schema.Literals(["ok", "empty", "error"])),
  content: Schema.mutableKey(Schema.String),
  bytes: Schema.mutableKey(Schema.Number),
  hash: Schema.mutableKey(Schema.String),
  error: Schema.mutableKey(Schema.optional(Schema.String))
})
export type LoaderResult = typeof LoaderResult.Type

export interface Loader<D extends LoaderDeclaration = LoaderDeclaration> {
	kind: D["kind"];
	resolve(decl: D, ctx: LoaderResolveContext): Promise<LoaderResult>;
}
