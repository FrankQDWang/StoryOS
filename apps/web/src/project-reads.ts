import {
  getProjectAssistance,
  getStatistics,
  listSkills,
  type GetProjectAssistanceResponse,
  type GetStatisticsResponse,
  type ListSkillsResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { startTreeRead, type TreeRead } from "./manuscript-tree-read.ts";

type StatisticsRead = { page: Promise<GetStatisticsResponse>; cancel: () => void };

/** A later save can make even the read of the open obsolete. */
export function startStatisticsRead(options: { baseUrl: string; projectId: string; fetchImpl: typeof fetch }): StatisticsRead {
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
}

/**
 * Starts the tree read and the statistics read of the Project. `panels` also starts the reads of the assistant panel,
 * which reads them only at its first open.
 */
export function startProjectReads(options: { baseUrl: string; projectId: string; fetchImpl: typeof fetch },
  { panels = false }: { panels?: boolean } = {}): ProjectReads {
  let tree: TreeRead | undefined = startTreeRead(options);
  tree.tree.catch(() => {});
  let statistics: StatisticsRead | undefined = startStatisticsRead(options);
  statistics.page.catch(() => {});
  const reads: { [Key in keyof EarlyReadValues]?: Promise<EarlyReadValues[Key]> } = {
    ...(panels ? { assistance: getProjectAssistance(options), skills: listSkills(options) } : {}),
  };
  // A read that the view does not take fails with no unhandled rejection.
  for (const read of Object.values(reads)) read.catch(() => {});
  return {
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
