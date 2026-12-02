#!/usr/bin/env bun
/**
 * Consumer smoke check: installs the publishable packages the way an npm user
 * gets them, then imports the kernel's public entry points.
 *
 * 1. Copies each public package folder into a temp folder, rewrites the copy's
 *    manifest to its publish form (`workspace:*` becomes `^<version>`, dev
 *    workspace deps drop out) and adds the repo LICENSE and README.md when the
 *    package has none, the same way Core's scripts/release.ts does. Then it
 *    packs the copy with `npm pack`. The source tree is never written.
 * 2. Installs the tarballs into a new, empty temp folder with a fresh
 *    resolution from the registry: no lockfile, no workspace, `--no-cache`.
 *    Third-party ranges such as `@earendil-works/pi-*` resolve to the newest
 *    version they allow, which is what a new consumer gets.
 * 3. Imports each entry point in ENTRY_POINTS and checks its key exports.
 *
 * It never publishes. Its only output is the temp folder, which it removes on
 * exit, on an error and on SIGINT or SIGTERM.
 *
 * Usage: bun run smoke:consumer   (needs network access to the npm registry)
 */

import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { Glob, type Subprocess } from "bun";
import { Console, Data, Effect, Schema } from "effect";

const ROOT = resolve(import.meta.dir, "..");
const DEP_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies", "devDependencies"] as const;

/** Entry points a consumer imports, with the exports each one must provide as functions. */
const ENTRY_POINTS: Record<string, string[]> = {
  "@codecaine-ai/agent-kernel": ["createKernel"],
  "@codecaine-ai/agent-kernel/archon-provider": ["createAgentKernelProvider"],
};

const Member = Schema.Struct({
  dir: Schema.mutableKey(Schema.String),
  raw: Schema.mutableKey(Schema.String),
  manifest: Schema.mutableKey(Schema.Any)
})
type Member = typeof Member.Type

/** A step of the smoke check failed. The program below still removes the temp folder. */
class SmokeError extends Data.TaggedError("SmokeError")<{ readonly message: string }> {}

/** A call of node, bun or npm that rejected or threw. */
class SmokeStepFailed extends Data.TaggedError("SmokeStepFailed")<{ readonly cause: unknown }> {}

const step = <A>(evaluate: () => PromiseLike<A>) =>
  Effect.tryPromise({ try: () => evaluate(), catch: (cause) => new SmokeStepFailed({ cause }) });

/** The child process that runs now, so a signal handler can stop it before it removes the temp folder. */
let child: Subprocess | undefined;

const run = Effect.fnUntraced(function* (cmd: string[], cwd: string) {
  const [out, err, exitCode] = yield* step(() => {
    const spawned = Bun.spawn(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
    child = spawned;
    return Promise.all([
      new Response(spawned.stdout as ReadableStream).text(),
      new Response(spawned.stderr as ReadableStream).text(),
      spawned.exited,
    ]);
  });
  child = undefined;
  if (exitCode !== 0) {
    return yield* new SmokeError({ message: `${cmd.join(" ")} failed in ${cwd}:\n${err.trim() || out.trim()}` });
  }
  return out;
});

const rootManifest = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const members: Member[] = (rootManifest.workspaces as string[]).flatMap((pattern) =>
  [...new Glob(`${pattern}/package.json`).scanSync({ cwd: ROOT, onlyFiles: true })].map((file) => {
    const raw = readFileSync(join(ROOT, file), "utf8");
    return { dir: dirname(join(ROOT, file)), raw, manifest: JSON.parse(raw) };
  }),
);
const publicMembers = members.filter((m) => m.manifest.private !== true);
const localVersions = new Map(publicMembers.map((m) => [m.manifest.name as string, m.manifest.version as string]));

/** Version of a workspace dependency from another repo (such as prompt-kit), read from the installed copy. */
const installedVersion = (dep: string, fromDir: string): Effect.Effect<string, SmokeError> => {
  for (let dir = fromDir; ; dir = dirname(dir)) {
    const path = join(dir, "node_modules", dep, "package.json");
    if (existsSync(path)) return Effect.succeed(JSON.parse(readFileSync(path, "utf8")).version);
    if (dir === dirname(dir)) {
      return Effect.fail(new SmokeError({ message: `cannot find an installed ${dep} to read its version` }));
    }
  }
};

const publishManifest = Effect.fnUntraced(function* (m: Member) {
  const manifest = structuredClone(m.manifest);
  for (const field of DEP_FIELDS) {
    const deps = manifest[field] ?? {};
    for (const [dep, spec] of Object.entries(deps)) {
      if (typeof spec !== "string" || !spec.startsWith("workspace:")) continue;
      if (field === "devDependencies") delete deps[dep];
      else deps[dep] = `^${localVersions.get(dep) ?? (yield* installedVersion(dep, m.dir))}`;
    }
  }
  return manifest;
});

const work = mkdtempSync(join(tmpdir(), "agent-kernel-smoke-"));
const removeWork = () => rmSync(work, { recursive: true, force: true });
for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) {
  process.once(signal, async () => {
    const running = child;
    running?.kill();
    await running?.exited;
    removeWork();
    process.exit(code);
  });
}

