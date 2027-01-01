import { useRef, useState } from "react";

import type { ActFailure, SentRequest } from "./author-queue.ts";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "./historical-acknowledgement.ts";
import type { AuthorAct, Tree, TreeItem } from "./tree-acts.ts";
import { focusIsFree, TREE_CHANGED_SENTENCE, type TreeChanges } from "./tree-change.ts";

/**
 * A failed act of an item. A failed rename gives the typed text back to its field (ADR 0123). `above`: the field above the
 * text sent it. That field takes the failure back while it shows the Chapter, and else the row of the tree has it.
 */
export interface ItemFailure { sentence: string; title?: string; above?: boolean; focus: boolean; lost?: SentRequest | undefined;
  /** The sentence of a later move that failed. The title that waits in its field stays. */
  move?: string | undefined }
export const sentenceOf = ({ move, sentence }: ItemFailure): string => move ?? sentence;
/**
 * What the page keeps for each item of the tree, by its id, because a move to another Volume makes the row again: the
 * failure that shows, the last act of each kind, and the item whose ⋯ had the focus when its row went.
 */
export interface TreeItemMemory {
  failures: ReadonlyMap<string, ItemFailure>;
  fail: (itemId: string, next: ItemFailure | undefined | ((now: ItemFailure | undefined) => ItemFailure | undefined)) => void;
  /** A later act of a kind that ends with no sentence makes the sentence of an earlier one false. */
  last: Map<string, object>;
  focused: { current: string | undefined };
}

export function useTreeItemMemory(tree: Tree | undefined): TreeItemMemory {
  const [failures, setFailures] = useState<TreeItemMemory["failures"]>(new Map());
  const [last] = useState(() => new Map<string, object>());
  const focused = useRef<string>(undefined);
  const items = new Set(tree?.volumes.flatMap(({ volume_id: id, chapters }) => [id, ...chapters.map((chapter) => chapter.chapter_id)]));
  // An item that comes back with an undo has no sentence from before its delete.
  if (tree !== undefined && [...failures.keys()].some((id) => !items.has(id))) {
    setFailures(new Map([...failures].filter(([id]) => items.has(id))));
  }
  return { failures, last, focused, fail: (itemId, change) => {
    setFailures((now) => {
      const failure = typeof change === "function" ? change(now.get(itemId)) : change;
      if (failure === undefined && !now.has(itemId)) return now;
      const next = new Map(now);
      if (failure === undefined) next.delete(itemId);
      else next.set(itemId, failure);
      return next;
    });
  } };
}

const NOUNS: Record<TreeItem, string> = { chapter: "章节", volume: "卷" };
const failureSentence = (act: "rename" | "move", item: TreeItem, failure: ActFailure): string => ({
  refused: act === "move" ? `无法移动${NOUNS[item]}。` : `无法重命名${NOUNS[item]}。`,
  conflicted: TREE_CHANGED_SENTENCE,
  unconfirmed: act === "move" ? "移动未确认。请重试。" : "重命名未确认，标题已保留。请按 Enter 重试。",
  historical: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
})[failure];

/** `onUpdated` runs after an applied answer. It reads the tree. */
export interface TreeItemActs { changes: TreeChanges; memory: TreeItemMemory; onUpdated: () => void }
export type ItemAct = Extract<AuthorAct, { kind: "rename" | "move" | "move-to-volume" }>;

/** Adds a rename or a move at its press. Its item keeps the failure. `typed` is the text of the field of a rename. */
export function sendItemAct({ changes, memory, onUpdated }: TreeItemActs, act: ItemAct, typed?: Pick<ItemFailure, "title" | "above">) {
  const own = {};
  const { target } = act;
  const item = act.kind === "move-to-volume" ? "chapter" : act.item;
  const kindOfAct = act.kind === "rename" ? "rename" : "move";
  const slot = `${kindOfAct} ${target}`;
  const failure = memory.failures.get(target);
  // An Enter with the same title sends the same request again, so the page gets the Author Action of a lost answer.
  const lost = act.kind === "rename" && failure?.title?.trim() === typed?.title?.trim() ? failure?.lost : undefined;
  // A move keeps a title that waits in its field after a failed rename.
  const waits = (now: ItemFailure | undefined) => kindOfAct === "move" && now?.title !== undefined ? now : undefined;
  memory.fail(target, (now) => waits(now) && { ...now!, move: undefined });
  if (changes.add(act, (end) => {
    if (end.kind === "applied") onUpdated();
    else if ("treeRead" in end && memory.last.get(slot) === own) {
      const sentence = failureSentence(kindOfAct, item, end.kind);
      const focus = focusIsFree();
      memory.fail(target, (now) => waits(now) ? { ...now!, move: sentence } : { ...typed, sentence, focus, lost: end.lost });
    }
  }, lost)) memory.last.set(slot, own);
}
