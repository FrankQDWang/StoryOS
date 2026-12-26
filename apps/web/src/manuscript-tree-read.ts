import { getManuscriptTree } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { GetManuscriptTreeResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { readAgainAfterFailure } from "./read-again.ts";

let treeReadsStarted = 0;

/** A read with a higher number started later in this tab. */
export type TreeRead = { sequence: number; tree: Promise<GetManuscriptTreeResponse> };

/** Gives the next number, also to a tree that an open of the Project read. */
export const countTreeRead = (): number => treeReadsStarted += 1;

/**
 * Reads the manuscript tree for the outline and the reference labels. The read is tried again after a failure, so one
 * lost response does not remove them until a reload.
 */
export function startTreeRead(options: { baseUrl: string; projectId: string; fetchImpl: typeof fetch }): TreeRead {
  return { sequence: countTreeRead(), tree: readAgainAfterFailure(() => getManuscriptTree(options)) };
}

export const lastTreeRead = (): number => treeReadsStarted;
