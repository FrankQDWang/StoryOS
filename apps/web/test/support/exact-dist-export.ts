import { expect } from "vitest";

import {
  getHumanReadableManuscriptExport,
  type GetHumanReadableManuscriptExportResponse,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { settleWorkerOnce } from "./browser-command-client.ts";
import { captureDownloads, type CapturedDownload } from "./download-capture.ts";
import { applicationWindow, appRoot } from "./exact-dist-frame.ts";

/**
 * Exports the manuscript of the open Project through 导出稿件 and its card, with one Worker settlement: the whole
 * manuscript, or the selection that `choose` makes in the open card. Gives the downloaded file and the stored export
 * (the Artifact) that the Server gives for the export of the page.
 */
export async function exportThroughCard(frame: HTMLIFrameElement, choose?: (page: Document) => Promise<void>): Promise<{
  file: CapturedDownload;
  artifact: GetHumanReadableManuscriptExportResponse;
}> {
  const realm = applicationWindow(frame);
  const root = appRoot(frame);
  const panel = () => root.querySelector("[data-readable-export]");
  // The card is in the body of the page, outside the application root.
  const page = frame.contentDocument!;
  const downloads = captureDownloads(realm);
  try {
    root.querySelector<HTMLButtonElement>("[data-export-entry]")?.click();
    await expect.poll(() => page.querySelector("[data-export-start]") !== null).toBe(true);
    await choose?.(page);
    page.querySelector<HTMLButtonElement>("[data-export-start]")?.click();
    await expect.poll(() => panel()?.getAttribute("data-export-outcome")).toBe("in_progress");
    const exportId = panel()?.getAttribute("data-export-id") ?? "";
    expect(exportId).toBeTruthy();
    await settleWorkerOnce();
    await expect.poll(() => panel()?.getAttribute("data-export-outcome"), { timeout: 15_000 }).toBe("ready");
    expect({ exportId: panel()?.getAttribute("data-export-id"), card: page.querySelector("dialog[open]"),
      downloads: downloads.count() }).toEqual({ exportId, card: null, downloads: 1 });
    const [file] = await downloads.downloads();
    const projectId = realm.location.pathname.split("/")[2] ?? "";
    const artifact = await getHumanReadableManuscriptExport({ baseUrl: realm.location.origin, projectId, exportId,
      fetchImpl: realm.fetch.bind(realm) });
    return { file: file!, artifact };
  } finally {
    downloads.stop();
  }
}

/** The downloaded file as the Artifact gives it: the name, the UTF-8 text, and the SHA-256 of the bytes. */
export function expectedFile(title: string, artifact: GetHumanReadableManuscriptExportResponse) {
  if (artifact.status !== "ready") throw new Error(`the export is ${artifact.status}`);
  return { name: `${title}.txt`, text: artifact.manuscript_utf8, sha256: artifact.content_sha256 };
}

/** The downloaded file in the form of `expectedFile`. */
export const shownFile = ({ name, bytes, sha256 }: CapturedDownload) =>
  ({ name, text: new TextDecoder("utf-8", { fatal: true }).decode(bytes), sha256 });
