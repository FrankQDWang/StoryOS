import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import {
  RELEASE_1_OPERATIONS,
  searchManuscript,
  StoryOSProtocolError,
  type SearchManuscriptResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

import type { ChallengeAdmissionTimers, TimerHandle } from "./challenge-admission-wait.ts";
import type { ManuscriptPlace } from "./manuscript-editor.tsx";
import { composing } from "./composing.ts";
import { SymbolButton } from "./symbol-button.tsx";
import { RemoveSymbol, SearchSymbol } from "./ui-symbols.tsx";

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
  | { kind: "ready"; query: string; page: SearchManuscriptResponse }
  | { kind: "projection_not_ready" | "unavailable"; query: string };

type Match = SearchManuscriptResponse["items"][number];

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
  if (document.querySelector("dialog:modal, [aria-modal='true']") !== null) return false;
  const target = event.target instanceof Element ? event.target : null;
  return target?.closest(TREE_FIELDS) == null;
}

/** The identity of a match: its Chapter, its Block, and its range. */
const matchKey = (match: Match) => `${match.chapter_id}:${match.manuscript_block_id}:${match.start}:${match.end}`;

export interface ManuscriptSearch {
  /** The search field is in the top row of the tree. */
  open: boolean;
  /** The matches are in the place of the tree. */
  showsMatches: boolean;
  /** Opens the search, or selects the text of the open field. */
  start: () => void;
  /** The search symbol of the top row. The focus goes back to it when the search closes. */
  toggle: RefObject<HTMLButtonElement | null>;
  field: ReactNode;
  matches: ReactNode;
}

/**
 * The search of the manuscript tree (docs/design/ui-standards.md, "Manuscript tree"). The search is always in the whole
 * manuscript. It starts after a typing pause of `SEARCH_PAUSE_MS` and not during an IME composition, and the answer
 * of an older text never replaces the matches of a newer text. The group of `currentChapterId` is first. Up and Down
 * move the highlighted match and keep the focus in the field. Enter or a click opens a match, and the open gives the
 * focus to the manuscript. Esc and the cross close the search.
 */
