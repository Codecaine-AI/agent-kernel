/**
 * The environment of a BAML child process in the subprocess tests: PATH,
 * HOME and TMPDIR of this process, read through Config, and nothing else, so
 * no credential or BAML setting is inherited.
 */
import { Config, Effect, Option } from "effect";

const ambient = Config.all({
	PATH: Config.String("PATH").pipe(Config.withDefault("")),
	HOME: Config.String("HOME").pipe(Config.withDefault("")),
	TMPDIR: Config.option(Config.String("TMPDIR")),
});

export function minimalChildEnv(): Record<string, string> {
	const { PATH, HOME, TMPDIR } = Effect.runSync(ambient);
	return { PATH, HOME, ...(Option.isSome(TMPDIR) && TMPDIR.value !== "" && { TMPDIR: TMPDIR.value }) };
}
