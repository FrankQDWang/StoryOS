import type {
  BlockProposalInspect,
  GetChapterResponse,
  ProjectScope,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { readOpenProposalList } from "./open-proposal-list.ts";
import { readProposal } from "./proposal-read-cache.ts";
import type { PageTimers, TimerHandle } from "./page-timers.ts";
import { openSelectedChapter } from "./chapter-navigation.ts";
import type { ProjectActivityEvent } from "./editor-types.ts";
import type { ManuscriptParagraph } from "./manuscript-doc.ts";

/** The time that the pointer stays on a Chapter of the contents before the tab reads that Chapter (ADR 0168). */
export const POINTER_STAY_MS = 150;

/** The text of a Chapter as one read or one settled base gave it. */
export interface ChapterText {
  readonly title: string;
  readonly revisionId: string;
  readonly blocks: readonly ManuscriptParagraph[];
}

/** A copy of a Chapter in the tab. It is not authority: an Arriving Chapter shows it, and the open corrects it (ADR 0168). */
export interface ChapterCopy extends ChapterText {
  /** The tab knows that the Chapter has no open suggestion. */
  readonly noOpenSuggestion: boolean;
}

/** The copies of the Chapters of one open Project. They are in memory only and end with the view of the Project. */
export interface ChapterCopies {
  get(chapterId: string): ChapterCopy | undefined;
  /** Writes the copy now, for example from the settled base of the Chapter that the tab leaves. */
  write(chapterId: string, text: ChapterText): void;
  /** 全部替换, or its Undo, changes the text of each Chapter: no copy has it, and no read in flight gives it. */
  dropTexts(): void;
  /**
   * Starts a Chapter read. The returned function writes the copy from the read response, only when no other write of
   * that copy started after the read started (ADR 0168).
   */
  chapterRead(chapterId: string): (text: ChapterText) => void;
  /**
   * Starts a read of the open suggestions of a Chapter. The returned function records the Proposal heads of a
   * complete list, or `undefined` for a list that is not complete. A list that is not the last list of the Chapter is
   * a change. The function records nothing when the tab learned of a new or changed Proposal after the start.
   */
  suggestionRead(chapterId: string): (heads: readonly string[] | undefined) => void;
  /** False when the last complete list of the open suggestions of the Chapter does not have the Proposal. */
  canBeOpen(chapterId: string, proposalId: string): boolean;
  /**
   * Reads the open suggestions of a Chapter, with no command, and records the list as `suggestionRead` does. It then reads
   * each Proposal of a complete list whose Revision the copy does not have.
   */
  readSuggestions(chapterId: string): Promise<void>;
  /** The open suggestions of the last complete read, for the cards of an Arriving Chapter and the start of its display. */
  suggestions(chapterId: string): readonly BlockProposalInspect[] | undefined;
  /** Keeps all open suggestions of a Chapter, in the place of the earlier ones. */
  keepSuggestions(chapterId: string, proposals: readonly BlockProposalInspect[]): void;
  /** Takes each Proposal that `changed` names out, for example at the end of a decision. A read in flight does not keep it. */
  dropSuggestions(changed: (proposal: BlockProposalInspect) => boolean): void;
  /** The tab learned of a new or changed Proposal of the Project. */
  proposalsChanged(): void;
  /**
   * The Project Activity events that the tab consumed. A Run can make Proposals, so a Run event is a change, and the tab reads
   * the open suggestions of the open Chapter again. The first read of a page also gives the events from before `openedAt`.
   */
  activity(events: readonly Pick<ProjectActivityEvent, "event_kind" | "stream_sequence">[], openChapterId: string): void;
  /** Reads the text, when the copy has none, and the open suggestions of a Chapter, with no command. */
  read(chapterId: string): void;
  /** The pointer came onto (`inside`) or left a Chapter of the contents. */
  pointer(chapterId: string, inside: boolean): void;
  /** Stops the stay timers and the records of the reads in flight. */
  close(): void;
  /** Calls `listener` after each change of a copy or of a fact. */
  subscribe(listener: () => void): () => void;
  /** A number that each change of a copy or of a fact makes larger. */
  version(): number;
}

/** The paragraphs and headings of a Chapter Revision, as the editor shows them. */
export function editorParagraphs(
  blocks: GetChapterResponse["chapter"]["current_revision"]["blocks"],
): ManuscriptParagraph[] {
  return blocks
    .filter((block) => block.block_kind === "paragraph" || block.block_kind === "heading")
    .map((block) => ({
      manuscript_block_id: block.manuscript_block_id,
      block_kind: block.block_kind === "heading" ? "heading" : "paragraph",
      text: block.text,
      ...block.first_line === undefined ? {} : { first_line: block.first_line },
    }));
}

/** The text of a Chapter read response. */
export function chapterText(read: GetChapterResponse): ChapterText {
  return { title: read.chapter.title, revisionId: read.chapter.current_revision.revision_id,
    blocks: editorParagraphs(read.chapter.current_revision.blocks) };
}

export function createChapterCopies({ scope, openedAt, baseUrl, fetchImpl, timers = {} }: {
  scope: ProjectScope;
  /** The Activity position of the read that opened the Project. Each read of the open suggestions starts after it. */
  openedAt: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  timers?: PageTimers | undefined;
}): ChapterCopies {
  const {
    setTimeoutImpl = (callback, timeout) => globalThis.setTimeout(callback, timeout),
    clearTimeoutImpl = (timer) => globalThis.clearTimeout(timer),
  } = timers;
  const texts = new Map<string, ChapterText>();
  // The last write that started for each copy.
  let writes = 0;
  const lastWrite = new Map<string, number>();
  const noSuggestion = new Set<string>();
  // The Proposals of the last complete list of each Chapter.
  const lists = new Map<string, string>();
  const suggestions = new Map<string, readonly BlockProposalInspect[]>();
  // The number of the last set of each Chapter. A read or a list that started before it changes nothing.
  let sets = 0;
  const lastSet = new Map<string, number>();
  const nextSet = () => { sets += 1; return sets; };
  // What `dropSuggestions` took out during each read in flight, whose answers can be from before it.
  const endedInRead = new Set<((proposal: BlockProposalInspect) => boolean)[]>();
  // The Proposals of one Chapter at a time, so the copies start no more reads at one time than the display of a Chapter.
  let proposalReads: Promise<void> = Promise.resolve();
  const listeners = new Set<() => void>();
  let version = 0;
  const changed = () => {
    version += 1;
    for (const listener of listeners) listener();
  };
  const stays = new Map<string, TimerHandle>();
  const reading = new Set<string>();
  /** A copy with text and the fact "no open suggestion" needs no read. */
  const known = (chapterId: string) => texts.has(chapterId) && noSuggestion.has(chapterId);
  // Each Proposal change starts a new epoch. A read of an earlier epoch records no fact.
  let epoch = 0;
  let closed = false;
  /** `undefined`: the last list was not complete. */
  const setSuggestions = (chapterId: string, proposals: readonly BlockProposalInspect[] | undefined, own: number) => {
    if (closed || own < (lastSet.get(chapterId) ?? 0)) return;
    lastSet.set(chapterId, own);
    if (proposals === undefined) suggestions.delete(chapterId);
    else suggestions.set(chapterId, proposals);
    changed();
  };
  /** Reads and records the list of the open suggestions of a Chapter. */
  const readList = async (chapterId: string) => {
    const record = copies.suggestionRead(chapterId);
    const listed = await readOpenProposalList(scope, chapterId, baseUrl, fetchImpl);
    if (listed.kind !== "listed") return undefined;
    record(listed.complete ? listed.heads : undefined);
    return listed;
  };
  const copies: ChapterCopies = {
    get(chapterId) {
      const text = texts.get(chapterId);
      return text === undefined ? undefined : { ...text, noOpenSuggestion: noSuggestion.has(chapterId) };
    },
    write(chapterId, text) {
      copies.chapterRead(chapterId)(text);
    },
    dropTexts() {
      texts.clear();
      lastWrite.clear();
      changed();
    },
    chapterRead(chapterId) {
      writes += 1;
      const own = writes;
      lastWrite.set(chapterId, own);
      return (text) => {
        if (closed || lastWrite.get(chapterId) !== own) return;
        texts.set(chapterId, text);
        changed();
      };
    },
    suggestionRead(chapterId) {
      const started = epoch;
      return (heads) => {
        if (closed || started !== epoch) return;
        const list = heads === undefined ? undefined : [...heads].sort().join("|");
        // A Proposal can have a target in more than one Chapter, so a new list removes the fact from each copy.
        if (list === undefined || list !== (lists.get(chapterId) ?? "")) copies.proposalsChanged();
        if (list === undefined) {
          lists.delete(chapterId);
          setSuggestions(chapterId, undefined, nextSet());
        } else lists.set(chapterId, list);
        if (list === "") noSuggestion.add(chapterId);
        changed();
      };
    },
    canBeOpen: (chapterId, proposalId) =>
      lists.get(chapterId)?.split("|").some((head) => head.startsWith(`${proposalId}@`)) ?? true,
    readSuggestions(chapterId) {
      const own = nextSet();
      const ended: ((proposal: BlockProposalInspect) => boolean)[] = [];
      endedInRead.add(ended);
      return readList(chapterId).then((listed) => {
        if (listed?.complete !== true) return undefined;
        // The click waits here for the read that the pointer started, and then it has most of the Proposals.
        proposalReads = proposalReads.then(async () => {
          const known = suggestions.get(chapterId) ?? [];
          const read = await Promise.all(listed.locators.map(async (locator, index) =>
            known.find(({ proposal_id, revision_id }) => listed.heads[index] === `${proposal_id}@${revision_id}`)
              ?? (await readProposal(scope, locator, baseUrl, fetchImpl)).proposal));
          const all = read.filter((proposal) => proposal !== undefined);
          if (all.length === read.length) setSuggestions(chapterId, all.filter((proposal) => !ended.some((is) => is(proposal))), own);
        });
        return proposalReads;
      }).finally(() => { endedInRead.delete(ended); });
    },
    suggestions: (chapterId) => suggestions.get(chapterId),
    keepSuggestions(chapterId, proposals) { setSuggestions(chapterId, proposals, nextSet()); },
    dropSuggestions(ended) {
      for (const read of endedInRead) read.push(ended);
      for (const [chapterId, proposals] of suggestions) {
        if (!proposals.some(ended)) continue;
        suggestions.set(chapterId, proposals.filter((proposal) => !ended(proposal)));
        changed();
      }
    },
    proposalsChanged() {
      epoch += 1;
      noSuggestion.clear();
      changed();
    },
    activity(events, openChapterId) {
      if (!events.some((event) => event.event_kind.startsWith("agent_run_") && BigInt(event.stream_sequence) > BigInt(openedAt))) return;
      copies.proposalsChanged();
      // The display of the open Chapter reads the Proposals.
      void readList(openChapterId);
    },
    read(chapterId) {
      if (closed || known(chapterId) || reading.has(chapterId)) return;
      reading.add(chapterId);
      // The text, when the copy has none, and the list of the open suggestions with each Proposal that the copy does not have
      // (#1934). No command goes (ADR 0168). Each read writes its result when it answers.
      const reads: Promise<void>[] = [];
      if (!texts.has(chapterId)) {
        const write = copies.chapterRead(chapterId);
        reads.push(openSelectedChapter({ baseUrl, projectId: scope.project_id, chapterId, expectedScope: scope,
          fetchImpl }).then((opened) => { if (opened.kind === "opened") write(chapterText(opened.chapter)); }));
      }
      reads.push(copies.readSuggestions(chapterId));
      void Promise.all(reads).finally(() => { reading.delete(chapterId); });
    },
    pointer(chapterId, inside) {
      const stay = stays.get(chapterId);
      if (stay !== undefined) {
        clearTimeoutImpl(stay);
        stays.delete(chapterId);
      }
      // A pointer that only moves across the list starts no read.
      if (!inside || closed || known(chapterId)) return;
      stays.set(chapterId, setTimeoutImpl(() => {
        stays.delete(chapterId);
        copies.read(chapterId);
      }, POINTER_STAY_MS));
    },
    close() {
      closed = true;
      for (const stay of stays.values()) clearTimeoutImpl(stay);
      stays.clear();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    version: () => version,
  };
  return copies;
}
