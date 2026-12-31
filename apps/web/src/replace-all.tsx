import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { SearchManuscriptResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type ActEnd, type AuthorQueue, type Entry, isReplace, undosOf } from "./author-queue.ts";
import type { ServerActs } from "./chapter-edit-history.ts";
import { composing } from "./composing.ts";
import { chosenAlso, type PlaceRow, placeKey, placeRows, replacementCounts, type ReplacementPlaces, type SearchChoice, withChoice } from "./replacement-view.ts";
import type { ListedMatch } from "./tree-acts.ts";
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
  /** `choices` are the ones of the author for the places of the search, and `matches` are the ones of the list that the act can change. `began` runs when the act is in the queue. `ended` gets no end for an act that did not start. */
  press: (search: string, replacement: string, choices: readonly SearchChoice[], matches: readonly ListedMatch[],
    began: () => void, ended: (end: ActEnd | undefined) => void) => void;
  /** Does one ⌘Z. */
  undo: (pressed: Element | null) => void;
}

/** The last 全部替换 of the open search. */
interface Made {
  /** The place of its entry, and of the latest act of the author directly after its press. */
  readonly place: number;
  readonly since: number;
  /** The matches of the press, which ⌘Z shows again, and the ones of them that stay. */
  readonly before: readonly Match[];
  readonly stay: readonly Match[];
  /** The number of the changed matches: at the press of a complete list, and in the answer. */
  readonly count: number | undefined;
  /** The search read the matches again after the answer. */
  readonly read: boolean;
}

/** The places of the search, which its drawer shows while the field 替换为 is open. */
type SearchPlaces = Pick<ReplacementPlaces, "pairs" | "chapters">;

const NONE: readonly Entry[] = [];
const NO_CHOICES: readonly SearchChoice[] = [];
const noChanges = () => () => {};

/**
 * 替换 in the search of the manuscript (docs/design/ui-standards.md, "Manuscript tree"). `items` are the matches of the answer to
 * `query`, `complete` tells that the answer has each match, and `readAgain` reads them again.
 */
