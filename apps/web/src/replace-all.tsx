import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { SearchManuscriptResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type ActEnd, type AuthorQueue, type Entry, isReplace, undosOf } from "./author-queue.ts";
import type { ServerActs } from "./chapter-edit-history.ts";
import { composing } from "./composing.ts";
import { focusIsFree } from "./tree-change.ts";
import { ReplaceSymbol } from "./ui-symbols.tsx";
import "./undo-foot.css";

type Match = SearchManuscriptResponse["items"][number];

/** What the page gives to 全部替换 of the search. */
export interface ReplaceAll {
  queue: Pick<AuthorQueue, "snapshot" | "subscribe">;
  acts: ServerActs;
  /** A Chapter opens, so the page does not know the text that the press changes. */
  waits: boolean;
  /** `matches` are the ones of the list that the act can change. `began` runs when the act is in the queue. `ended` gets no end for an act that did not start. */
  press: (search: string, replacement: string, matches: readonly Match[], began: () => void, ended: (end: ActEnd | undefined) => void) => void;
  /** Does one ⌘Z. */
  undo: (pressed: Element | null) => void;
}

/** The last 全部替换 of the open search. */
interface Made {
  /** The place of its entry, and of the latest act of the author directly after its press. */
  readonly place: number;
  readonly since: number;
  /** The matches of the press. ⌘Z shows them again. */
  readonly before: readonly Match[];
  /** The number of the changed matches: at the press of a complete list, and in the answer. */
  readonly count: number | undefined;
  /** The search read the matches again after the answer. */
  readonly read: boolean;
}

const NONE: readonly Entry[] = [];
const noChanges = () => () => {};

/**
 * 替换 in the search of the manuscript (docs/design/ui-standards.md, "Manuscript tree"). `items` are the matches of the answer to
 * `query`, `complete` tells that the answer has each match, and `readAgain` reads them again.
 */
