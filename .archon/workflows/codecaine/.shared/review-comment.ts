/**
 * The pull request's canonical review comment: the one comment publish-review writes
 * and edits in place.
 *
 * Its first lines are stamped by the publishing script from the round's certified
 * output, never by the report's author: the marker, the commit the round reviewed, the
 * verdict and the contract coverage (`complete` when the review left nothing open). The
 * report follows as prose for people, and nothing parses it.
 */

export const REVIEW_MARKER = '<!-- archon-review-report -->';

export type ContractCoverage = 'complete' | 'open';

export function reviewCommentBody(head: string, ready: boolean, contract: ContractCoverage, report: string): string {
  return `${REVIEW_MARKER}\nReviewed commit: \`${head}\`\nVerdict: ${ready ? 'ready' : 'not ready'}\nContract: ${contract}\n\n${report}`;
}