export function useReplaceAll({ replace, items, answer, readPlaces, placesFailed, isDeleted, complete, query, current, readAgain, searchField, onPress }: {
  replace: ReplaceAll | undefined;
  items: readonly Match[];
  /** Another object at each answer of the search. The places read again with it. */
  answer: object | undefined;
  readPlaces: (query: string, choices: readonly SearchChoice[]) => Promise<SearchPlaces>;
  /** The drawer keeps what it shows, and the next move of the author to the search reads again. */
  placesFailed: () => void;
  isDeleted: (chapterId: string) => boolean;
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
  // The author chooses 不换 or 换 for a place. The Server gets the choices with each read and with the press, and stores none.
  const [choices, setChoices] = useState(NO_CHOICES);
  const [found, setFound] = useState<{ query: string; places: SearchPlaces }>();
  /** The place that the author opened last from the drawer. */
  const [at, setAt] = useState<string>();
  const reads = useRef(0);
  const [ask, failed, chosen] = [useRef(readPlaces), useRef(placesFailed), useRef(choices)];
  ask.current = readPlaces;
  failed.current = placesFailed;
  chosen.current = choices;
  useEffect(() => {
    if (!open || answer === undefined || query === undefined) return;
    const mine = ++reads.current;
    ask.current(query, chosen.current).then((places) => { if (mine === reads.current) setFound({ query, places }); },
      () => { if (mine === reads.current) failed.current(); });
  }, [open, answer]);
  /** The places are from before an act or for another search, also the ones of a read that waits. */
  const forgets = () => {
    reads.current += 1;
    setFound(undefined);
  };
  const input = useRef<HTMLInputElement>(null);
  /** The field shows. A tab that does not edit has no 替换, also when it lost the edit with the open field. */
  const writes = open && replace !== undefined;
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

  const places = () => {
    if (!writes || found === undefined || found.query !== query) return undefined;
    const chapters = found.places.chapters.filter(({ chapter_id: id }) => !isDeleted(id));
    // The read can be from before the last choice.
    return choices.reduce<SearchPlaces>((now, choice) => withChoice(now, choice), { chapters, pairs: [{ text: query, replacement: text }] });
  };
  const known = state === "none" || state === "applied" && made!.read ? places() : undefined;
  const counts = known && replacementCounts(known);
  // A press leaves a paragraph with an open suggestion, and the drawer shows it so. `staying` has only the places that stay for a choice.
  const [changing, staying] = counts === undefined ? [undefined, 0] : [counts.change - counts.held, counts.keep + counts.unsure];
  const kept = new Set(known && placeRows(known).filter(({ place }) => place.side !== "change")
    .map(({ block, place }) => `${block.manuscript_block_id}:${place.start}`));
  const held = (match: Match) => match.open_suggestion;
  const stays = (match: Match) => held(match) || kept.has(`${match.manuscript_block_id}:${match.start}`);
  // Before the answer, a list that does not have each match does not tell which ones stay.
  const shown = made === undefined || state === "applied" && made.read ? items
    : state === "undoing" || state === "gone" || made.count === undefined ? made.before : made.stay;
  const onlyKept = complete && shown.length > 0 && shown.every(held);
  // A press waits for an open IME composition, and a second press in that time is the same one.
  const pressed = useRef(false);
  const press = () => {
    if (replace === undefined || query === undefined || pressed.current) return;
    onPress();
    pressed.current = true;
    const stay = items.filter(stays);
    const changes: ListedMatch[] = known === undefined ? items.filter((match) => !stays(match))
      .map((match) => ({ chapterId: match.chapter_id, blockId: match.manuscript_block_id, start: Number(match.start), pair: 0 }))
      : placeRows(known).filter(({ block, place }) => place.side === "change" && !block.held)
        .map(({ chapterId, block, place }) => ({ chapterId, blockId: block.manuscript_block_id, start: place.start, pair: 0 }));
    const count = known !== undefined || complete ? changes.length : undefined;
    let place: number | undefined;
    replace.press(query, text, choices, changes, () => {
      pressed.current = false;
      place = replace.queue.snapshot().entries.at(-1)!.place;
      setMade({ place, since: replace.acts.last, before: items, stay, count, read: false });
      forgets();
    }, (end) => {
      pressed.current = false;
      if (end?.kind !== "applied") toUndo.current = false;
      const effect = end?.kind === "applied" ? end.replaced : undefined;
      if (effect?.kind === "authoritative_applied") setMade((now) => now?.place === place ? now && { ...now, count: Number(effect.replaced_count) } : now);
    });
  };
  const done = (state === "waits" || state === "applied") && isLatest ? made?.count : undefined;
  // The new words can have the old ones, so other matches can stand beside the ones that stay.
  const waiting = done !== undefined && complete ? shown.filter(held) : open && onlyKept ? shown : [];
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
    disabled={!current || text === query || onlyKept
      // Without the places, the label cannot tell how many of them stay.
      || (changing === undefined ? choices.length > 0 : changing === 0) || replace?.waits || state !== "none" && state !== "applied"} onKeyDown={holdsKey} onClick={(event) => {
      toUndo.current = event.detail === 0;
      press();
    }}>{changing === undefined || changing === 0 || staying === 0 ? "全部替换" : `替换 ${changing} 处`}</button>;
  return {
    shown,
    /** An act is on the line, and it reads the matches at its own end. */
    reads: made !== undefined,
    /** The matches of now came. After a failed read they come with a later one, and the matches of the press stay. */
    wasRead: () => {
      if (now.current === "gone") {
        setMade(undefined);
        forgets();
      } else if (now.current === "applied") setMade((act) => act && { ...act, read: true });
    },
    /** A new search text ends the last 全部替换 for the search. */
    ends: () => {
      setMade(undefined);
      setChoices(NO_CHOICES);
      setAt(undefined);
      forgets();
    },
    closes: () => {
      setMade(undefined);
      setChoices(NO_CHOICES);
      setAt(undefined);
      forgets();
      setOpen(false);
      setText("");
    },
    /** The places of the drawer, with the choices of the author. */
    places: known,
    at,
    chooses: (row: PlaceRow, change: boolean) => { setChoices((now) => chosenAlso(now, row, change)); },
    opens: (row: PlaceRow) => { setAt(placeKey(row)); },
    /** The counts of the places, when one of them stays. */
    counts: counts === undefined || staying + counts.held === 0 ? undefined : `要换 ${changing} 处，${staying + counts.held} 处不动`,
    /** The new words of a match, while the field is open. */
    replacement: (match: Match) => writes && !stays(match) ? text : undefined,
    /** The words of the title of the drawer after the ones of the search. */
    title: writes && text !== "" ? ` → ${text}` : "",
    row: !writes ? null : <div className="tree-search-row" data-replace-row="">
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
    kept: (each: ReactNode) => waiting.length === 0 ? null : <p data-replace-kept="">
      还有 {waiting.length} 处没换：{new Set(waiting.map((match) => match.manuscript_block_id)).size === 1 ? "那一段" : "那几段"}有待处理的建议，接受或拒绝之后可以再换。{
        done === undefined ? null : each}</p>,
    foot: writes ? all : undefined,
  };
}
