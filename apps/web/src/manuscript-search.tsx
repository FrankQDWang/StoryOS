import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import {
  RELEASE_1_OPERATIONS,
  searchManuscript,
  StoryOSProtocolError,
  type SearchManuscriptResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

import type { PageTimers, TimerHandle } from "./page-timers.ts";
import type { ManuscriptPlace } from "./manuscript-editor.tsx";
import { composing } from "./composing.ts";
import { type ReplaceAll, useReplaceAll } from "./replace-all.tsx";
import { SymbolButton } from "./symbol-button.tsx";
import { RemoveSymbol, SearchSymbol } from "./ui-symbols.tsx";
import { modalOpen } from "./workspace-card.tsx";

export type { ReplaceAll };

/** The place of a search match in the manuscript. */
export interface SearchPlace extends ManuscriptPlace {
  chapterId: string;
}

/** The search starts after this typing pause. */
export const SEARCH_PAUSE_MS = 200;
const MATCHES_ID = "manuscript-search-matches";
const matchId = (index: number) => `${MATCHES_ID}-${index}`;
/** A match row shows at most this number of characters before the match, so that the match is in its first lines. */
const BEFORE_SHOWN = 10;

type SearchOutcome =
  /** `again`: a later read of the same text, so the list keeps its scroll place and its highlighted match. */
  | { kind: "ready"; query: string; page: SearchManuscriptResponse; again?: true }
  | { kind: "projection_not_ready" | "unavailable"; query: string };

type Match = SearchManuscriptResponse["items"][number];
const NO_MATCHES: readonly Match[] = [];

function problemCode(error: unknown): string | undefined {
  if (!(error instanceof StoryOSProtocolError)) return undefined;
  try {
    const code = Reflect.get(JSON.parse(error.responseBody ?? ""), "code");
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/** The fields of the tree, where ⌘⇧F does nothing, so that their blur does not save a part of a title. */
const TREE_FIELDS = "form[data-rename], form[data-rename-chapter], form[data-rename-volume], form[data-create-chapter], "
  + "form[data-create-volume]";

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
  /** The matches are in the place of the tree. */
  showsMatches: boolean;
  /** Opens the search, or selects the text of the open field. */
  start: () => void;
  /** The search symbol of the top row. The focus goes back to it when the search closes. */
  toggle: RefObject<HTMLButtonElement | null>;
  /** The box: the search field, the field 替换为, the line of the count, and each sentence of the search. */
  box: ReactNode;
  matches: ReactNode;
}

/**
 * The search of the manuscript tree (docs/design/ui-standards.md, "Manuscript tree"). The search is always in the whole
 * manuscript. It starts after a typing pause of `SEARCH_PAUSE_MS` and not during an IME composition, and the answer
 * of an older text never replaces the matches of a newer text. The group of `currentChapterId` is first. Up and Down
 * move the highlighted match and keep the focus in the field. Enter or a click opens a match, and the open gives the
 * focus to the manuscript. Esc and the cross close the search. When the author comes back to the matches (the focus in
 * the field, or the pointer over the list) after a save, the search reads them again one time.
 */
export function useManuscriptSearch({ projectId, baseUrl, fetchImpl, chapterTitles, currentChapterId, saved, onSelectMatch, onChapterPointer,
  replace, timers }: {
  projectId: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  chapterTitles: ReadonlyMap<string, string>;
  currentChapterId: string | undefined;
  /** The Server revision of each part of the manuscript that the page knows now, by its name. A new one is a save. */
  saved: Readonly<Record<string, string | undefined>>;
  onSelectMatch?: (place: SearchPlace) => void;
  /** The pointer came onto (`inside`) or left a match of the Chapter. */
  onChapterPointer?: (chapterId: string, inside: boolean) => void;
  /** Absent in a tab that does not edit. */
  replace?: ReplaceAll | undefined;
  timers?: PageTimers | undefined;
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
  const scroller = useRef<HTMLElement>(null);
  const latest = useRef(0);
  const timer = useRef<TimerHandle>(undefined);
  const backToToggle = useRef(false);

  // True when something was saved since the start of the last read.
  const stale = useRef(false);
  const revisions = useRef(new Map<string, string>());
  useEffect(() => {
    for (const [part, revision] of Object.entries(saved)) {
      if (revision === undefined) continue;
      const earlier = revisions.current.get(part);
      if (earlier !== undefined && earlier !== revision) stale.current = true;
      revisions.current.set(part, revision);
    }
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
  };
  const start = () => {
    if (open) {
      input.current?.focus();
      input.current?.select();
    } else setOpen(true);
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
    else if (backToToggle.current) toggle.current?.focus();
    backToToggle.current = false;
  }, [open]);

  /** Reads the matches again, with the same highlight and the same scroll place. After a failed read the earlier list stays. */
  const readAgain = (): Promise<void> => {
    if (outcome?.kind !== "ready") return Promise.resolve();
    const mine = ++latest.current;
    const { query } = outcome;
    return read(query).then((page) => {
      if (mine !== latest.current) return;
      setOutcome({ kind: "ready", query, page, again: true });
      setActive((key) => keptMatch(page.items, key));
    }, () => { if (mine === latest.current) stale.current = true; });
  };
  const answered = open && outcome?.kind === "ready" ? outcome : undefined;
  const replacing = useReplaceAll({ replace, items: answered?.page.items ?? NO_MATCHES, complete: answered?.page.completeness !== "truncated",
    query: answered?.query, current: answered !== undefined && answered.query === text.trim(), readAgain, searchField: input });
  // The matches in the order of the list: the group of the open Chapter first, then the order of the answer.
  const items = replacing.shown;
  const order = [...new Set(items.map((item) => item.chapter_id))]
    .sort((left, right) => Number(right === currentChapterId) - Number(left === currentChapterId));
  const groups = order.map((chapterId) => ({ chapterId, matches: items.filter((item) => item.chapter_id === chapterId) }));
  const rows = groups.flatMap((group) => group.matches);
  const showsMatches = open && text.trim() !== "" && outcome !== undefined;
  // The keys act on the matches only when they are the answer to the text in the field.
  const current = showsMatches && outcome.kind === "ready" && outcome.query === text.trim() && rows.length > 0;
  const activeIndex = rows.findIndex((match) => matchKey(match) === active);

  /** The author comes back to the matches. A search of the field wins, and after a failed read the earlier list stays. */
  const comesBack = () => {
    if (!stale.current || !showsMatches || outcome.kind !== "ready" || outcome.query !== text.trim()
      || timer.current !== undefined) return;
    void readAgain();
  };
  // A click and a key open a match only when the matches are the answer to the text in the field.
  const choose = (match: Match | undefined) => {
    if (match === undefined || !current) return;
    setActive(matchKey(match));
    onSelectMatch?.({ chapterId: match.chapter_id, blockId: match.manuscript_block_id, start: Number(match.start),
      end: Number(match.end), text: outcome.query });
  };
  // A new answer starts at the top of the list, and a later read of the same text moves nothing.
  const isAgain = outcome?.kind === "ready" && outcome.again === true;
  useLayoutEffect(() => {
    if (scroller.current !== null && !isAgain) scroller.current.scrollTop = 0;
  }, [outcome]);
  const placed = useRef(outcome);
  useLayoutEffect(() => {
    const moved = isAgain && placed.current !== outcome;
    placed.current = outcome;
    if (activeIndex >= 0 && !moved) {
      scroller.current?.querySelector(`#${matchId(activeIndex)}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex, outcome]);

  const sentence = !showsMatches ? ""
    : outcome.kind === "projection_not_ready" ? "检索投影尚未就绪。"
    : outcome.kind === "unavailable" ? "无法搜索稿件。"
    : items.length === 0 ? `没有找到“${outcome.query}”`
    // A bounded answer has a part of the matches, so its count is a lower limit, and it counts no Chapters.
    : outcome.kind === "ready" && outcome.page.completeness === "truncated" ? `至少 ${items.length} 处`
    : `${groups.length} 章，${items.length} 处`;
  const box = open ? <div className="tree-search-box"><div className="tree-search-row">
    <span className="tree-search-symbol"><SearchSymbol /></span>
    <input ref={input} name="manuscript-search-query" aria-label="搜索稿件" placeholder="搜索全书" maxLength={1024}
      role="combobox" aria-autocomplete="list" aria-expanded={current}
      aria-controls={current ? MATCHES_ID : undefined}
      aria-activedescendant={current && activeIndex >= 0 ? matchId(activeIndex) : undefined}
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
        } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && current) {
          event.preventDefault();
          const down = event.key === "ArrowDown";
          const next = activeIndex < 0 ? (down ? 0 : rows.length - 1)
            : (activeIndex + (down ? 1 : rows.length - 1)) % rows.length;
          setActive(matchKey(rows[next]!));
        } else if (event.key === "Enter") {
          event.preventDefault();
          // Enter in the pause, or after a failed search of the same text, searches at once. Else it opens the
          // highlighted match, or the first one. While the answer to the text waits, it opens nothing.
          if (query !== "" && (timer.current !== undefined
            || (outcome !== undefined && outcome.kind !== "ready" && outcome.query === query))) {
            stopPause();
            run(query);
          } else if (current) choose(rows[activeIndex < 0 ? 0 : activeIndex]);
        }
      }} />
    <SymbolButton name="关闭搜索" data-search-close="" onClick={close}><RemoveSymbol /></SymbolButton>
  </div>
    {text.trim() === "" ? null : replacing.row}
    {/* The live region is in the box also before the first answer. */}
    <div className="tree-search-count"><p role="status" data-search-status="">{sentence}</p>{showsMatches ? replacing.control : null}</div>
    {showsMatches ? replacing.note : null}
  </div> : null;

  const matches = !showsMatches ? null : <div className="tree-search-place" onPointerEnter={comesBack}>
    <section ref={scroller} className="tree-search-matches soft-edge"
      data-search-outcome={outcome.kind} data-search-query={outcome.query}
      {...(outcome.kind === "ready" ? {
        "data-search-completeness": outcome.page.completeness, "data-search-lag": outcome.page.lag,
        "data-search-watermark": outcome.page.projection_watermark,
        "data-search-snapshot-id": outcome.page.source_snapshot.snapshot_id, "data-search-count": String(items.length),
      } : {})}>
      {rows.length === 0 ? null : <div id={MATCHES_ID} role="listbox" aria-label="搜索结果">
        {groups.map((group) => <div key={group.chapterId} role="group"
          aria-labelledby={`${MATCHES_ID}-${group.chapterId}`} data-search-group={group.chapterId}>
          <div role="presentation" id={`${MATCHES_ID}-${group.chapterId}`} data-search-heading="">
            <span data-search-chapter="" title={chapterTitles.get(group.chapterId)}>
              {chapterTitles.get(group.chapterId) ?? "章节暂不可读"}</span>
            {group.chapterId === currentChapterId ? <small>本章</small> : null}
          </div>
          {group.matches.map((match) => {
            const index = rows.indexOf(match);
            return <MatchRow key={matchKey(match)} match={match} query={outcome.query} replacement={replacing.replacement(match)} index={index}
              active={index === activeIndex} onChoose={() => choose(match)}
              onPointer={(inside) => { onChapterPointer?.(match.chapter_id, inside); }} />;
          })}
        </div>)}
      </div>}
    </section>
    {replacing.foot}
  </div>;

  return { open, showsMatches, start, toggle, box, matches };
}

function MatchRow({ match, query, replacement, index, active, onChoose, onPointer }: {
  match: Match; query: string; replacement: string | undefined; index: number; active: boolean; onChoose: () => void; onPointer: (inside: boolean) => void;
}) {
  const letters = [...match.before_text];
  const before = { text: letters.slice(-BEFORE_SHOWN).join(""),
    cut: match.before_truncated || letters.length > BEFORE_SHOWN };
  // An option, not a button: a press keeps the focus in the field.
  return <div role="option" id={matchId(index)} aria-selected={active}
    data-search-match="" data-chapter-id={match.chapter_id} data-block-id={match.manuscript_block_id}
    data-range-start={match.start} data-range-end={match.end}
    onPointerEnter={() => onPointer(true)} onPointerLeave={() => onPointer(false)}
    onMouseDown={(event) => event.preventDefault()} onClick={onChoose}>
    <span data-search-text="">
      {before.cut ? "…" : ""}{before.text}{replacement === undefined ? <mark>{query}</mark>
        : <><del>{query}</del>{replacement === "" ? null : <mark>{replacement}</mark>}</>}{match.after_text}
      {match.after_truncated ? "…" : ""}
    </span>
  </div>;
}
