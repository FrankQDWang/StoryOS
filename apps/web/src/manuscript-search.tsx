import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import {
  RELEASE_1_OPERATIONS,
  searchManuscript,
  StoryOSProtocolError,
  type SearchManuscriptResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";

import type { ChallengeAdmissionTimers, TimerHandle } from "./challenge-admission-wait.ts";
import type { ManuscriptPlace } from "./manuscript-editor.tsx";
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

/** ⌘⇧F (Ctrl+Shift+F) opens the search, except in a card, in a rename field, and during an IME composition. */
function opensSearch(event: KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== "f" || !event.shiftKey || !(event.metaKey || event.ctrlKey) || event.altKey
    || event.isComposing) return false;
  if (document.querySelector("dialog:modal, [aria-modal='true']") !== null) return false;
  const target = event.target instanceof Element ? event.target : null;
  return target?.closest("form[data-rename], form[data-rename-chapter], form[data-rename-volume]") == null
    && document.querySelector(".tree-top form[data-rename]") === null;
}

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
 * move the highlighted match and keep the focus in the field, and Enter or a click opens a match. Esc and the cross
 * close the search.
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
  const [active, setActive] = useState(-1);
  const input = useRef<HTMLInputElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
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
      setActive(-1);
    }, (error: unknown) => {
      if (mine !== latest.current) return;
      setOutcome({ kind: problemCode(error) === "projection_not_ready" ? "projection_not_ready" : "unavailable", query });
      setActive(-1);
    });
  };
  const schedule = (value: string) => {
    stop(timer.current);
    timer.current = undefined;
    if (!value.trim()) {
      // A field with no letter gives the tree back, and an answer that comes later shows nothing.
      latest.current += 1;
      setOutcome(undefined);
      setActive(-1);
      return;
    }
    timer.current = later(() => { timer.current = undefined; run(value.trim()); }, SEARCH_PAUSE_MS);
  };
  const close = () => {
    stop(timer.current);
    timer.current = undefined;
    latest.current += 1;
    backToToggle.current = true;
    setOpen(false); setText(""); setOutcome(undefined); setActive(-1);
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

  const choose = (index: number) => {
    const match = rows[index];
    if (match === undefined || outcome === undefined) return;
    setActive(index);
    onSelectMatch?.({ chapterId: match.chapter_id, blockId: match.manuscript_block_id, start: Number(match.start),
      end: Number(match.end), text: outcome.query });
  };
  useLayoutEffect(() => {
    if (active >= 0) list.current?.querySelector(`#${matchId(active)}`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const field = open ? <>
    <span className="tree-search-symbol"><SearchSymbol /></span>
    <input ref={input} name="manuscript-search-query" aria-label="搜索稿件" placeholder="搜索全书" maxLength={1024}
      role="combobox" aria-autocomplete="list" aria-expanded={showsMatches && rows.length > 0}
      aria-controls={showsMatches && rows.length > 0 ? MATCHES_ID : undefined}
      aria-activedescendant={showsMatches && active >= 0 ? matchId(active) : undefined}
      value={text}
      onChange={(event) => {
        setText(event.currentTarget.value);
        if (!(event.nativeEvent as InputEvent).isComposing) schedule(event.currentTarget.value);
      }}
      // A composition stops the pause, and its end starts it again.
      onCompositionStart={() => {
        stop(timer.current);
        timer.current = undefined;
      }}
      onCompositionEnd={(event) => schedule(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return;
        if (event.key === "Escape") {
          event.preventDefault();
          close();
        } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && showsMatches && rows.length > 0) {
          event.preventDefault();
          const down = event.key === "ArrowDown";
          setActive(active < 0 ? (down ? 0 : rows.length - 1) : (active + (down ? 1 : rows.length - 1)) % rows.length);
        } else if (event.key === "Enter") {
          event.preventDefault();
          // Enter in the pause searches at once. Else it opens the highlighted match, or the first one.
          if (timer.current !== undefined) {
            stop(timer.current);
            timer.current = undefined;
            run(text.trim());
          } else if (showsMatches) choose(active < 0 ? 0 : active);
        }
      }} />
    <button type="button" className="symbol-button" data-search-close="" aria-label="关闭搜索" title="关闭搜索  Esc"
      onClick={close}><RemoveSymbol /></button>
  </> : null;

  const matches = !showsMatches || outcome === undefined ? null : <section className="tree-search-matches"
    data-search-outcome={outcome.kind} data-search-query={outcome.query}
    {...(outcome.kind === "ready" ? {
      "data-search-completeness": outcome.page.completeness, "data-search-lag": outcome.page.lag,
      "data-search-watermark": outcome.page.projection_watermark,
      "data-search-snapshot-id": outcome.page.source_snapshot.snapshot_id, "data-search-count": String(items.length),
    } : {})}
    onKeyDown={(event) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      close();
    }}>
    <p role="status">{outcome.kind === "projection_not_ready" ? "检索投影尚未就绪。"
      : outcome.kind === "unavailable" ? "无法搜索稿件。"
      : items.length === 0 ? `没有找到“${outcome.query}”` : `${groups.length} 章，${items.length} 处`}</p>
    {rows.length === 0 ? null : <div ref={list} id={MATCHES_ID} role="listbox" aria-label="搜索结果">
      {groups.map((group) => <div key={group.chapterId} role="group" aria-labelledby={`${MATCHES_ID}-${group.chapterId}`}
        data-search-group={group.chapterId}>
        <h3 id={`${MATCHES_ID}-${group.chapterId}`}>
          <span data-search-chapter="">{chapterTitles.get(group.chapterId) ?? "章节暂不可读"}</span>
          {group.chapterId === currentChapterId ? <small>本章</small> : null}
        </h3>
        {group.matches.map((match) => {
          const index = rows.indexOf(match);
          return <MatchRow key={`${match.chapter_id}:${match.manuscript_block_id}:${match.start}:${match.end}`}
            match={match} query={outcome.query} index={index} active={index === active} onChoose={() => choose(index)} />;
        })}
      </div>)}
    </div>}
  </section>;

  return { open, showsMatches, start, toggle, field, matches };
}

function MatchRow({ match, query, index, active, onChoose }: {
  match: Match; query: string; index: number; active: boolean; onChoose: () => void;
}) {
  const letters = [...match.before_text];
  const before = { text: letters.slice(-BEFORE_SHOWN).join(""),
    cut: match.before_truncated || letters.length > BEFORE_SHOWN };
  // An option, not a button: the focus stays in the field, and the Chapter buttons of the tree are the only buttons
  // with `data-chapter-id`.
  return <div role="option" id={matchId(index)} aria-selected={active}
    data-search-match="" data-chapter-id={match.chapter_id} data-block-id={match.manuscript_block_id}
    data-range-start={match.start} data-range-end={match.end}
    // A press keeps the focus in the field.
    onMouseDown={(event) => event.preventDefault()} onClick={onChoose}>
    <span data-search-text="">
      {before.cut ? "…" : ""}{before.text}<mark>{query}</mark>{match.after_text}
      {match.after_truncated ? "…" : ""}
    </span>
  </div>;
}
