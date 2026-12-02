import { Data } from "effect";

/** A spawn that cannot start or that ended in a model error: a missing cwd, container, Pi agent dir or resume target. */
export class SpawnAgentError extends Data.TaggedError("SpawnAgentError")<{ readonly message: string }> {}
