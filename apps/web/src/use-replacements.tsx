import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";

import { readReplacementPlaces, RELEASE_1_OPERATIONS } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AuthorQueue } from "./author-queue.ts";
import type { ServerActs } from "./chapter-edit-history.ts";
import { ManuscriptDrawer } from "./manuscript-drawer.tsx";
import type { SearchPlace } from "./manuscript-search.tsx";
import { useReadOnlyTab } from "./read-only-line.tsx";
import { replaceLabel, type ReplacementHost } from "./replacement-card.tsx";
import { createReplacementCards } from "./replacement-cards.ts";
import { ReplacementList } from "./replacement-list.tsx";
import { type PlaceRow, placeKey, replacementCounts, type ReplacementPlaces } from "./replacement-view.ts";
import { focusIsFree } from "./tree-change.ts";

/**
 * The replacements that the assistant suggests in the open Project, and the drawer 逐处查看 of one of them
 * (docs/design/ui-standards.md, "Workspace").
 */
export function useReplacements({ projectId, baseUrl, fetchImpl, queue, acts, saved, chapterTitles, currentChapterId, waits, onShowPlace, onOpen, press }: {
  projectId: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  queue: AuthorQueue;
  acts: ServerActs;
  /** It changes with each save of the manuscript that the page knows. */
  saved: string;
  chapterTitles: ReadonlyMap<string, string>;
  currentChapterId: string | undefined;
  /** A Chapter opens, so the page does not know the text that a press changes. */
  waits: boolean;
  onShowPlace: (place: SearchPlace) => void;
  /** The drawer opens. */
  onOpen: () => void;
  /** Puts each act of the author into the queue. */
  press: {
    replace: (toolCallId: string, places: ReplacementPlaces, began: () => void) => void;
    refuse: (toolCallId: string, began: () => void) => void;
    choose: (toolCallId: string, row: PlaceRow, change: boolean, ended: (applied: boolean) => void) => void;
    undo: (pressed: Element | null) => void;
  };
}) {
  const latest = useRef(acts);
  latest.current = acts;
  const [cards] = useState(() => createReplacementCards({ queue, acts: () => latest.current,
    read: (toolCallId) => readReplacementPlaces({ baseUrl, projectId, fetchImpl, request: {
      schema_id: RELEASE_1_OPERATIONS.readReplacementPlaces.requestSchema, source: { kind: "suggestion", tool_call_id: toolCallId } } }) }));
  useEffect(() => () => { cards.close(); }, [cards]);
  const known = useRef(saved);
  useEffect(() => {
    if (known.current !== saved) cards.saved();
    known.current = saved;
  }, [cards, saved]);
  useSyncExternalStore(cards.subscribe, cards.version);
  const readOnly = useReadOnlyTab();
  const [open, setOpen] = useState<string>();
  /** The place that the author opened last from the list of each card. */
  const [at, setAt] = useState<ReadonlyMap<string, string>>(() => new Map());
  const list = useRef<HTMLDivElement>(null);
  const closes = useCallback((toolCallId?: string) => { setOpen((now) => toolCallId === undefined || now === toolCallId ? undefined : now); }, []);

  const shown = open === undefined ? undefined : cards.of(open);
  const places = shown?.places;
  const drawn = places === undefined ? undefined : open;
  const before = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (drawn !== undefined) list.current?.focus({ preventScroll: true });
    else if (before.current !== undefined && focusIsFree()) {
      document.querySelector<HTMLElement>(`[data-replacement-card="${before.current}"] [data-replacement-each]`)?.focus();
    }
    before.current = drawn;
  }, [drawn]);

  const replace = (toolCallId: string) => {
    const now = cards.of(toolCallId).places;
    if (now === undefined) return;
    closes();
    cards.replace(toolCallId, (began) => { press.replace(toolCallId, now, began); });
  };
  const host: ReplacementHost = { cards, acts, waits, open, closes, replace, undo: press.undo,
    each: (toolCallId) => {
      onOpen();
      cards.comes(toolCallId);
      setOpen(toolCallId);
    },
    refuse: (toolCallId) => {
      closes();
      cards.refuse(toolCallId, (began) => { press.refuse(toolCallId, began); });
    } };
  if (open === undefined || shown === undefined || places === undefined) return { host, drawer: null };
  const counts = replacementCounts(places);
  const stays = counts.keep + counts.unsure;
  const off = shown.waits || waits;
  return { host, drawer: <ManuscriptDrawer key={open} from="assistant" title="逐处查看" onClose={() => { closes(); }} onPointerEnter={() => { cards.comes(open); }}
    foot={<><span>要换 {counts.change} 处{stays === 0 ? "" : `，${stays} 处不动`}</span>{readOnly ? null
      : <button type="button" className="undo-button" data-replacement-press="" disabled={off || counts.change === counts.held}
        onClick={() => { replace(open); }}>{replaceLabel(places.state, counts.change)}</button>}</>}>
    <ReplacementList places={places} titles={chapterTitles} currentChapterId={currentChapterId} at={at.get(open)} focus={list}
      waits={off} onChoose={readOnly ? undefined : (row, change) => { cards.choose(open, row, change, (ended) => { press.choose(open, row, change, ended); }); }}
      onOpen={(row) => {
        // The place gets the focus, unless the author moves it before the Chapter opens.
        flushSync(() => {
          setAt((now) => new Map(now).set(open, placeKey(row)));
          closes();
        });
        onShowPlace({ chapterId: row.chapterId, blockId: row.block.manuscript_block_id, start: row.place.start, end: row.place.end,
          text: places.pairs[row.place.pair]!.text });
      }} />
  </ManuscriptDrawer> };
}