export function useManuscriptSearch({ projectId, baseUrl, fetchImpl, chapterTitles, currentChapterId, onSelectMatch,
  timers }: {
  projectId: string;
  baseUrl: string;
  fetchImpl: typeof fetch;
  chapterTitles: ReadonlyMap<string, string>;
  currentChapterId: string | undefined;
  onSelectMatch?: (place: SearchPlace) => void;
  timers?: ChallengeAdmissionTimers | undefined;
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
  // True while more matches follow below the view: the list then has the soft edge.
  const [more, setMore] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const scroller = useRef<HTMLElement>(null);
  const latest = useRef(0);
  const timer = useRef<TimerHandle>(undefined);
  const backToToggle = useRef(false);

  const run = (query: string) => {
    const mine = ++latest.current;
    void searchManuscript({ baseUrl, projectId, fetchImpl, request: {
      schema_id: RELEASE_1_OPERATIONS.searchManuscript.requestSchema, selection: "manuscript", query_text: query,
      required_watermark: null } }).then((page) => {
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

  // The matches in the order of the list: the group of the open Chapter first, then the order of the answer.
  const items = outcome?.kind === "ready" ? outcome.page.items : [];
  const order = [...new Set(items.map((item) => item.chapter_id))]
    .sort((left, right) => Number(right === currentChapterId) - Number(left === currentChapterId));
  const groups = order.map((chapterId) => ({ chapterId, matches: items.filter((item) => item.chapter_id === chapterId) }));
  const rows = groups.flatMap((group) => group.matches);
  const showsMatches = open && text.trim() !== "" && outcome !== undefined;
  // The keys act on the matches only when they are the answer to the text in the field.
  const current = showsMatches && outcome.kind === "ready" && outcome.query === text.trim() && rows.length > 0;
  const activeIndex = rows.findIndex((match) => matchKey(match) === active);

  // A click and a key open a match only when the matches are the answer to the text in the field.
  const choose = (match: Match | undefined) => {
    if (match === undefined || !current) return;
    setActive(matchKey(match));
    onSelectMatch?.({ chapterId: match.chapter_id, blockId: match.manuscript_block_id, start: Number(match.start),
      end: Number(match.end), text: outcome.query });
  };
  // A new answer starts at the top of the list.
  useLayoutEffect(() => {
    if (scroller.current !== null) scroller.current.scrollTop = 0;
  }, [outcome]);
  useLayoutEffect(() => {
    if (activeIndex >= 0) {
      scroller.current?.querySelector(`#${matchId(activeIndex)}`)?.scrollIntoView({ block: "nearest" });
    }
  }, [activeIndex]);
  useLayoutEffect(() => {
    const view = scroller.current;
    if (view === null) return;
    const measure = () => setMore(view.scrollHeight - view.scrollTop - view.clientHeight >= 2);
    measure();
    const resize = new ResizeObserver(measure);
    resize.observe(view);
    view.addEventListener("scroll", measure);
    return () => {
      resize.disconnect();
      view.removeEventListener("scroll", measure);
    };
  }, [outcome, showsMatches]);

  const field = open ? <>
    <span className="tree-search-symbol"><SearchSymbol /></span>
    <input ref={input} name="manuscript-search-query" aria-label="搜索稿件" placeholder="搜索全书" maxLength={1024}
      role="combobox" aria-autocomplete="list" aria-expanded={current}
      aria-controls={current ? MATCHES_ID : undefined}
      aria-activedescendant={current && activeIndex >= 0 ? matchId(activeIndex) : undefined}
      value={text}
      onChange={(event) => {
        setText(event.currentTarget.value);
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
  </> : null;

  const matches = !showsMatches ? null : <div className="tree-search-place" data-search-more={more}>
    <section ref={scroller} className="tree-search-matches"
      data-search-outcome={outcome.kind} data-search-query={outcome.query}
      {...(outcome.kind === "ready" ? {
        "data-search-completeness": outcome.page.completeness, "data-search-lag": outcome.page.lag,
        "data-search-watermark": outcome.page.projection_watermark,
        "data-search-snapshot-id": outcome.page.source_snapshot.snapshot_id, "data-search-count": String(items.length),
      } : {})}>
      <p role="status">{outcome.kind === "projection_not_ready" ? "检索投影尚未就绪。"
        : outcome.kind === "unavailable" ? "无法搜索稿件。"
        : items.length === 0 ? `没有找到“${outcome.query}”`
        // A bounded answer has a part of the matches, so its count is a lower limit, and it counts no Chapters.
        : outcome.kind === "ready" && outcome.page.completeness === "truncated" ? `至少 ${items.length} 处`
        : `${groups.length} 章，${items.length} 处`}</p>
      {rows.length === 0 ? null : <div id={MATCHES_ID} role="listbox" aria-label="搜索结果">
        {groups.map((group) => <div key={group.chapterId} role="group"
          aria-labelledby={`${MATCHES_ID}-${group.chapterId}`} data-search-group={group.chapterId}>
          <div role="presentation" id={`${MATCHES_ID}-${group.chapterId}`} data-search-heading="">
            <span data-search-chapter="">{chapterTitles.get(group.chapterId) ?? "章节暂不可读"}</span>
            {group.chapterId === currentChapterId ? <small>本章</small> : null}
          </div>
          {group.matches.map((match) => {
            const index = rows.indexOf(match);
            return <MatchRow key={matchKey(match)} match={match} query={outcome.query} index={index}
              active={index === activeIndex} onChoose={() => choose(match)} />;
          })}
        </div>)}
      </div>}
    </section>
  </div>;

  return { open, showsMatches, start, toggle, field, matches };
}

function MatchRow({ match, query, index, active, onChoose }: {
  match: Match; query: string; index: number; active: boolean; onChoose: () => void;
}) {
  const letters = [...match.before_text];
  const before = { text: letters.slice(-BEFORE_SHOWN).join(""),
    cut: match.before_truncated || letters.length > BEFORE_SHOWN };
  // An option, not a button: a press keeps the focus in the field.
  return <div role="option" id={matchId(index)} aria-selected={active}
    data-search-match="" data-chapter-id={match.chapter_id} data-block-id={match.manuscript_block_id}
    data-range-start={match.start} data-range-end={match.end}
    onMouseDown={(event) => event.preventDefault()} onClick={onChoose}>
    <span data-search-text="">
      {before.cut ? "…" : ""}{before.text}<mark>{query}</mark>{match.after_text}
      {match.after_truncated ? "…" : ""}
    </span>
  </div>;
}
