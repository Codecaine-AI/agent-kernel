/**
 * Read this run's node outcomes: the engine's listing at `NODE_OUTCOMES_FILE`, one
 * entry per node invocation with its state. The listing is the engine's, read across
 * a boundary this pack cannot import types over, so its envelope is checked rather
 * than assumed.
 */

import { readFileSync } from 'node:fs';
import { isObject } from './typed.ts';

export type LoopFrame = { readonly groupId: string; readonly iteration: number };

export interface NodeOutcome {
  /** The step path: a loop body node is `<group>.<id>`. */
  readonly node_id: string;
  readonly state: string;
  readonly loop_group_path?: readonly LoopFrame[];
}

/** The listing's entries in the engine's order, or undefined when it cannot be read. */
export function readOutcomes(file: string | undefined): readonly NodeOutcome[] | undefined {
  if (file === undefined || file === '') return undefined;
  try {
    const listing: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!isObject(listing) || !Array.isArray(listing.nodes)) return undefined;
    const nodes = listing.nodes.filter(
      (entry): entry is NodeOutcome =>
        isObject(entry) && typeof entry.node_id === 'string' && typeof entry.state === 'string'
    );
    return nodes.length === listing.nodes.length ? nodes : undefined;
  } catch {
    return undefined;
  }
}

/** Whether two loop-frame lists name the same invocation; absent frames mean top level. */
export function sameFrames(left: readonly LoopFrame[] = [], right: readonly LoopFrame[] = []): boolean {
  return (
    left.length === right.length &&
    left.every((frame, index) => frame.groupId === right[index]?.groupId && frame.iteration === right[index]?.iteration)
  );
}
