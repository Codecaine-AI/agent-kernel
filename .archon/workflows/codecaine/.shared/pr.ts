/**
 * The pack's pull-request reads, and the marked comment on a pull request, through
 * the forge contract (./forge.ts).
 *
 * The comment is written and then read back by the forge plugin, which reports
 * which of the contract's four outcomes happened. Nothing here repeats a write.
 * The comment travels in a request file, so it never reaches any process's argv.
 */

import { invokeForge, parsePrRecord, qualifiedRepo, record, type PrRecord, type QualifiedPr } from './forge.ts';

/**
 * The pull request a web URL names, as the forge plugin resolves it, or undefined when
 * the URL names none. A URL's shape belongs to the forge, so nothing in the pack parses
 * one. A forge that cannot answer throws: that is not an answer about the URL.
 */
export function resolvePrUrl(url: string): QualifiedPr | undefined {
  const value = invokeForge('resolve', { remote: url, web: true });
  const repo = qualifiedRepo(value?.repo);
  const subject = record(value?.subject);
  if (value?.kind !== 'resolved' || repo === undefined || subject?.kind !== 'pr' || typeof subject.number !== 'number') {
    return undefined;
  }
  return { repo, number: subject.number };
}

/**
 * The repositories the remotes of the checkout in the working directory name, as the
 * forge plugin resolves each remote URL. A remote no installed plugin resolves, such as
 * a local path, names none. `git remote get-url` applies the URL rewrites git applies.
 */
export function checkoutRepos(): QualifiedPr['repo'][] {
  const git = (args: string[]): string => {
    const result = Bun.spawnSync(['git', ...args], { stdout: 'pipe', stderr: 'pipe' });
    if (result.exitCode !== 0) throw new Error(`git ${args.join(' ')} failed: ${result.stderr.toString().trim()}`);
    return result.stdout.toString();
  };
  const lines = (output: string): string[] => output.split('\n').map(line => line.trim()).filter(line => line !== '');
  return lines(git(['remote']))
    .flatMap(remote => lines(git(['remote', 'get-url', '--all', remote])))
    .flatMap(url => {
      const value = invokeForge('resolve', { remote: url });
      const repo = value?.kind === 'resolved' ? qualifiedRepo(value.repo) : undefined;
      return repo === undefined ? [] : [repo];
    });
}

export interface PrView {
  readonly pr: PrRecord;
  readonly title: string;
  readonly body: string;
}

/** A forge operation whose success always carries a result. */
function forgeResult(op: string, request: Record<string, unknown>): Record<string, unknown> {
  const value = invokeForge(op, request);
  if (value === null) throw new Error(`forge ${op} returned no result`);
  return value;
}

function forgePrView(value: Record<string, unknown>): PrView {
  return {
    pr: parsePrRecord(record(value)?.pr),
    title: typeof value.title === 'string' ? value.title : '',
    body: typeof value.body === 'string' ? value.body : '',
  };
}

export function viewPr(ref: QualifiedPr): PrView {
  return forgePrView(
    forgeResult('pr.view', { selector: { kind: 'number', ref: { repo: ref.repo, number: ref.number } } })
  );
}

/**
 * Write the one comment carrying `marker` on its first line, creating it if it is
 * not there yet and replacing it in place when it is. More than one marked comment
 * is a conflict the forge refuses: guessing which one is canonical would silently
 * abandon the other.
 */
export function upsertComment(pr: QualifiedPr, marker: string, body: string): { readonly url: string } {
  const value = forgeResult('comment.upsert', { ref: { repo: pr.repo, number: pr.number }, marker, body });
  const comment = record(value.comment);
  if (typeof comment?.url !== 'string') throw new Error('forge returned no verified comment');
  return { url: comment.url };
}