export function useReplaceAll({ replace, items, complete, query, current, readAgain, searchField, onPress }: {
  replace: ReplaceAll | undefined;
  items: readonly Match[];
  complete: boolean;
  query: string | undefined;
  /** The matches are the answer to the text in the search field. */
  current: boolean;
  /** `wasRead` runs when the matches came. */
  readAgain: () => void;
  searchField: RefObject<HTMLInputElement | null>;
  onPress: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [made, setMade] = useState<Made>();
  const input = useRef<HTMLInputElement>(null);
  const entries = useSyncExternalStore(replace?.queue.subscribe ?? noChanges, () => replace?.queue.snapshot().entries ?? NONE);
  /** The act is on the line until the next act of the author. Each letter is one, so nothing else of `acts` draws the workspace. */
  const isLatest = useSyncExternalStore(replace?.acts.subscribe ?? noChanges, () => made !== undefined && replace?.acts.last === made.since);
  useLayoutEffect(() => { if (open) input.current?.focus(); }, [open]);

  const state = made === undefined ? "none" : undosOf(entries).some(({ ofReplace }) => ofReplace === true) ? "undoing"
    : entries.some(isReplace) ? "waits" : replace?.acts.at(made.place) !== undefined ? "applied" : "gone";
  const [again, now] = [useRef(readAgain), useRef(state)];
  again.current = readAgain;
  now.current = state;
  // The act has its answer, or it went back: the list gets the matches of now.
  useEffect(() => {
    if (state === "applied" || state === "gone") again.current();
  }, [state]);

  const stays = (match: Match) => match.open_suggestion;
  // Before the answer, a list that does not have each match does not tell which ones stay.
  const shown = made === undefined || state === "applied" && made.read ? items
    : state === "undoing" || state === "gone" || made.count === undefined ? made.before : made.before.filter(stays);
  const onlyKept = complete && shown.length > 0 && shown.every(stays);
  // A press waits for an open IME composition, and a second press in that time is the same one.
  const pressed = useRef(false);
  const press = () => {
    if (replace === undefined || query === undefined || pressed.current) return;
    onPress();
    pressed.current = true;
    const changes = items.filter((match) => !stays(match));
    const count = complete ? changes.length : undefined;
    let place: number | undefined;
    replace.press(query, text, changes, () => {
      pressed.current = false;
      place = replace.queue.snapshot().entries.at(-1)!.place;
      setMade({ place, since: replace.acts.last, before: items, count, read: false });
    }, (end) => {
      pressed.current = false;
      if (end?.kind !== "applied") toUndo.current = false;
      const effect = end?.kind === "applied" ? end.replaced : undefined;
      if (effect?.kind === "authoritative_applied") setMade((now) => now?.place === place ? now && { ...now, count: Number(effect.replaced_count) } : now);
    });
  };
  const done = (state === "waits" || state === "applied") && isLatest ? made?.count : undefined;
  // The new words can have the old ones, so other matches can stand beside the ones that stay.
  const kept = done !== undefined && complete ? shown.filter(stays) : open && onlyKept ? shown : [];
  // A press with a key takes its button away, so the focus goes on: from 全部替换 to 撤销, where ⌘Z takes the act back, and
  // from 撤销 to a field, because 全部替换 waits for the end of the Undo. A press with the pointer gives no control the focus.
  const undoButton = useRef<HTMLButtonElement>(null);
  const toUndo = useRef(false);
  useLayoutEffect(() => {
    if (!toUndo.current || undoButton.current === null) return;
    toUndo.current = false;
    // The drawer gave the focus to 逐处查看 at its close.
    if (focusIsFree() || document.activeElement?.matches("[data-search-each]")) undoButton.current.focus();
  });
  /** The key of the press can still be down, and it does not press the next button. */
  const holdsKey = (event: KeyboardEvent) => { if (event.repeat && event.key === "Enter") event.preventDefault(); };
  /** 全部替换, in the box of the search and in the foot of the drawer. */
  const all = <button type="button" className="undo-button" data-replace-all=""
    disabled={!current || text === query || onlyKept || replace?.waits || state !== "none" && state !== "applied"} onKeyDown={holdsKey} onClick={(event) => {
      toUndo.current = event.detail === 0;
      press();
    }}>全部替换</button>;
  return {
    shown,
    /** An act is on the line, and it reads the matches at its own end. */
    reads: made !== undefined,
    /** The matches of now came. After a failed read they come with a later one, and the matches of the press stay. */
    wasRead: () => {
      if (now.current === "gone") setMade(undefined);
      else if (now.current === "applied") setMade((act) => act && { ...act, read: true });
    },
    /** A new search text ends the last 全部替换 for the search. */
    ends: () => { setMade(undefined); },
    closes: () => {
      setMade(undefined);
      setOpen(false);
      setText("");
    },
    /** The new words of a match, while the field is open. */
    replacement: (match: Match) => open && !stays(match) ? text : undefined,
    /** The words of the title of the drawer after the ones of the search. */
    title: open && text !== "" ? ` → ${text}` : "",
    row: !open || replace === undefined ? null : <div className="tree-search-row" data-replace-row="">
      <span className="tree-search-symbol"><ReplaceSymbol /></span>
      <input ref={input} name="manuscript-replacement" aria-label="替换为" placeholder="替换为" maxLength={1024} value={text}
        onChange={(event) => { setText(event.currentTarget.value); }}
        onKeyDown={(event) => {
          if (composing(event)) return;
          if (event.key === "Enter") event.preventDefault();
          if (event.key !== "Escape") return;
          event.preventDefault();
          setOpen(false);
          searchField.current?.focus();
        }} />
    </div>,
    /** The words of the line after the act, in the place of the count. */
    done: done === undefined ? undefined : `已替换 ${done} 处。`,
    /** The buttons of the line. `each` is 逐处查看, which stands at the sentence of the kept matches after the act. */
    buttons: (each: ReactNode) => done !== undefined
      // 撤销 comes under the pointer, so the second click of a double click on 全部替换 takes nothing back.
      ? <button ref={undoButton} type="button" className="undo-button" data-replace-undo="" onKeyDown={holdsKey}
        onClick={(event) => {
          if (event.detail > 1) return;
          if (event.detail === 0) (input.current ?? searchField.current)?.focus();
          replace?.undo(document.activeElement);
        }}>撤销</button>
      : shown.length === 0 ? null : <>{each}{replace === undefined ? null : open ? all
        : <button type="button" className="tree-search-button" data-replace-open="" onClick={() => { setOpen(true); }}>替换</button>}</>,
    kept: (each: ReactNode) => kept.length === 0 ? null : <p data-replace-kept="">
      还有 {kept.length} 处没换：{new Set(kept.map((match) => match.manuscript_block_id)).size === 1 ? "那一段" : "那几段"}有待处理的建议，接受或拒绝之后可以再换。{
        done === undefined ? null : each}</p>,
    foot: !open || replace === undefined ? undefined : all,
  };
}
