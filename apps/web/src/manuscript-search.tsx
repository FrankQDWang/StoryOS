import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";

import {
  readReplacementPlaces,
  RELEASE_1_OPERATIONS,
  searchManuscript,
  StoryOSProtocolError,
  type SearchManuscriptResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

import type { PageTimers, TimerHandle } from "./page-timers.ts";
import type { ManuscriptPlace } from "./manuscript-editor.tsx";
import { composing } from "./composing.ts";
import { ManuscriptDrawer } from "./manuscript-drawer.tsx";
import { type ReplaceAll, useReplaceAll } from "./replace-all.tsx";
import { ReplacementList } from "./replacement-list.tsx";
import { placeChoices, type PlaceRow } from "./replacement-view.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { focusIsFree } from "./tree-change.ts";
import { FoldSymbol, RemoveSymbol, SearchSymbol } from "./ui-symbols.tsx";
import { modalOpen } from "./workspace-card.tsx";
import type { WorkspaceColumns } from "./workspace-columns.ts";


/** The place of a search match in the manuscript. */
export interface SearchPlace extends ManuscriptPlace {
  chapterId: string;
}

/** The search starts after this typing pause. */
export const SEARCH_PAUSE_MS = 200;
const MATCHES_ID = "manuscript-search-matches";
const matchId = (index: number) => `${MATCHES_ID}-${index}`;

type SearchOutcome =
  /** `again`: a later read of the same text, so the list keeps its scroll place and its highlighted match. */
  | { kind: "ready"; query: string; page: SearchManuscriptResponse; again?: true }
  | { kind: "projection_not_ready" | "unavailable"; query: string };

type Match = SearchManuscriptResponse["items"][number];
const NO_MATCHES: readonly Match[] = [];
const NOT_DELETED = () => false;

function problemCode(error: unknown): string | undefined {
  if (!(error instanceof StoryOSProtocolError)) return undefined;
  try {
    const code = Reflect.get(JSON.parse(error.responseBody ?? ""), "code");
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/** The fields of the tree and the title above the text, where ⌘⇧F does nothing, so that their blur does not save a part of a title. */
const TREE_FIELDS = "form[data-rename], form[data-rename-chapter], form[data-rename-volume], form[data-create-chapter], "
  + "form[data-create-volume], form[data-rename-heading]";

/**
 * ⌘⇧F (Ctrl+Shift+F) opens the search, but not while a modal card is open, and not when the focus is in a field of the
 * tree. A press on the text of a card can put the focus on the page, so the card is a check of the page. An IME
 * composition keeps the keys.
 */
function opensSearch(event: KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== "f" || !event.shiftKey || !(event.metaKey || event.ctrlKey) || event.altKey
    || event.isComposing) return false;
  if (modalOpen()) return false;
  const target = event.target instanceof Element ? event.target : null;
  return target?.closest(TREE_FIELDS) == null;
}

/** The identity of a match: its Chapter, its Block, and its range. */
const matchKey = (match: Match) => `${match.chapter_id}:${match.manuscript_block_id}:${match.start}:${match.end}`;

/** The match of `items` at `key`, or else the nearest one in the same Block: a save can move the range of a match. */
function keptMatch(items: readonly Match[], key: string | undefined): string | undefined {
  if (key === undefined || items.some((item) => matchKey(item) === key)) return key;
  const [chapterId, blockId, start] = key.split(":");
  const distance = (item: Match) => Math.abs(Number(item.start) - Number(start));
  const near = items.filter((item) => item.chapter_id === chapterId && item.manuscript_block_id === blockId)
    .reduce<Match | undefined>((best, item) => best === undefined || distance(item) < distance(best) ? item : best, undefined);
  return near && matchKey(near);
}

export interface ManuscriptSearch {
  /** The box of the search is in the place of the top row of the tree. */
  open: boolean;
  /** Opens the search, or selects the text of the open field. */
  start: () => void;
  /** The search symbol of the top row. The focus goes back to it when the search closes. */
  toggle: RefObject<HTMLButtonElement | null>;
  /** The box: the search field, the field 替换为, the line of the count, and each sentence of the search. */
  box: ReactNode;
  /** 逐处查看: each match, in a drawer over the manuscript. */
  drawer: ReactNode;
  /** Another act of the author shows a place of the manuscript. */
  closeDrawer: () => void;
}

/**
 * The search of the manuscript tree (docs/design/ui-standards.md, "Manuscript tree"). The search is always in the whole
 * manuscript. It starts after a typing pause of `SEARCH_PAUSE_MS` and not during an IME composition, and the answer
 * of an older text never replaces the matches of a newer text. The box has their count, and 逐处查看 or Enter in the field
 * shows them in a drawer, the group of `currentChapterId` first. Up and Down move the highlighted match there. Enter or a
 * click closes the drawer and opens a match, and the open gives the focus to the manuscript. Esc closes the drawer, and
 * then the search. When the author comes back to the matches (the focus in the field, the pointer over the box or the
 * drawer, or the open of the drawer) after a save, the search reads them again one time.
 */
export function useManuscriptSearch({ projectId, baseUrl, fetchImpl, chapterTitles, isDeleted = NOT_DELETED, currentChapterId, saved, onSelectMatch, onChapterPointer,
  replace, onDrawer, timers, columns }: {
  projectId: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  chapterTitles: ReadonlyMap<string, string>;
  /** The author deleted the Chapter, so its matches leave the list before the next read. */
  isDeleted?: (chapterId: string) => boolean;
  currentChapterId: string | undefined;
  /** The Server revision of each part of the manuscript that the page knows now, by its name. A new one is a save. */
  saved: Readonly<Record<string, string | undefined>>;
  onSelectMatch?: (place: SearchPlace) => void;
  /** The pointer came onto (`inside`) or left a match of the Chapter. */
  onChapterPointer?: (chapterId: string, inside: boolean) => void;
  /** Absent in a tab that does not edit. */
  replace?: ReplaceAll | undefined;
  /** The drawer opens. */
  onDrawer?: () => void;
  timers?: PageTimers | undefined;
  columns: WorkspaceColumns;
}): ManuscriptSearch {
  const later = timers?.setTimeoutImpl ?? ((callback: () => void, timeout: number) => setTimeout(callback, timeout));
  const stop = (handle: TimerHandle | undefined) => {
    if (handle !== undefined) (timers?.clearTimeoutImpl ?? clearTimeout)(handle as never);
  };
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [outcome, setOutcome] = useState<SearchOutcome>();
  // The highlighted match by its identity, so that it stays when the groups change their order.
  const [active, setActive] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const boxElement = useRef<HTMLDivElement>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  // The Chapters that the author folded in the drawer.
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set());
  const list = useRef<HTMLDivElement>(null);
  const latest = useRef(0);
  const timer = useRef<TimerHandle>(undefined);
  const backToToggle = useRef(false);

  // True when something was saved since the start of the last read.
  const stale = useRef(false);
  const revisions = useRef(new Map<string, string>());
  useEffect(() => {
    let actEnded = false;
    for (const [part, revision] of Object.entries(saved)) {
      if (revision === undefined) continue;
      const earlier = revisions.current.get(part);
      if (earlier !== undefined && earlier !== revision) {
        stale.current = true;
        actEnded ||= part === "acts";
      }
      revisions.current.set(part, revision);
    }
    // 全部替换 can wait for the decision, so the matches come with no move of the author.
    if (actEnded && !replacing.reads) comesBack();
  });

  const read = (query: string) => {
    stale.current = false;
    return searchManuscript({ baseUrl, projectId, fetchImpl, request: {
      schema_id: RELEASE_1_OPERATIONS.searchManuscript.requestSchema, selection: "manuscript", query_text: query,
      required_watermark: null } });
  };
  const run = (query: string) => {
    const mine = ++latest.current;
    void read(query).then((page) => {
      if (mine !== latest.current) return;
      setOutcome({ kind: "ready", query, page });
      setActive(undefined);
      setFolded(new Set());
    }, (error: unknown) => {
      if (mine !== latest.current) return;
      setOutcome({ kind: problemCode(error) === "projection_not_ready" ? "projection_not_ready" : "unavailable", query });
      setActive(undefined);
    });
  };
  const stopPause = () => {
    stop(timer.current);
    timer.current = undefined;
  };
  const schedule = (value: string) => {
    stopPause();
    if (!value.trim()) {
      // A field with no letter gives the tree back, and an answer that comes later shows nothing.
      latest.current += 1;
      setOutcome(undefined);
      setActive(undefined);
      return;
    }
    timer.current = later(() => { timer.current = undefined; run(value.trim()); }, SEARCH_PAUSE_MS);
  };
  const close = () => {
    stopPause();
    latest.current += 1;
    backToToggle.current = true;
    setOpen(false); setText(""); setOutcome(undefined); setActive(undefined);
    replacing.closes();
    columns.searchCloses();
  };
  const start = () => {
    // The box is in the tree, which opens before the field takes the focus.
    flushSync(() => {
      columns.show("tree");
      setOpen(true);
    });
    if (!open) return;
    input.current?.focus();
    input.current?.select();
  };
  const startRef = useRef(start);
  startRef.current = start;

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!opensSearch(event)) return;
      event.preventDefault();
      startRef.current();
    };
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      stop(timer.current);
    };
  }, []);
  useLayoutEffect(() => {
    if (open) input.current?.focus();
    else if (backToToggle.current) {
      toggle.current?.focus();
      // In the focus mode, the tree went away with its search.
      if (document.activeElement !== toggle.current) document.querySelector<HTMLElement>("[data-focus-mode-toggle]")?.focus();
    }
    backToToggle.current = false;
  }, [open]);

  /** Reads the matches again, with the same highlight and the same scroll place. After a failed read the earlier list stays. */
  const readAgain = () => {
    if (outcome?.kind !== "ready") return;
    const mine = ++latest.current;
    const { query } = outcome;
    void read(query).then((page) => {
      if (mine !== latest.current) return;
      replacing.wasRead();
      setOutcome({ kind: "ready", query, page, again: true });
      setActive((key) => keptMatch(page.items, key));
    }, () => { if (mine === latest.current) stale.current = true; });
  };
  const answered = open && outcome?.kind === "ready" ? outcome : undefined;
  const replacing = useReplaceAll({ replace, answer: answered, isDeleted, placesFailed: () => { stale.current = true; },
    readPlaces: (query, choices) => readReplacementPlaces({ baseUrl, projectId, fetchImpl, request: { schema_id: RELEASE_1_OPERATIONS.readReplacementPlaces.requestSchema,
      source: { kind: "search", text: query, replacement: "", choices: placeChoices(choices) } } }),
    items: answered?.page.items.filter((item) => !isDeleted(item.chapter_id)) ?? NO_MATCHES, complete: answered?.page.completeness !== "truncated",
    query: answered?.query, current: answered !== undefined && answered.query === text.trim(), readAgain, searchField: input,
    onPress: () => { setDrawerOpen(false); } });
  // The matches in the order of the list: the group of the open Chapter first, then the order of the answer.
  const items = replacing.shown;
  const order = [...new Set(items.map((item) => item.chapter_id))]
    .sort((left, right) => Number(right === currentChapterId) - Number(left === currentChapterId));
  const groups = order.map((chapterId) => ({ chapterId, matches: items.filter((item) => item.chapter_id === chapterId) }));
  // The keys go through the matches that show.
  const rows = groups.flatMap((group) => folded.has(group.chapterId) ? [] : group.matches);
  const showsMatches = open && text.trim() !== "" && outcome !== undefined;
  // The keys act on the matches only when they are the answer to the text in the field.
  const current = showsMatches && outcome.kind === "ready" && outcome.query === text.trim() && items.length > 0;
  const activeIndex = rows.findIndex((match) => matchKey(match) === active);

  /** The author comes back to the matches. A search of the field wins, and after a failed read the earlier list stays. */
  const comesBack = () => {
    if (!stale.current || !showsMatches || outcome.kind !== "ready" || outcome.query !== text.trim()
      || timer.current !== undefined) return;
    readAgain();
  };
  // A click and a key open a match only when the matches are the answer to the text in the field.
  const choose = (match: Match | undefined) => {
    if (match === undefined || !current) return;
    // The place gets the focus, unless the author moves it before the Chapter opens.
    flushSync(() => {
      setActive(matchKey(match));
      setDrawerOpen(false);
    });
    onSelectMatch?.({ chapterId: match.chapter_id, blockId: match.manuscript_block_id, start: Number(match.start),
      end: Number(match.end), text: outcome.query });
  };
  const choosePlace = (row: PlaceRow) => {
    if (!current) return;
    flushSync(() => {
      replacing.opens(row);
      setDrawerOpen(false);
    });
    onSelectMatch?.({ chapterId: row.chapterId, blockId: row.block.manuscript_block_id, start: row.place.start, end: row.place.end, text: outcome.query });
  };
  // A new answer starts at the top of the list, and a later read of the same text moves nothing.
  const isAgain = outcome?.kind === "ready" && outcome.again === true;
  useLayoutEffect(() => {
    if (list.current !== null && !isAgain) list.current.scrollTop = 0;
  }, [outcome]);
  const placed = useRef(outcome);
  useLayoutEffect(() => {
    const moved = isAgain && placed.current !== outcome;
    placed.current = outcome;
    if (activeIndex >= 0 && !moved) {
      list.current?.querySelector(`#${matchId(activeIndex)}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, outcome, drawerOpen]);
  // The drawer has at least one match, and it comes out of the open tree.
  if (drawerOpen && !(columns.open.tree && showsMatches && items.length > 0)) setDrawerOpen(false);
  const wasOpen = useRef(false);
  useLayoutEffect(() => {
    // The list of the places can take the place of the list of the matches, which had the focus.
    if (drawerOpen) { if (!wasOpen.current || focusIsFree()) list.current?.focus({ preventScroll: true }); }
    else if (wasOpen.current && focusIsFree()) boxElement.current?.querySelector<HTMLElement>("[data-search-each]")?.focus();
    wasOpen.current = drawerOpen;
  }, [drawerOpen, replacing.places === undefined]);
  const openDrawer = () => {
    if (drawerOpen) list.current?.focus({ preventScroll: true });
    onDrawer?.();
    setDrawerOpen(true);
    comesBack();
  };

  const truncated = outcome?.kind === "ready" && outcome.page.completeness === "truncated";
  const count = !showsMatches ? ""
    : outcome.kind === "projection_not_ready" ? "检索投影尚未就绪。"
    : outcome.kind === "unavailable" ? "无法搜索稿件。"
    : items.length === 0 ? `没有找到“${outcome.query}”`
    // A bounded answer has a part of the matches, so its count is a lower limit, and it counts no Chapters.
    : truncated ? `至少 ${items.length} 处`
    : `${groups.length} 章，${items.length} 处`;
  const each = <button type="button" className="tree-search-button" data-search-each="" aria-haspopup="dialog" aria-expanded={drawerOpen}
    onClick={openDrawer}>逐处查看</button>;
  const box = open ? <div ref={boxElement} className="tree-search-box" onPointerEnter={comesBack}
    onKeyDownCapture={(event) => {
      // Esc closes the drawer before the field and the search.
      if (!drawerOpen || event.key !== "Escape" || composing(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setDrawerOpen(false);
    }}><div className="tree-search-row">
    <span className="tree-search-symbol"><SearchSymbol /></span>
    <input ref={input} name="manuscript-search-query" aria-label="搜索稿件" placeholder="搜索全书" maxLength={1024}
      value={text} onFocus={comesBack}
      onChange={(event) => {
        setText(event.currentTarget.value);
        replacing.ends();
        if (!(event.nativeEvent as InputEvent).isComposing) schedule(event.currentTarget.value);
      }}
      // A composition stops the pause, and its end starts it again.
      onCompositionStart={stopPause}
      onCompositionEnd={(event) => schedule(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (composing(event)) return;
        const query = text.trim();
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        } else if (event.key === "Enter") {
          event.preventDefault();
          // Enter in the pause, or after a failed search of the same text, searches at once. Else it shows the matches.
          // While the answer to the text waits, it shows nothing.
          if (query !== "" && (timer.current !== undefined
            || (outcome !== undefined && outcome.kind !== "ready" && outcome.query === query))) {
            stopPause();
            run(query);
          // The Enter of a press of 撤销 can still be down.
          } else if (current && !event.repeat) openDrawer();
        }
      }} />
    <SymbolButton name="关闭搜索" data-search-close="" onClick={close}><RemoveSymbol /></SymbolButton>
  </div>
    {text.trim() === "" ? null : replacing.row}
    {/* The live region is in the box also before the first answer. */}
    <div className="tree-search-count" {...(!showsMatches ? {} : { "data-search-outcome": outcome.kind, "data-search-query": outcome.query })}
      {...(showsMatches && outcome.kind === "ready" ? {
        "data-search-completeness": outcome.page.completeness, "data-search-lag": outcome.page.lag,
        "data-search-watermark": outcome.page.projection_watermark,
        "data-search-snapshot-id": outcome.page.source_snapshot.snapshot_id, "data-search-count": String(items.length),
      } : {})}>
      <p role="status" data-search-status="">{showsMatches ? replacing.done ?? count : ""}</p>
      {showsMatches ? replacing.buttons(each) : null}</div>
    {showsMatches ? replacing.kept(each) : null}
  </div> : null;

  const drawer = !drawerOpen || outcome === undefined ? null : <ManuscriptDrawer from="tree" title={`${outcome.query}${replacing.title}`}
    onClose={() => { setDrawerOpen(false); }} onPointerEnter={comesBack}
    foot={replacing.foot && <><span>{replacing.counts ?? count}</span>{replacing.foot}</>}>
    {replacing.places !== undefined ? <ReplacementList key={outcome.query} places={replacing.places} titles={chapterTitles} currentChapterId={currentChapterId}
      at={replacing.at} ofSearch focus={list} waits={false} onChoose={replacing.chooses} onOpen={choosePlace}
      onPointer={(chapterId, inside) => { onChapterPointer?.(chapterId, inside); }} /> :
    <div ref={list} id={MATCHES_ID} className="search-matches soft-edge" role="listbox" aria-label="搜索结果" tabIndex={0}
      aria-activedescendant={activeIndex >= 0 ? matchId(activeIndex) : undefined}
      onKeyDown={(event) => {
        if (composing(event)) return;
        if ((event.key === "ArrowDown" || event.key === "ArrowUp") && rows.length > 0) {
          event.preventDefault();
          event.currentTarget.focus({ preventScroll: true });
          const down = event.key === "ArrowDown";
          const next = activeIndex < 0 ? (down ? 0 : rows.length - 1)
            : (activeIndex + (down ? 1 : rows.length - 1)) % rows.length;
          setActive(matchKey(rows[next]!));
        } else if (event.key === "Enter" && event.target === event.currentTarget) {
          event.preventDefault();
          // The Enter of the search field can still be down.
          if (!event.repeat) choose(rows[activeIndex < 0 ? 0 : activeIndex]);
        }
      }}>
      {groups.map(({ chapterId, matches }) => <div key={chapterId} role="group"
        aria-labelledby={`${MATCHES_ID}-${chapterId}`} data-search-group={chapterId}>
        <button type="button" id={`${MATCHES_ID}-${chapterId}`} data-search-heading="" aria-expanded={!folded.has(chapterId)}
          onClick={() => { setFolded((now) => now.has(chapterId) ? new Set([...now].filter((id) => id !== chapterId)) : new Set([...now, chapterId])); }}>
          <FoldSymbol />
          <span data-search-chapter="" title={chapterTitles.get(chapterId)}>{chapterTitles.get(chapterId) ?? "章节暂不可读"}</span>
          {/* The last Chapter of a bounded answer can have more matches. */}
          <small>{truncated && chapterId === items.at(-1)?.chapter_id ? "至少 " : ""}{matches.length} 处</small>
        </button>
        {folded.has(chapterId) ? null : matches.map((match) => {
          const index = rows.indexOf(match);
          return <MatchRow key={matchKey(match)} match={match} query={outcome.query} replacement={replacing.replacement(match)} index={index}
            active={index === activeIndex} onChoose={() => choose(match)}
            onPointer={(inside) => { onChapterPointer?.(match.chapter_id, inside); }} />;
        })}
      </div>)}
    </div>}
  </ManuscriptDrawer>;

  return { open, start, toggle, box, drawer, closeDrawer: () => { setDrawerOpen(false); } };
}

function MatchRow({ match, query, replacement, index, active, onChoose, onPointer }: {
  match: Match; query: string; replacement: string | undefined; index: number; active: boolean; onChoose: () => void; onPointer: (inside: boolean) => void;
}) {
  // An option, not a button: a press keeps the focus where it is.
  return <div role="option" id={matchId(index)} aria-selected={active}
    data-search-match="" data-chapter-id={match.chapter_id} data-block-id={match.manuscript_block_id}
    data-range-start={match.start} data-range-end={match.end}
    onPointerEnter={() => onPointer(true)} onPointerLeave={() => onPointer(false)}
    onMouseDown={(event) => event.preventDefault()} onClick={onChoose}>
    <span data-search-text="">
      {match.before_truncated ? "…" : ""}{match.before_text}{replacement === undefined ? <mark>{query}</mark>
        : <><del>{query}</del>{replacement === "" ? null : <mark>{replacement}</mark>}</>}{match.after_text}
      {match.after_truncated ? "…" : ""}
    </span>
  </div>;
}
