import type { ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { ChapterHistory } from "./chapter-edit-history.ts";
import { paragraphsEqual } from "./manuscript-doc.ts";
import type { TextMarks } from "./text-marks.ts";
import { toList } from "./text-place.ts";
import { takeTexts, type TextChange, type UnsavedCandidateText, type UnsavedChapterText, type UnsavedText } from "./text-record.ts";
import type { SentText } from "./text-save.ts";
import { createTextWrites } from "./text-writes.ts";

export const inChapter = (text: UnsavedText): text is UnsavedChapterText => text.candidate === undefined;
export const inCandidate = (text: UnsavedText): text is UnsavedCandidateText => text.candidate !== undefined;
export const isSent = (text: UnsavedText): text is SentText => text.sent !== undefined;
export const changesNothing = (text: UnsavedText): boolean => text.candidate === undefined ? paragraphsEqual(text.before, text.after)
  : text.before === text.after;

/** What only the memory of the page has of a text. */
export interface TextInputs extends TextMarks {
  /** No other input joins this text. */
  readonly alone?: boolean;
  /** The Block of a text with no change that takes saves back (`requestOf`). */
  readonly freeBlock?: string | undefined;
}

/** The unsaved texts in the memory of the page. It changes them at once, and then their rows. */
export async function takePageTexts({ scope, openDatabase, mintId, onChange }: {
  scope: ProjectScope; openDatabase: () => Promise<IDBDatabase>; mintId: () => string; onChange: () => void }) {
  // The rows of the list name no Editor Session, because a text has none.
  const place = { project_scope: scope, journal_partition_id: `${scope.owner_user_id}:${scope.project_id}` };
  const page = mintId();
  const database = await openDatabase();
  const taken = await takeTexts(database, page).catch((error: unknown) => {
    database.close();
    throw error;
  });
  let { texts, next } = taken;
  let closed = false;
  const inputs = new Map<string, TextInputs>();
  const inputsOf = ({ key }: UnsavedText): TextInputs => inputs.get(key) ?? { marks: [], history: undefined };
  const writes = createTextWrites({ database, openDatabase, page, texts, onEnd: onChange, whenLost: (isStored) =>
    // The page that has the rows can put them into the list too, so these ones have new keys.
    toList(texts.filter((text) => !isStored(text)).map((text) => ({ ...text, key: mintId() })), place).list ?? [] });
  return {
    /** The store has a text that this page cannot read. */
    unread: taken.unread,
    place,
    writes,
    get all(): readonly UnsavedText[] { return texts; },
    /** The texts have their end, or another page has them. */
    get isOver() { return closed || writes.lost; },
    /** The last sequence that a text has. */
    get last() { return next - 1; },
    /** Keeps `count` sequences for texts that come later, and gives the first one. */
    keepPlaces(count: number): number {
      next += count;
      return next - count;
    },
    newText: (chapterId: string) => ({ sequence: next, key: mintId(), chapter_id: chapterId }),
    inputsOf,
    setInputs(key: string, own: TextInputs): void { inputs.set(key, own); },
    /** A text in the place of others gets their marks, with the history of the open Chapter. True when the store has all. */
    change(step: TextChange, history?: ChapterHistory): Promise<boolean> {
      const { remove = [], put = [], list = [] } = step;
      if (closed || remove.length + put.length + list.length === 0) return writes.write();
      const marks = remove.flatMap((text) => inputsOf(text).marks);
      for (const { key, sequence } of put) {
        if (!inputs.has(key) && !texts.some((text) => text.key === key)) inputs.set(key, { marks, history });
        next = Math.max(next, sequence + 1);
      }
      const leaves = new Set([...remove, ...put].map(({ sequence }) => sequence));
      texts = [...texts.filter(({ sequence }) => !leaves.has(sequence)), ...put].sort((left, right) => left.sequence - right.sequence);
      for (const { key } of remove) if (!texts.some((text) => text.key === key)) inputs.delete(key);
      const end = writes.add(step);
      onChange();
      return end;
    },
    /** True after the last write. False, and nothing ends, when no place takes it. A deleted Project gets no write. */
    async close(deleted: boolean): Promise<boolean> {
      while (!deleted && writes.waits) if (!await writes.write()) return false;
      closed = true;
      writes.close();
      return true;
    },
  };
}
