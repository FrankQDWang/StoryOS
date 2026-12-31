import {
  getProjectAssistance,
  getStatistics,
  listSkills,
  type GetProjectAssistanceResponse,
  type GetStatisticsResponse,
  type ListSkillsResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { startTreeRead, type TreeRead } from "./manuscript-tree-read.ts";
import { readAgainAfterFailure } from "./read-again.ts";

/** The first assistance read of a panel. Only a send reads it later, and an unavailable panel sends nothing (#2623). */
export function readFirstAssistance(options: { baseUrl: string; projectId: string; fetchImpl: typeof fetch }):
  Promise<GetProjectAssistanceResponse> {
  return readAgainAfterFailure(() => getProjectAssistance(options));
}

type StatisticsRead = { page: Promise<GetStatisticsResponse>; cancel: () => void };

type ReadOptions = { baseUrl: string; projectId: string; fetchImpl: typeof fetch };

/** The characters of the manuscript at the instant `startOfDay`, in milliseconds as `Date.now()`. */
export async function readCountAtStartOfDay(options: ReadOptions, startOfDay: number): Promise<number> {
  const page = await getStatistics({ ...options, startOfDay: String(startOfDay) });
  if (page.character_count_at_start_of_day === null) throw new Error("the statistics have no count of the start of the day");
  return Number(page.character_count_at_start_of_day);
}

/** A later save can make even the read of the open obsolete. */
export function startStatisticsRead(options: ReadOptions): StatisticsRead {
  const controller = new AbortController();
  const page = getStatistics({ ...options, signal: controller.signal });
  return { page, cancel: () => controller.abort() };
}

type EarlyReadValues = {
  assistance: GetProjectAssistanceResponse;
  skills: ListSkillsResponse;
};

/**
 * The reads of a Project that an open starts with its Chapter read, after the Project read, so that they do not wait
 * for the Editor Session (#1937). Each read needs only the Project. The view takes each read one time: a later read of
 * the view goes to the Server.
 */
export interface ProjectReads {
  take<Key extends keyof EarlyReadValues>(key: Key): Promise<EarlyReadValues[Key]> | undefined;
  takeStatistics(): StatisticsRead | undefined;
  takeTree(): TreeRead | undefined;
  /** The end of each of these reads, with or with no answer. */
  ended: Promise<void>;
  /** The same tree read for the open, which looks for a deleted Chapter (#2606). The view can still take it. */
  tree: TreeRead["tree"];
}

/**
 * Starts the tree read and the statistics read of the Project. `panels` also starts the reads of the assistant panel,
 * which reads them only at its first open.
 */
export function startProjectReads(options: { baseUrl: string; projectId: string; fetchImpl: typeof fetch },
  { panels = false }: { panels?: boolean } = {}): ProjectReads {
  const treeRead = startTreeRead(options);
  let tree: TreeRead | undefined = treeRead;
  treeRead.tree.catch(() => {});
  let statistics: StatisticsRead | undefined = startStatisticsRead(options);
  statistics.page.catch(() => {});
  const reads: { [Key in keyof EarlyReadValues]?: Promise<EarlyReadValues[Key]> } = {
    ...(panels ? { assistance: readFirstAssistance(options), skills: listSkills(options) } : {}),
  };
  // A read that the view does not take fails with no unhandled rejection.
  for (const read of Object.values(reads)) read.catch(() => {});
  const ended = Promise.allSettled([treeRead.tree, statistics.page, ...Object.values(reads)]).then(() => {});
  return {
    tree: treeRead.tree,
    ended,
    take(key) {
      const read = reads[key];
      delete reads[key];
      return read;
    },
    takeStatistics() {
      const read = statistics;
      statistics = undefined;
      return read;
    },
    takeTree() {
      const read = tree;
      tree = undefined;
      return read;
    },
  };
}
