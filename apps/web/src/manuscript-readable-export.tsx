import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import {
  getHumanReadableManuscriptExport,
  type GetHumanReadableManuscriptExportResponse,
  type GetManuscriptTreeResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { ExportChapterList } from "./export-chapter-list.tsx";
import { forgetHumanReadableExport, requestOwnedHumanReadableExport, selectionChanged } from "./export-human-readable.ts";
import { exportRows, type ExportVolumeRow, selectedChapterIds } from "./export-selection.ts";
import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { DownloadSymbol } from "./ui-symbols.tsx";
import type { NewTreeItem, TreeChanges } from "./tree-change.ts";
import { WorkspaceCard } from "./workspace-card.tsx";

type ExportOutcome =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "requested" }
  | { kind: "not_saved" }
  | { kind: "selection_changed" }
  | { kind: "in_progress"; exportId: string; exportProfile: string }
  | { kind: "ready"; exportId: string; exportProfile: string }
  | { kind: "failed" }
  | { kind: "outcome_unknown" }
  | { kind: "unavailable" }
  | { kind: "historical" };

type ReadyExportPage = Extract<GetHumanReadableManuscriptExportResponse, { status: "ready" }>;

/** The sentence of the card when work that the click showed did not reach the Server (#2342). */
export const NOT_SAVED_SENTENCE = "稿件还没有保存好，这次没有导出。";

/** The space above the card at the least, and the space below the closed card that the open list can need. */
const CARD_EDGE = 24;
const LIST_ROOM = 282;

/** The sentence of the card when the Server refused the selection (#2363). */
export const SELECTION_CHANGED_SENTENCE = "选中的章节有变化，请重新选择。";

/** The name of the downloaded file: the Project title, with `_` for each character that a file name cannot have. */
export const exportFileName = (title: string) => `${title.replace(/[/\\:*?"<>|\p{Cc}]/gu, "_")}.txt`;

/**
 * 导出稿件 and its card (docs/design/ui-standards.md, "Export card"). One click of 导出 exports the whole manuscript or
 * the selected Chapters, downloads it, and closes the card. A close of the card ends the intent: the export of the page
 * stops, and the next 导出 is a new command. 重试 in the open card keeps the idempotency key rules of the command.
 */
