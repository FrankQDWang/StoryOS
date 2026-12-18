import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import {
  getHumanReadableManuscriptExport,
  type GetHumanReadableManuscriptExportResponse,
  type GetManuscriptTreeResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { ExportChapterList } from "./export-chapter-list.tsx";
import { forgetHumanReadableExport, requestOwnedHumanReadableExport, selectionChanged } from "./export-human-readable.ts";
import { exportRows, selectedChapterIds } from "./export-selection.ts";
import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { DownloadSymbol } from "./ui-symbols.tsx";
import type { NewTreeItem } from "./tree-change.ts";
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
  createdId,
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
  /** The id that the Server gave to a new row, also before the page shows it. */
  createdId: (item: NewTreeItem) => string | undefined;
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
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [openVolumes, setOpenVolumes] = useState<ReadonlySet<string>>(new Set());
  const rows = tree === undefined ? [] : exportRows(tree, newRows);
  // Each open, close, and export starts a new generation. Only the export of the current generation changes the page.
  const generation = useRef(0);
  const entry = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);

  useEffect(() => () => {
    generation.current += 1;
    forgetHumanReadableExport(projectId);
  }, [projectId]);

  function openCard(): void {
    generation.current += 1;
    setOutcome({ kind: "idle" });
    setRange("all");
    setSelected(new Set(currentChapterId === undefined ? [] : [currentChapterId]));
    setOpenVolumes(new Set(rows.filter((volume) => volume.chapters.some((chapter) => chapter.key === currentChapterId))
      .map((volume) => volume.volumeId)));
    setOpen(true);
  }

  function closeCard(): void {
    generation.current += 1;
    forgetHumanReadableExport(projectId);
    setOutcome({ kind: "idle" });
    setOpen(false);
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
        : selectedChapterIds(chosen.keys, chosen.rows, createdId);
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
      setOutcome({ kind: "ready", exportId: end.page.export_id, exportProfile: end.page.export_profile });
      setOpen(false);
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
        <WorkspaceCard title="导出稿件" className="export-card" opener={entry} onClose={closeCard} foot={(
          <>
            <p role="status" data-readable-export-error={outcome.kind === "historical" ? "" : undefined}
              data-export-count={sentence === null && range === "selected" ? "" : undefined}>
              {sentence ?? (range === "selected" ? count === 0 ? "还没有选择" : `已选 ${count} 章` : null)}
            </p>
            <button ref={cancel} type="button" className="card-cancel" onClick={closeCard}>取消</button>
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
              onChange={() => setRange("all")} />
            <span className="export-choice-mark" />
            <span className="export-choice-name">全部稿件</span>
            {tree === undefined ? null : (
              <small>{tree.volumes.length + added("create-volume")} 卷 {chapterCount + added("create-chapter")} 章</small>
            )}
          </label>
          <label className="export-choice">
            <input type="radio" name="export-range" data-export-range="selected" checked={range === "selected"}
              onChange={() => setRange("selected")} />
            <span className="export-choice-mark" />
            <span className="export-choice-name">选择卷和章</span>
          </label>
          {range === "selected" ? (
            <ExportChapterList rows={rows} selected={selected} onSelected={setSelected} open={openVolumes}
              onOpen={setOpenVolumes} />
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
