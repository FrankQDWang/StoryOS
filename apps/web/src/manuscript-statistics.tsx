import { useEffect, useRef, useState } from "react";

import {
  StoryOSProtocolError,
  type GetStatisticsResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { AUTHOR_EDIT_BATCH_IDLE_MS } from "./author-edit-limit.ts";
import { useShownChapterCharacterCount } from "./chapter-character-count.ts";
import { ChapterCount, type CountAtStart } from "./count-card.tsx";
import { startStatisticsRead, type ProjectReads } from "./project-reads.ts";

type Reading = { cancel: () => void; refresh?: () => Promise<void>; idle?: ReturnType<typeof setTimeout> };

function stop(request: Reading | undefined) {
  if (!request) return;
  clearTimeout(request.idle);
  request.cancel();
}

type StatisticsOutcome =
  | { kind: "ready"; page: GetStatisticsResponse }
  | { kind: "projection_not_ready" }
  | { kind: "unavailable" };

function problemCode(error: unknown): string | undefined {
  if (!(error instanceof StoryOSProtocolError)) return undefined;
  try {
    const code = Reflect.get(JSON.parse(error.responseBody ?? ""), "code");
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The count of the manuscript with the text on the screen: the stored count, with the text of the shown Chapter in place
 * of its stored text. When the answer has no stored count of that Chapter, as in a tab that does not edit, it is the
 * stored count. It is `undefined` with no complete answer.
 */
function manuscriptCount(outcome: StatisticsOutcome | undefined, shown: ReturnType<typeof useShownChapterCharacterCount>) {
  if (outcome?.kind !== "ready" || outcome.page.completeness !== "complete") return undefined;
  const { current_chapter: stored, manuscript } = outcome.page;
  const count = Number(manuscript.character_count);
  return stored === null || shown?.chapterId !== stored.chapter_id ? count
    : count - Number(stored.character_count) + shown.count;
}

export function ManuscriptStatisticsPanel({
  projectId,
  baseUrl,
  fetchImpl,
  currentChapterId,
  saveState,
  acceptedRevision,
  treeRevision,
  openTree,
  open,
  reads,
  countAtStart,
}: {
  projectId: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  currentChapterId: string;
  saveState: string;
  /** The Revision of the last 接受 whose text came into this editor part, with no save. */
  acceptedRevision?: string | undefined;
  /** The revision of the tree of this open, or `undefined` before the tree read of this open gave it. */
  treeRevision: string | undefined;
  /** `true` when `treeRevision` is of the tree read of this open, and not of a later tree read, for example after a
   * Chapter creation (#1937). */
  openTree: boolean;
  /** Each open of the Project reads the statistics again. */
  open: unknown;
  /** The reads of the open. The first read of the open uses its statistics read (#1937). */
  reads?: ProjectReads | undefined;
  countAtStart: CountAtStart;
}) {
  const [answer, setAnswer] = useState<{ projectId: string; outcome: StatisticsOutcome }>();
  const outcome = answer?.projectId === projectId ? answer.outcome : undefined;
  const shown = useShownChapterCharacterCount();
  const last = useRef<{ projectId: string; open: unknown; chapterId: string; treeRevision: string | undefined;
    acceptedRevision: string | undefined; saveState: string; saving: boolean }>(undefined);
  const reading = useRef<Reading>(undefined);
  useEffect(() => () => {
    stop(reading.current);
    reading.current = undefined;
    last.current = undefined;
  }, []);

  useEffect(() => {
    const early = reads?.takeStatistics();
    const earlier = last.current;
    const sameChapter = earlier !== undefined && earlier.projectId === projectId
      && earlier.open === open && earlier.chapterId === currentChapterId;
    if (saveState === "saving") {
      early?.cancel();
      if (sameChapter) clearTimeout(reading.current?.idle);
      else {
        stop(reading.current);
        reading.current = undefined;
      }
      last.current = sameChapter ? { ...earlier, saving: true } : undefined;
      return;
    }
    // The open starts its statistics and tree reads together. Its first tree needs no second read.
    const sameTree = sameChapter && (earlier.treeRevision === treeRevision
      || earlier.treeRevision === undefined && treeRevision !== undefined && openTree);
    if (sameTree && earlier.acceptedRevision === acceptedRevision && earlier.saveState === saveState && !earlier.saving) {
      last.current = { ...earlier, treeRevision };
      return;
    }
    last.current = { projectId, open, chapterId: currentChapterId, treeRevision, acceptedRevision, saveState, saving: false };

    const read = async () => {
      const { page, cancel } = early ?? startStatisticsRead({ baseUrl, projectId, fetchImpl });
      const request: Reading = { cancel };
      reading.current = request;
      let result: StatisticsOutcome;
      try {
        result = { kind: "ready", page: await page };
      } catch (error) {
        result = problemCode(error) === "projection_not_ready"
          ? { kind: "projection_not_ready" }
          : { kind: "unavailable" };
      }
      if (reading.current !== request) return;
      clearTimeout(request.idle);
      reading.current = undefined;
      if (request.refresh === undefined) setAnswer({ projectId, outcome: result });
      else if (!last.current?.saving) void request.refresh();
    };

    const current = reading.current;
    if (!sameTree || !current) {
      stop(current);
      void read();
      return;
    }
    // Keep the latest save. After a full edit batch gap with no new edits, it need not wait for the obsolete read.
    current.refresh = read;
    clearTimeout(current.idle);
    current.idle = setTimeout(() => {
      if (reading.current !== current || last.current?.saving) return;
      current.cancel();
      void read();
    }, AUTHOR_EDIT_BATCH_IDLE_MS);
  }, [baseUrl, currentChapterId, fetchImpl, projectId, saveState, acceptedRevision, treeRevision, openTree, open]);

  // The count of the shown Chapter does not wait for the Server statistics, and a failed read does not hide it.
  const count = <ChapterCount start={countAtStart} chapter={shown?.count} manuscript={manuscriptCount(outcome, shown)} />;
  if (outcome === undefined) return <section data-manuscript-statistics="">{count}</section>;
  if (outcome.kind === "projection_not_ready") {
    return (
      <section data-manuscript-statistics="" data-statistics-outcome="projection_not_ready">
        {count} <span>统计投影尚未就绪。</span>
      </section>
    );
  }
  if (outcome.kind === "unavailable") {
    return (
      <section data-manuscript-statistics="" data-statistics-outcome="unavailable">
        {count} <span>无法读取写作统计。</span>
      </section>
    );
  }
  const page = outcome.page;
  // A read can count another Chapter, for example when the open later set its own Chapter current again.
  const chapter = page.current_chapter?.chapter_id === currentChapterId ? page.current_chapter : undefined;
  return (
    <section
      data-manuscript-statistics=""
      data-statistics-outcome="ready"
      data-statistics-watermark={page.projection_watermark}
      data-statistics-lag={page.lag}
      data-statistics-snapshot-id={page.source_snapshot.snapshot_id}
      data-statistics-counting-profile={page.counting_profile}
      data-statistics-chapter-count={page.manuscript.chapter_count}
      data-statistics-chapter-words={chapter?.word_count ?? ""}
      data-statistics-chapter-characters={chapter?.character_count ?? ""}
      data-statistics-manuscript-words={page.manuscript.word_count}
      data-statistics-manuscript-characters={page.manuscript.character_count}
    >
      {count}
    </section>
  );
}