export function ManuscriptExport({
  projectId,
  title,
  tree,
  newRows,
  onCreated,
  currentChapterId,
  onSelectionChanged,
  baseUrl,
  fetchImpl,
  cryptoImpl,
  shownSaved,
}: {
  projectId: string;
  /** The Project title, which names the file. */
  title: string;
  /** The shown tree, or nothing before the tree is known. */
  tree: GetManuscriptTreeResponse | undefined;
  /** The new rows that the tree shows and `tree` does not have yet. */
  newRows: readonly NewTreeItem[];
  onCreated: TreeChanges["onCreated"];
  currentChapterId: string | undefined;
  /** Reads the tree again after the Server refused the selection. */
  onSelectionChanged: () => void;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  /**
   * Waits for the state that the click shows: true when the Server has it. The command goes only after true, because
   * the Server fixes the exported version at the command (#2342).
   */
  shownSaved?: () => Promise<boolean>;
}) {
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState<ExportOutcome>({ kind: "idle" });
  const [range, setRange] = useState<"all" | "selected">("all");
  // The selection and the open Volumes, from the first show of the list with the tree.
  const [choice, setChoice] = useState<{ selected: ReadonlySet<string>; open: ReadonlySet<string> }>();
  // The Chapter id of each create that the Server applied while the card is open, by the key of its row.
  const landed = useRef(new Map<string, string>());
  const [, setLandedCount] = useState(0);
  const rows = tree === undefined ? [] : exportRows(tree, newRows, landed.current);
  // Each open, close, and export starts a new generation. Only the export of the current generation changes the page.
  const generation = useRef(0);
  const entry = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => () => {
    generation.current += 1;
    forgetHumanReadableExport(projectId);
  }, [projectId]);

  // The listener is on before a create that waits now can get its answer.
  useLayoutEffect(() => {
    if (!open) return undefined;
    return onCreated((key, id) => {
      landed.current.set(key, id);
      setLandedCount((count) => count + 1);
    });
  }, [open, onCreated]);

  // The closed card is in the middle of the window, and its top stays when the list opens. The height of the closed
  // card is its first height after the dialog shows, so a change of its content keeps it in the middle.
  useLayoutEffect(() => {
    const card = open ? document.querySelector<HTMLElement>(".export-card") : null;
    if (card === null) return undefined;
    let closedHeight: number | undefined;
    const place = () => {
      if (closedHeight === undefined) return;
      const middle = (window.innerHeight - closedHeight) / 2;
      // The dialog layer fills the window with no padding, and the card starts at its top.
      card.style.top = `${Math.max(CARD_EDGE, Math.min(middle, window.innerHeight - closedHeight - LIST_ROOM))}px`;
    };
    const shows = new ResizeObserver(() => {
      if (closedHeight !== undefined || card.offsetHeight === 0) return;
      closedHeight = card.offsetHeight;
      place();
    });
    shows.observe(card);
    window.addEventListener("resize", place);
    return () => {
      shows.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open]);

  // The list takes its first state when it first shows with the tree: the Current Chapter selected and its Volume open.
  const listShows = open && range === "selected" && tree !== undefined;
  useLayoutEffect(() => {
    if (listShows && choice === undefined) setChoice(firstChoice(rows, currentChapterId));
  });

  function openCard(): void {
    generation.current += 1;
    landed.current = new Map();
    setOutcome({ kind: "idle" });
    setRange("all");
    setChoice(undefined);
    setOpen(true);
  }

  /** Each close ends each intent of the Project: the next 导出 is a new command. */
  function closeCard(end: ExportOutcome = { kind: "idle" }): void {
    generation.current += 1;
    forgetHumanReadableExport(projectId);
    setOutcome(end);
    setOpen(false);
  }

  /** A change of the choice or of the selection ends the last attempt. While the export waits, nothing changes. */
  function change(step: () => void): void {
    if (busy) return;
    if (outcome.kind !== "idle") {
      generation.current += 1;
      forgetHumanReadableExport(projectId);
      setOutcome({ kind: "idle" });
    }
    step();
  }

  async function requestExport(): Promise<void> {
    if (busy || empty) return;
    const chosen = range === "selected" ? { keys: selected, rows } : undefined;
    const current = generation.current + 1;
    generation.current = current;
    // 正在导出… shows at the click (ADR 0123), also during the wait for the state that the click shows.
    setOutcome({ kind: shownSaved === undefined ? "requested" : "waiting" });
    try {
      const saved = await shownSaved?.() ?? true;
      if (generation.current !== current) return;
      if (!saved) {
        setOutcome({ kind: "not_saved" });
        return;
      }
      if (shownSaved !== undefined) setOutcome({ kind: "requested" });
      const chapterIds = chosen === undefined ? undefined
        : selectedChapterIds(chosen.keys, chosen.rows, landed.current);
      const accepted = await requestOwnedHumanReadableExport({ baseUrl, fetchImpl, cryptoImpl, projectId, chapterIds });
      if (generation.current !== current) return;
      const exportId = accepted.operation_ref?.kind === "human_readable_manuscript_export"
        ? accepted.operation_ref.export_id
        : undefined;
      if (exportId === undefined) {
        setOutcome({ kind: "unavailable" });
        return;
      }
      const end = await pollExport(exportId, current);
      if (end === undefined || generation.current !== current) return;
      if (end.kind !== "ready") {
        setOutcome(end);
        return;
      }
      download(end.page.manuscript_utf8, exportFileName(title));
      closeCard({ kind: "ready", exportId: end.page.export_id, exportProfile: end.page.export_profile });
    } catch (error) {
      if (generation.current !== current) return;
      if (selectionChanged(error)) {
        forgetHumanReadableExport(projectId);
        setOutcome({ kind: "selection_changed" });
        onSelectionChanged();
        return;
      }
      if (!historicalAcknowledgementUnavailable(error)) {
        setOutcome({ kind: "unavailable" });
        return;
      }
      // 导出 goes away with no 重试, so the focus goes to 取消 and stays in the card.
      flushSync(() => setOutcome({ kind: "historical" }));
      cancel.current?.focus();
    }
  }

  /** Reads the export until it ends. Gives nothing when a later generation owns the page. */
  async function pollExport(exportId: string, current: number):
    Promise<{ kind: "ready"; page: ReadyExportPage } | { kind: "failed" | "outcome_unknown" | "unavailable" } | undefined> {
    while (generation.current === current) {
      const page = await getHumanReadableManuscriptExport({ baseUrl, projectId, exportId, fetchImpl });
      if (generation.current !== current) return undefined;
      switch (page.status) {
        case "ready":
          return { kind: "ready", page };
        case "in_progress":
          setOutcome({ kind: "in_progress", exportId: page.export_id, exportProfile: page.export_profile });
          await new Promise<void>((resolve) => {
            window.setTimeout(resolve, 250);
          });
          continue;
        case "failed":
        case "outcome_unknown":
          return { kind: page.status };
        default:
          return { kind: "unavailable" };
      }
    }
    return undefined;
  }

  const busy = outcome.kind === "waiting" || outcome.kind === "requested" || outcome.kind === "in_progress";
  const failed = outcome.kind === "failed" || outcome.kind === "outcome_unknown" || outcome.kind === "unavailable"
    || outcome.kind === "not_saved";
  const exportRef = outcome.kind === "in_progress" || outcome.kind === "ready" ? outcome : undefined;
  // The counts of 全部稿件 are the rows of the tree, also a new row.
  const added = (kind: NewTreeItem["kind"]) => newRows.filter((row) => row.kind === kind).length;
  const chapterCount = tree?.volumes.reduce((total, volume) => total + volume.chapters.length, 0) ?? 0;
  const selected = choice?.selected ?? new Set<string>();
  const shownKeys = new Set(rows.flatMap((volume) => volume.chapters.map((chapter) => chapter.key)));
  const count = [...selected].filter((key) => shownKeys.has(key)).length;
  const empty = range === "selected" && count === 0;
  const sentence = outcome.kind === "not_saved" ? NOT_SAVED_SENTENCE
    : outcome.kind === "selection_changed" ? SELECTION_CHANGED_SENTENCE
    : failed ? "这次没有导出成功。"
    : outcome.kind === "historical" ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE
    : null;
  return (
    <div data-readable-export="" data-export-outcome={outcome.kind} data-export-id={exportRef?.exportId}
      data-export-profile={exportRef?.exportProfile}>
      <button ref={entry} type="button" className="export-entry" aria-haspopup="dialog" aria-expanded={open}
        data-export-entry="" onClick={openCard}>
        <DownloadSymbol />导出稿件
      </button>
      {open ? (
        <WorkspaceCard title="导出稿件" className="export-card" opener={entry} onClose={() => closeCard()} foot={(
          <>
            <p role="status" data-readable-export-error={outcome.kind === "historical" ? "" : undefined}
              data-export-count={sentence === null && range === "selected" ? "" : undefined}>
              {sentence ?? (range === "selected" ? count === 0 ? "还没有选择" : `已选 ${count} 章` : null)}
            </p>
            <button ref={cancel} type="button" className="card-cancel" onClick={() => closeCard()}>取消</button>
            {outcome.kind === "historical" ? null : (
              // The button keeps the focus during the export, so it is not disabled.
              <button type="button" className="export-button" data-card-focus="" data-export-start=""
                aria-disabled={busy || empty} data-export-empty={empty && !busy ? "" : undefined}
                onClick={() => void requestExport()}>
                {busy ? "正在导出…" : failed ? "重试" : "导出"}
              </button>
            )}
          </>
        )}>
          <p className="export-card-note">保存为一个文本文件，下载到这台电脑。</p>
          <label className="export-choice">
            <input type="radio" name="export-range" data-export-range="all" checked={range === "all"}
              aria-disabled={busy} onChange={() => change(() => setRange("all"))} />
            <span className="export-choice-mark" />
            <span className="export-choice-name">全部稿件</span>
            {tree === undefined ? null : (
              <small>{tree.volumes.length + added("create-volume")} 卷 {chapterCount + added("create-chapter")} 章</small>
            )}
          </label>
          <label className="export-choice">
            <input type="radio" name="export-range" data-export-range="selected" checked={range === "selected"}
              aria-disabled={busy} onChange={() => change(() => setRange("selected"))} />
            <span className="export-choice-mark" />
            <span className="export-choice-name">选择卷和章</span>
          </label>
          {listShows && choice !== undefined ? (
            <ExportChapterList rows={rows} selected={choice.selected} locked={busy}
              onSelected={(next) => change(() => setChoice({ ...choice, selected: next }))} open={choice.open}
              onOpen={(next) => setChoice({ ...choice, open: next })} />
          ) : null}
        </WorkspaceCard>
      ) : null}
    </div>
  );
}

function download(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "text/plain;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/** The first state of the list: the Current Chapter selected and its Volume open. */
function firstChoice(rows: readonly ExportVolumeRow[], currentChapterId: string | undefined) {
  const volume = rows.find((each) => each.chapters.some((chapter) => chapter.chapterId === currentChapterId));
  const current = volume?.chapters.find((chapter) => chapter.chapterId === currentChapterId);
  return { selected: new Set(current === undefined ? [] : [current.key]),
    open: new Set(volume === undefined ? [] : [volume.volumeId]) };
}
