import { type ReactNode, type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { type PlaceRow, placeKey, placeRows, reasonOf, type ReplacementPlaces, type Side } from "./replacement-view.ts";
import "./replacement-list.css";
import { FoldSymbol } from "./ui-symbols.tsx";

/**
 * The places of a replacement in the drawer over the manuscript (docs/design/ui-standards.md, "Workspace"): 拿不准, 不换, and 要换 by
 * Chapter. A place keeps the part that it has at the open of the drawer, so a choice moves no row under the pointer.
 */
export function ReplacementList({ places, titles, currentChapterId, at, waits, onChoose, onOpen, focus }: {
  places: Pick<ReplacementPlaces, "pairs" | "chapters">;
  titles: ReadonlyMap<string, string>;
  /** The open Chapter is the first one of 要换, and it is open. */
  currentChapterId: string | undefined;
  /** The place that the author opened last from this list. */
  at: string | undefined;
  /** The page waits for the Server, so it takes no choice now. */
  waits: boolean;
  /** Absent in a tab that does not edit. */
  onChoose: ((row: PlaceRow, change: boolean) => void) | undefined;
  onOpen: (row: PlaceRow) => void;
  /** Gets the list, for the focus at the open. */
  focus: RefObject<HTMLDivElement | null>;
}) {
  const rows = placeRows(places);
  const [first] = useState<ReadonlyMap<string, Side>>(() => new Map(rows.map((row) => [placeKey(row), row.place.side])));
  const partOf = (row: PlaceRow) => first.get(placeKey(row)) ?? row.place.side;
  const atRow = rows.find((row) => placeKey(row) === at);
  const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set([currentChapterId ?? "",
    ...atRow !== undefined && partOf(atRow) === "change" ? [atRow.chapterId] : []]));
  const target = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { target.current?.scrollIntoView({ block: "center" }); }, []);

  const parts = { unsure: [] as PlaceRow[], keep: [] as PlaceRow[], change: [] as PlaceRow[] };
  for (const row of rows) parts[partOf(row)].push(row);
  /** The count of a part is the one of now. */
  const count = (side: Side) => rows.filter(({ place }) => place.side === side).length;
  const chapters = [...new Set(parts.change.map(({ chapterId }) => chapterId))]
    .sort((left, right) => Number(right === currentChapterId) - Number(left === currentChapterId));
  const titleOf = (chapterId: string) => titles.get(chapterId) ?? "章节暂不可读";
  const row = (each: PlaceRow, where: string | undefined) => {
    const key = placeKey(each);
    return <Place key={key} row={each} pairs={places.pairs} where={where} element={key === at ? target : undefined} waits={waits} onChoose={onChoose} onOpen={onOpen} />;
  };
  const heading = (side: Side, name: string, words?: ReactNode) => <h3>{name} · {count(side)} 处{words}</h3>;
  return <div ref={focus} className="replacement-list soft-edge" tabIndex={-1} data-replacement-list="">
    {parts.unsure.length === 0 ? null : <section data-replacement-part="unsure">
      {heading("unsure", "拿不准", <small>先不换，由你来定</small>)}{parts.unsure.map((each) => row(each, titleOf(each.chapterId)))}</section>}
    {parts.keep.length === 0 ? null : <section data-replacement-part="keep">
      {heading("keep", "不换")}{parts.keep.map((each) => row(each, titleOf(each.chapterId)))}</section>}
    {parts.change.length === 0 ? null : <section data-replacement-part="change">
      {heading("change", "要换")}
      {chapters.map((chapterId) => {
        const own = parts.change.filter((each) => each.chapterId === chapterId);
        const open = opened.has(chapterId);
        return <div key={chapterId} data-replacement-chapter={chapterId}>
          <button type="button" className="replacement-chapter" aria-expanded={open} onClick={() => {
            setOpened((now) => new Set(open ? [...now].filter((id) => id !== chapterId) : [...now, chapterId]));
          }}><FoldSymbol /><span>{titleOf(chapterId)}</span><small>{own.length} 处</small></button>
          {open ? own.map((each) => row(each, undefined)) : null}
        </div>;
      })}</section>}
  </div>;
}

function Place({ row, pairs, where, element, waits, onChoose, onOpen }: {
  row: PlaceRow;
  pairs: ReplacementPlaces["pairs"];
  /** The title of the Chapter, outside 要换. */
  where: string | undefined;
  element: RefObject<HTMLDivElement | null> | undefined;
  waits: boolean;
  onChoose: ((row: PlaceRow, change: boolean) => void) | undefined;
  onOpen: (row: PlaceRow) => void;
}) {
  const { block: { text }, place } = row;
  const { text: old, replacement } = pairs[place.pair]!;
  const changes = place.side === "change";
  const reason = reasonOf(place);
  const line = [where, reason].filter((part) => part !== undefined).join(" · ");
  const settled = where === undefined && !place.chosen;
  const choice = useRef<HTMLDivElement>(null);
  const button = (change: boolean) => <button type="button" aria-pressed={changes === change} disabled={waits}
    onClick={() => { if (place.side !== (change ? "change" : "keep")) onChoose!(row, change); }}>{change ? "换" : "不换"}</button>;
  return <div ref={element} className="replacement-place" data-replacement-place={placeKey(row)} data-replacement-side={place.side}>
    <button type="button" className="replacement-sentence" onClick={() => { onOpen(row); }}>
      <span>{text.slice(place.sentence_start, place.start)}{changes ? <><del>{old}</del>{replacement === "" ? null : <mark>{replacement}</mark>}</>
        : <mark>{old}</mark>}{text.slice(place.end, place.sentence_end)}</span>
      {line === "" ? null : <small>{line}</small>}
    </button>
    {onChoose === undefined ? null : settled
      ? <button type="button" className="replacement-keep" data-replacement-keep="" disabled={waits} onClick={() => {
        // The choice comes in the place of this button, and the focus goes to it, so the keys stay in the drawer.
        flushSync(() => { onChoose(row, false); });
        choice.current?.querySelector<HTMLElement>('[aria-pressed="true"]')?.focus({ preventScroll: true });
      }}>不换</button>
      : <div ref={choice} className="settings-choice" role="group" aria-label={`${old}：换还是不换`}>{button(true)}{button(false)}</div>}
  </div>;
}
