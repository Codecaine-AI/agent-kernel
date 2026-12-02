import { Data } from "effect";

/** The host called a kernel API without what it needs: a database, a catalog, a container kind or key. */
export class KernelConfigError extends Data.TaggedError("KernelConfigError")<{ readonly message: string }> {}
