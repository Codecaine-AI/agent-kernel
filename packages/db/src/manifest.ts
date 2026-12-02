/**
 * Local kernel manifest — replaces the old kernel_registrations table.
 *
 * With one SQLite database per kernel there is no shared plane to register
 * with; a kernel just writes a small JSON manifest next to its trace.db:
 * <root>/.agent-kernel/kernel.json.
 */
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { Data, Effect, Schema } from "effect";

import { attempt, ForeignFailure, fromPromise, runPromise } from "./lib/run";

export const KERNEL_MANIFEST_RELATIVE_PATH = ".agent-kernel/kernel.json";

const KernelManifestBase = Schema.Struct({
  kernelId: Schema.mutableKey(Schema.String),
  displayName: Schema.mutableKey(Schema.String),
  /** Directory Pi writes its durable JSONL transcripts into. */
  piSessionsDir: Schema.mutableKey(Schema.String),
  /** Base URL of a viewer serving this kernel, when one is running. */
  viewerBaseUrl: Schema.mutableKey(Schema.optional(Schema.String))
})
type KernelManifestBase = typeof KernelManifestBase.Type

/** Legacy manifest shape, retained for backward-compatible reads. */
export const KernelManifestV1 = Schema.Struct({
  ...KernelManifestBase.fields,
  manifestVersion: Schema.mutableKey(Schema.optional(Schema.Literal(1))),
  kernelRoot: Schema.mutableKey(Schema.optional(Schema.Undefined)),
  dbPath: Schema.mutableKey(Schema.optional(Schema.Undefined)),
  catalogRoots: Schema.mutableKey(Schema.optional(Schema.Undefined)),
  readApiBaseUrl: Schema.mutableKey(Schema.optional(Schema.Undefined))
})
export type KernelManifestV1 = typeof KernelManifestV1.Type

/** Self-describing kernel manifest written by current harnesses. */
export const KernelManifest = Schema.Struct({
  ...KernelManifestBase.fields,
  manifestVersion: Schema.mutableKey(Schema.Literal(2)),
  /** Absolute path to this kernel's .agent-kernel directory. */
  kernelRoot: Schema.mutableKey(Schema.String),
  /** Absolute path to this kernel's trace database. */
  dbPath: Schema.mutableKey(Schema.String),
  /** Absolute paths to the agent-catalog roots exposed by this kernel. */
  catalogRoots: Schema.mutableKey(Schema.mutable(Schema.Array(Schema.String))),
  /** Base URL of the harness read/catalog API, when one is running. */
  readApiBaseUrl: Schema.mutableKey(Schema.optional(Schema.String))
})
export type KernelManifest = typeof KernelManifest.Type

export const ReadKernelManifest = Schema.Union([KernelManifest, KernelManifestV1])
export type ReadKernelManifest = typeof ReadKernelManifest.Type

/** Resolve the manifest path under a kernel root directory. */
export function kernelManifestPath(rootDir: string): string {
  return join(rootDir, KERNEL_MANIFEST_RELATIVE_PATH);
}

/** A kernel manifest file that is not a valid manifest. */
export class KernelManifestError extends Data.TaggedError("KernelManifestError")<{
  readonly path: string;
  readonly message: string;
}> {}

const isMissingFile = (failure: ForeignFailure) =>
  (failure.cause as NodeJS.ErrnoException | null)?.code === "ENOENT";

const writeManifestFile = Effect.fn("writeKernelManifest")(function* (
  dir: string,
  manifest: KernelManifest,
) {
  const path = kernelManifestPath(dir);
  const manifestDir = dirname(path);
  const temporaryPath = join(
    manifestDir,
    `.${basename(path)}.${process.pid}.${randomUUID()}.tmp`,
  );

  yield* fromPromise("mkdir", () => mkdir(manifestDir, { recursive: true }));
  yield* fromPromise("writeFile", () =>
    writeFile(temporaryPath, `${JSON.stringify(manifest, null, 2)}\n`, {
      encoding: "utf-8",
      flag: "wx",
    }),
  ).pipe(
    Effect.andThen(fromPromise("rename", () => rename(temporaryPath, path))),
    // Best-effort cleanup must not replace the original write/rename error.
    Effect.tapError(() => fromPromise("unlink", () => unlink(temporaryPath)).pipe(Effect.ignore)),
  );
  return path;
});

/**
 * Atomically write <dir>/.agent-kernel/kernel.json (creating the directory if
 * needed). Returns the path written.
 */
export function writeKernelManifest(
  dir: string,
  manifest: KernelManifest,
): Promise<string> {
  return runPromise(writeManifestFile(dir, manifest));
}

const nonEmptyString = (value: unknown): boolean =>
  typeof value === "string" && value.length > 0;

/** The first rule the parsed manifest breaks, or undefined when it is valid. */
function manifestProblem(parsed: unknown): string | undefined {
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return "must be a JSON object";
  }
  const record = parsed as Record<string, unknown>;
  for (const field of ["kernelId", "displayName", "piSessionsDir"] as const) {
    if (!nonEmptyString(record[field])) return `is missing "${field}"`;
  }
  if (
    record.manifestVersion !== undefined &&
    record.manifestVersion !== 1 &&
    record.manifestVersion !== 2
  ) {
    return `has unsupported "manifestVersion"`;
  }
  if (record.manifestVersion === 2) {
    for (const field of ["kernelRoot", "dbPath"] as const) {
      if (!nonEmptyString(record[field])) return `is missing "${field}"`;
    }
    if (
      !Array.isArray(record.catalogRoots) ||
      record.catalogRoots.some((root) => !nonEmptyString(root))
    ) {
      return `is missing "catalogRoots"`;
    }
  }
  return undefined;
}

const readManifestFile = Effect.fn("readKernelManifest")(function* (dir: string) {
  const path = kernelManifestPath(dir);
  const raw = yield* fromPromise("readFile", () => readFile(path, "utf-8")).pipe(
    Effect.catchIf(isMissingFile, () => Effect.succeed(undefined)),
  );
  if (raw === undefined) return undefined;
  const parsed: unknown = yield* attempt("JSON.parse", () => JSON.parse(raw));
  const problem = manifestProblem(parsed);
  if (problem !== undefined) {
    return yield* new KernelManifestError({ path, message: `Kernel manifest at ${path} ${problem}` });
  }
  return parsed as ReadKernelManifest;
});

/**
 * Read <dir>/.agent-kernel/kernel.json. Returns undefined when the manifest
 * does not exist; rejects on malformed JSON or a missing required field.
 */
export function readKernelManifest(
  dir: string,
): Promise<ReadKernelManifest | undefined> {
  return runPromise(readManifestFile(dir));
}
