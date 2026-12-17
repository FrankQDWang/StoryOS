import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import {
  getHumanReadableManuscriptExport,
  type GetHumanReadableManuscriptExportResponse,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { forgetHumanReadableExport, requestOwnedHumanReadableExport } from "./export-human-readable.ts";
import {
  HISTORICAL_ACKNOWLEDGEMENT_MESSAGE,
  historicalAcknowledgementUnavailable,
} from "./historical-acknowledgement.ts";
import { DownloadSymbol } from "./ui-symbols.tsx";
import { WorkspaceCard } from "./workspace-card.tsx";

type ExportOutcome =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "requested" }
  | { kind: "not_saved" }
  | { kind: "in_progress"; exportId: string; exportProfile: string }
  | { kind: "ready"; exportId: string; exportProfile: string }
  | { kind: "failed" }
  | { kind: "outcome_unknown" }
  | { kind: "unavailable" }
  | { kind: "historical" };

type ReadyExportPage = Extract<GetHumanReadableManuscriptExportResponse, { status: "ready" }>;

/** The sentence of the card when work that the click showed did not reach the Server (#2342). */
export const NOT_SAVED_SENTENCE = "稿件还没有保存好，这次没有导出。";

/** The name of the downloaded file: the Project title, with `_` for each character that a file name cannot have. */
export const exportFileName = (title: string) => `${title.replace(/[/\\:*?"<>|\p{Cc}]/gu, "_")}.txt`;

/**
 * 导出稿件 and its card (docs/design/ui-standards.md, "Export card"). One click of 导出 exports the whole manuscript,
 * downloads it, and closes the card. A close of the card ends the intent: the export of the page stops, and the next
 * 导出 is a new command. 重试 in the open card keeps the idempotency key rules of the command.
 */
export function ManuscriptExport({
  projectId,
  title,
  counts,
  baseUrl,
  fetchImpl,
  cryptoImpl,
  shownSaved,
}: {
  projectId: string;
  /** The Project title, which names the file. */
  title: string;
  /** The counts of the shown tree, or nothing before the tree is known. */
  counts: { volumes: number; chapters: number } | undefined;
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
    setOpen(true);
  }

  function closeCard(): void {
    generation.current += 1;
    forgetHumanReadableExport(projectId);
    setOutcome({ kind: "idle" });
    setOpen(false);
  }

  async function requestExport(): Promise<void> {
    if (busy) return;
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
      const accepted = await requestOwnedHumanReadableExport({ baseUrl, fetchImpl, cryptoImpl, projectId });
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
  const sentence = outcome.kind === "not_saved" ? NOT_SAVED_SENTENCE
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
            <p role="status" data-readable-export-error={outcome.kind === "historical" ? "" : undefined}>
              {sentence}
            </p>
            <button ref={cancel} type="button" className="export-cancel" onClick={closeCard}>取消</button>
            {outcome.kind === "historical" ? null : (
              // The button keeps the focus during the export, so it is not disabled.
              <button type="button" className="export-button" data-card-focus="" data-export-start=""
                aria-disabled={busy} onClick={() => void requestExport()}>
                {busy ? "正在导出…" : failed ? "重试" : "导出"}
              </button>
            )}
          </>
        )}>
          <p className="export-card-note">保存为一个文本文件，下载到这台电脑。</p>
          <label className="export-choice">
            <input type="radio" name="export-range" checked readOnly />
            <span className="export-choice-mark" />
            <span className="export-choice-name">全部稿件</span>
            {counts === undefined ? null : <small>{counts.volumes} 卷 {counts.chapters} 章</small>}
          </label>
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
