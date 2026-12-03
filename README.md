# Agent Kernel

- An opinionated system for building **problem-specific agent harnesses** on top of the Pi Agent SDK
- Designed for high-volume multi-agent systems that do one class of work extremely well

## Why this exists

- Mass multi-agent systems are the next step for agentic software:
  - Dozens of workers
  - Long pipelines
  - Deep subagent trees
- At that scale, token spend becomes a commodity resource:
  - Meter it like water.
  - Map where it flows.
  - Find the leaks.
  - Cut or reroute work that does not earn its cost.
- General tools like Codex and Claude Code are useful execution environments, but they do not give a purpose-built harness deep observability into spawned agents, token budgets, trace lineage, and model effectiveness.

- Agent Kernel is opinionated about that layer:

  - **Extreme observability.** 
    - Every prompt, context load, tool call, subagent spawn, and lifecycle event is captured as a durable, explicitly-linked trace. 
    - You can answer "where did the tokens go and what did they produce?" without guesswork or timestamp reconstruction.
  - **Extreme control.** 
    - Per-kernel and per-agent concurrency, explicit boundaries, scoped run context, abort/stop semantics, and a spawn pipeline you can audit end to end. 
    - You decide how many workers run and how they're contained.
  - **Any model, per agent.** 
    - Agents are declarative definitions, not hardcoded to one model. 
    - Route each agent in a harness to the model that earns its tokens

- The kernel stays deliberately neutral about *what problem your harness solves*.
- Workflow semantics, domain tools, and product rules belong to your harness.
- The kernel owns the runtime and observability foundation that makes a harness safe to scale — because scaling blindly is how agent projects get quietly expensive.

## Packages

- This is a platform monorepo while the contracts settle:

  - `@codecaine-ai/agent-kernel-protocol` — trace/event envelopes, event factories, deterministic event ids, and turn usage
  - `@codecaine-ai/agent-kernel-db` — per-kernel SQLite observability store, schema, kernel manifest, and query helpers
  - `@codecaine-ai/agent-kernel` — `createKernel` runtime, container identity, registry, context assembly, spawn pipeline, in-process emitter, subagents, trace doctor, read API, and transcript recovery
  - `@codecaine-ai/prompt-kit` — prompt document model, canonicalization/hashing, renderers, and editor primitives (sibling repo and Core workspace member)
- The trace viewer packages (`@codecaine-ai/agent-kernel-viewer-core`, `-viewer-ui`, `-viewer-shell`) live in the sibling [trace-viewer](https://github.com/Codecaine-AI/trace-viewer) repo, a Core workspace member.

## Building a harness on it

- A harness is the problem-specific application layer that makes the kernel good at one task.
- A host application (the harness) consumes the kernel through a thin adapter.
- The harness owns workflow sessions, phase semantics, domain tools, app-specific loaders, app DB tables, and custom viewer panels.
- The kernel owns spawning, context assembly, observability storage, and trace reading. The viewer primitives live in trace-viewer.
- The identity model behind all of this (containers, sessions, runs, turns, linkage invariants) is documented in [docs/10-system-design/15-identity-model/](docs/10-system-design/15-identity-model/); the overhaul plan that produced it lives in [docs/.drafts/agent-kernel-overhaul.plan.md](docs/.drafts/agent-kernel-overhaul.plan.md).

## Setup

- Install dependencies from the Codecaine Core root with `(cd .. && bun install)`.
- To run the `pre-pr-review` workflow pack, also run `bun install --frozen-lockfile` in `.archon/workflows/codecaine`. Its extract node loads the BAML runtime from the pack's own `node_modules`, and Archon copies only `.archon/` into a run, so the root install cannot supply it.

## Validation

- Run `bun run test:boundaries`.
- Run `bun run typecheck`.
- Run `bun run test`.
- The boundary check is the important portability gate: platform packages must not import the host application or reference host-app paths.
- Per-package typechecks exist as `bun run typecheck:<name>` for `protocol`, `db`, `kernel`, `tui`, `core-harness`, and `examples`.
- When changing package boundaries, also sweep manually: `rg -n "@spectre|\.spectre|Spectre|SPECTRE|apps/backend|apps/frontend|checkpoint-slice|SessionStateManager" packages docs` — app-specific names may appear in docs only when explaining adapter boundaries, never in package source.
- To check a kernel trace database against the linkage/usage invariants, run the trace doctor: `bun run packages/kernel/src/doctor-cli.ts <db-path>`. Without an argument it defaults to `.agent-kernel/trace.db` under the current directory; non-zero exit means violations.

## Running this repo's kernel

- This repo is itself a kernel; its service leg is the core harness: `bun run core-harness` serves health, the kernel read API, catalog routes, and prompt-edit sessions on `http://127.0.0.1:4860`.
- Run `bun run init:core-manifest` once per checkout before starting Observatory with manifest fallback. It creates `.agent-kernel/kernel.json` with absolute paths from the tracked template and preserves existing files. Before setup, core boot uses its defaults. The TUI, trace ingest, and authoring brief can read the template.
- The terminal harness (`/kernel` inside pi) is [`packages/tui`](packages/tui/README.md) — setup, usage, and troubleshooting live in its README.
- To fold marked TUI sessions into the owning kernel's `trace.db`, run `bunx agent-kernel-tui-ingest` (batch, idempotent).
- To register a kernel with the Observatory, run `bun run registry:check` / `bun run registry:sync` in the observatory repo (Core's doctor warns on drift).

## Examples

- The Prompt Kit kernel host has moved to the sibling Prompt Kit repo at `../prompt-kit/packages/prompt-kit-agent`; from `../prompt-kit`, start it with `bun run dev:agent`.
- `examples/simple-research-kernel` is a runnable standalone Simple Research Kernel — run instructions in [its README](examples/simple-research-kernel/README.md).
- The example defines agents in a catalog (folder-form bundles: `agent.json` + `prompt/` + `context/` + `tools/`), loads context sidecars, spawns scout subagents, waits for their reports, reviews gaps, queues a report writer, writes working memory, persists kernel observability rows, and renders traces through the viewer shell.
- Start it with `bun run dev:simple-research` — SQLite only, no service processes.
- It runs against a single local SQLite file (`examples/simple-research-kernel/.agent-kernel/trace.db`, WAL mode) created on boot, alongside a local kernel manifest (`.agent-kernel/kernel.json`).
- The launcher starts the API on `http://127.0.0.1:8788` and the viewer on `http://127.0.0.1:5174`.