const smoke = Effect.gen(function* () {
  // 1. Pack a copy of each public package with its publish-form manifest. The source folder stays untouched.
  const tarballs = new Map<string, string>();
  for (const m of publicMembers) {
    const copy = join(work, "packages", basename(m.dir));
    cpSync(m.dir, copy, { recursive: true, filter: (src) => basename(src) !== "node_modules" });
    const indent = m.raw.match(/^\{\n([ \t]+)/)?.[1] ?? "  ";
    writeFileSync(join(copy, "package.json"), JSON.stringify(yield* publishManifest(m), null, indent) + "\n");
    for (const file of ["LICENSE", "README.md"]) {
      if (!existsSync(join(copy, file))) cpSync(join(ROOT, file), join(copy, file));
    }
    const out = yield* run(["npm", "pack", "--ignore-scripts", "--json", "--pack-destination", work], copy);
    tarballs.set(m.manifest.name, `file:${join(work, JSON.parse(out)[0].filename)}`);
  }
  yield* Console.log(`packed ${[...tarballs.keys()].map((n) => `${n}@${localVersions.get(n)}`).join(", ")}`);

  // 2. Install the tarballs into an empty consumer with a fresh registry resolution.
  // The overrides make each package's ^<version> range on its siblings use the local tarball.
  const consumer = join(work, "consumer");
  mkdirSync(consumer);
  const deps = Object.fromEntries(tarballs);
  writeFileSync(
    join(consumer, "package.json"),
    JSON.stringify({ name: "smoke-consumer", private: true, type: "module", dependencies: deps, overrides: deps }, null, 2),
  );
  yield* run(["bun", "install", "--no-cache", "--no-save"], consumer);
  const kernelManifest = yield* publishManifest(publicMembers.find((m) => m.manifest.name === "@codecaine-ai/agent-kernel")!);
  const resolved = Object.keys(kernelManifest.dependencies)
    .filter((dep) => !tarballs.has(dep))
    .map((dep) => `${dep}@${JSON.parse(readFileSync(join(consumer, "node_modules", dep, "package.json"), "utf8")).version}`);
  yield* Console.log(`installed fresh: ${resolved.join(", ")}`);

  // 3. Import each entry point in the consumer, as a consumer would.
  const check = `
    const entries = ${JSON.stringify(ENTRY_POINTS)};
    let failed = 0;
    for (const [entry, names] of Object.entries(entries)) {
      try {
        const mod = await import(entry);
        const missing = names.filter((n) => typeof mod[n] !== "function");
        if (missing.length) throw new Error("not a function: " + missing.join(", "));
        console.log("✓ " + entry);
      } catch (error) {
        failed++;
        console.error("✗ " + entry + ": " + (error?.message ?? error));
      }
    }
    process.exit(failed ? 1 : 0);
  `;
  writeFileSync(join(consumer, "check.mjs"), check);
  const exitCode = yield* step(() => {
    const spawned = Bun.spawn(["bun", "check.mjs"], { cwd: consumer, stdout: "inherit", stderr: "inherit" });
    child = spawned;
    return spawned.exited;
  });
  child = undefined;
  if (exitCode !== 0) return yield* new SmokeError({ message: "a consumer import failed on a fresh install" });
  yield* Console.log("consumer smoke check passed");
});

// The one runner of the script: a failure prints one line and sets the exit code; the temp folder always goes.
await Effect.runPromise(
  smoke.pipe(
    Effect.catch((error) => {
      const message = error instanceof SmokeStepFailed ? String((error.cause as Error)?.message ?? error.cause) : error.message;
      return Console.error(`✗ ${message}`).pipe(
        Effect.andThen(
          Effect.sync(() => {
            process.exitCode = 1;
          }),
        ),
      );
    }),
    Effect.ensuring(Effect.sync(removeWork)),
  ),
);
