import { writeKeptTexts } from "./journal-partitions.ts";
import type { RecoveryRow } from "./local-recovery-record.ts";
import { changeTexts, type TextChange, type UnsavedText } from "./text-record.ts";

const hasChange = ({ remove, put, list }: TextChange) => [remove, put, list].some((items) => (items?.length ?? 0) > 0);

/** One change with the effect of `first` and then `next`. */
function bothChanges(first: TextChange, next: TextChange): TextChange {
  const without = (texts: readonly UnsavedText[] = [], leave: readonly UnsavedText[] = []) =>
    texts.filter(({ sequence }) => !leave.some((text) => text.sequence === sequence));
  return { remove: [...without(first.remove, next.remove), ...next.remove ?? []],
    put: [...without(without(first.put, next.remove), next.put), ...next.put ?? []],
    list: [...first.list ?? [], ...next.list ?? []] };
}

export interface TextWrites {
  /** Adds a change and writes. After the loss of the rows, it writes only the rows of the list. */
  add(change: TextChange): Promise<boolean>;
  /** Writes what waits. True when the store has everything. */
  write(): Promise<boolean>;
  /** The store does not have the last state of the page. */
  readonly waits: boolean;
  /**
   * The page is the one place of a text, or of the deletion of a text that the store has and that never went out: it would
   * come back at a load. A row that only gets its request, or leaves after its end, changes no text.
   */
  readonly onlyOnPage: boolean;
  /** The last write failed, for example on a full disk. The change waits for the next `add` or `write`. */
  readonly failed: boolean;
  /** Another page has the edit. */
  readonly lost: boolean;
  /** Counts the writes that put a row into 本地恢复内容. */
  readonly listWrites: number;
  close(): void;
}

/**
 * The one writer of the rows of `page`. `texts` are the rows in the store. When another page takes them, this page writes
 * one time the rows of 本地恢复内容 that `whenLost` gives. `isStored` tells if the store has a text.
 */
export function createTextWrites({ database: opened, openDatabase, page, texts, whenLost, onEnd }: {
  database: IDBDatabase;
  openDatabase: () => Promise<IDBDatabase>;
  page: string;
  texts: readonly UnsavedText[];
  whenLost: (isStored: (text: UnsavedText) => boolean) => readonly RecoveryRow[];
  onEnd: () => void;
}): TextWrites {
  let database: IDBDatabase | undefined = opened;
  let pending: TextChange = {};
  // The change of the write that runs.
  let current: TextChange = {};
  let writing: Promise<boolean> | undefined;
  let [failed, lost, listWrites] = [false, false, 0];
  const stored = new Map(texts.map(({ sequence, after }) => [sequence, after]));
  const writeOnce = async (change: TextChange): Promise<void> => {
    database ??= await openDatabase();
    if (lost) await writeKeptTexts(database, change.list ?? []);
    else if (!await changeTexts(database, page, change)) {
      lost = true;
      pending = { list: [...change.list ?? [], ...pending.list ?? [], ...whenLost(({ sequence, after }) => stored.get(sequence) === after)] };
      return;
    }
    for (const { sequence } of change.remove ?? []) stored.delete(sequence);
    for (const { sequence, after } of change.put ?? []) stored.set(sequence, after);
    if ((change.list?.length ?? 0) > 0) listWrites += 1;
  };
  const writeAll = async (): Promise<boolean> => {
    do {
      const change = current = pending;
      pending = {};
      try {
        await writeOnce(change);
        failed = false;
      } catch {
        pending = bothChanges(change, pending);
        failed = true;
        // The connection can be dead, so the next write opens the store again.
        database?.close();
        database = undefined;
      }
      current = {};
    } while (!failed && hasChange(pending));
    writing = undefined;
    onEnd();
    return !failed;
  };
  const write = () => writing ??= hasChange(pending) ? writeAll() : undefined;
  return {
    add(change) {
      pending = bothChanges(pending, lost ? { list: change.list ?? [] } : change);
      return this.write();
    },
    write: () => write() ?? Promise.resolve(true),
    get waits() { return writing !== undefined || hasChange(pending); },
    get onlyOnPage() {
      return [current, pending].some(({ remove = [], put = [], list = [] }) => list.length > 0
        || remove.some(({ sequence, sent }) => sent === undefined && stored.has(sequence))
        || put.some(({ sequence, after }) => stored.get(sequence) !== after));
    },
    get failed() { return failed; },
    get lost() { return lost; },
    get listWrites() { return listWrites; },
    close() { database?.close(); },
  };
}
