/**
 * The one runner of the kernel package. The exported functions and services
 * keep their Promise and sync API for the hosts, the harnesses and the
 * viewers; each one that runs an Effect runs it here, and only here.
 *
 * The runner translates a failure once, at the edge, into the rejection or
 * throw the API has always given:
 *
 * - A tagged error of this package rejects (or throws) as itself, so
 *   `instanceof` checks and `.message` of the callers still match.
 * - A `ForeignFailure` (a rejection or throw of code outside this package,
 *   such as node:fs, the db package or Pi) rejects with the original error.
 */
import { Cause, Data, Effect, Exit, Option } from "effect";

/**
 * A failure of code outside the package: a file system call, a SQLite
 * statement, a Pi call. `source` names the call. The runner rejects with `cause`.
 */
export class ForeignFailure extends Data.TaggedError("ForeignFailure")<{
	readonly source: string;
	readonly cause: unknown;
}> {}

/** Runs a Promise-returning call of foreign code as an Effect. */
export const fromPromise = <A>(source: string, evaluate: () => PromiseLike<A>): Effect.Effect<A, ForeignFailure> =>
	Effect.tryPromise({ try: () => evaluate(), catch: (cause) => new ForeignFailure({ source, cause }) });

/** Runs a synchronous call of foreign code as an Effect. */
export const attempt = <A>(source: string, evaluate: () => A): Effect.Effect<A, ForeignFailure> =>
	Effect.try({ try: evaluate, catch: (cause) => new ForeignFailure({ source, cause }) });

/** The value the Promise or sync API rejects or throws for a failure. */
const rejectionOf = <E>(cause: Cause.Cause<E>, rejectAs?: (error: E) => unknown): unknown => {
	const failure = Cause.findErrorOption(cause);
	if (rejectAs !== undefined && Option.isSome(failure) && !(failure.value instanceof ForeignFailure)) {
		return rejectAs(failure.value);
	}
	const error = Cause.squash(cause);
	return error instanceof ForeignFailure ? error.cause : error;
};

/**
 * Runs one action to its end and settles the Promise the API returns.
 * `rejectAs` gives the rejection of a typed failure when the API's contract
 * names another value, such as the AggregateError of registry boot.
 */
export function runPromise<A, E>(effect: Effect.Effect<A, E>, rejectAs?: (error: E) => unknown): Promise<A> {
	return Effect.runPromiseExit(effect).then((exit) =>
		Exit.isSuccess(exit) ? exit.value : Promise.reject(rejectionOf(exit.cause, rejectAs)),
	);
}

/** Runs one synchronous action and returns its value, or throws its failure as the sync API did. */
export function runSync<A, E>(effect: Effect.Effect<A, E>): A {
	const exit = Effect.runSyncExit(effect);
	if (Exit.isSuccess(exit)) return exit.value;
	// The edge of the sync API: the failure leaves as the throw the callers catch.
	return Effect.runSync(Effect.die(rejectionOf(exit.cause)));
}
