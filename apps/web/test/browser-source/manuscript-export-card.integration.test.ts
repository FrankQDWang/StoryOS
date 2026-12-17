import { act } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import exportedFixture from "../../../../generated/golden-wire/storyos-public-release-1/export-human-readable-manuscript.json";
import readyExportFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-human-readable-manuscript-export.json";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
import { exportFileName } from "../../src/manuscript-readable-export.tsx";
import { captureDownloads } from "../support/download-capture.ts";
import { heldRequests, recordPages } from "./at-click-support.ts";
import {
  closeOpenedChapter,
  historicalProblem,
  mountApp,
  openedChapterRoute,
  recordingFetch,
} from "./historical-acknowledgement-fixture.ts";
import { CHAPTER, PROJECT, createBrowserScenario, deleteJournal, jsonResponse, trackDatabase } from "./scenario.ts";

const FIXTURE_PROJECT = exportedFixture.project_scope.project_id;
const forProject = <T,>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll(FIXTURE_PROJECT, PROJECT)) as T;
const EXPORTS = `/api/v1/projects/${PROJECT}/manuscript/exports`;
const READY_PAGE = `${EXPORTS}/${readyExportFixture.export_id}`;
// The file of the scenario Project "Project A".
const FILE = { name: "Project A.txt", text: readyExportFixture.manuscript_utf8 };

type Route = (method: string, path: string) => Response | Promise<Response> | undefined;

/**
 * Opens Chapter A of "Project A". `route` serves the export requests. Each other export request goes into `unexpected`.
 * After `arm`, the page holds each Command Challenge until `release`. The downloads of the page go into `files`.
 */
async function exportPage(route: Route) {
  const scenario = createBrowserScenario();
  const chapters = [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }];
  const unexpected: string[] = [];
  const { fetchImpl, methods } = recordingFetch(openedChapterRoute(scenario, "2", chapters, (method, path) => {
    if (method === "GET" && path === `/api/v1/projects/${PROJECT}/manuscript/statistics`) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "projection_not_ready",
        message: "The statistics projection is not ready." }, 409);
    }
    const answer = path.startsWith(EXPORTS) ? route(method, path) : undefined;
    if (answer === undefined && path.startsWith(EXPORTS)) unexpected.push(`${method} ${path}`);
    return answer;
  }));
  // The open of the page also sends a Challenge, so the hold starts at `arm`.
  let armed = false;
  const challenge = heldRequests(fetchImpl, (path) => armed && path.endsWith("/anti-forgery-challenges"));
  const openDatabases = new Set<IDBDatabase>();
  await deleteJournal(scenario.journalName);
  const loaded = await mountApp(challenge.fetchImpl, `/projects/${PROJECT}`, indexedDB);
  if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
    trackDatabase(loaded.state.editor.database, openDatabases);
  }
  const downloads = captureDownloads(window);
  const entry = () => loaded.root.querySelector<HTMLButtonElement>("[data-export-entry]");
  const dialog = () => loaded.root.querySelector<HTMLDialogElement>("dialog[open]");
  const start = () => dialog()?.querySelector<HTMLButtonElement>("[data-export-start]") ?? null;
  await expect.poll(() => entry() !== null).toBe(true);
  /** The card as the author sees it: closed, or its sentence and its main button. */
  const card = () => {
    const shown = dialog();
    if (shown === null) return "closed";
    const button = start();
    return { sentence: shown.querySelector(".workspace-card-foot p")?.textContent ?? "",
      button: button === null ? null : { text: button.textContent, disabled: button.disabled } };
  };
  const files = async () => (await downloads.downloads())
    .map(({ name, bytes }) => ({ name, text: new TextDecoder().decode(bytes) }));
  return { root: loaded.root, methods, unexpected, challenge, entry, dialog, start, card, files,
    count: downloads.count,
    open: async () => {
      entry()?.click();
      await expect.poll(() => dialog() !== null).toBe(true);
    },
    arm: () => { armed = true; },
    close: async () => {
      downloads.stop();
      await closeOpenedChapter(scenario, openDatabases);
    } };
}

// The Server admits an export with 202.
const admitted = () => jsonResponse(forProject(exportedFixture), 202);
const ready = () => jsonResponse(forProject(readyExportFixture));
const { content_sha256: _sha, manuscript_utf8: _text, ...pageFields } = forProject(readyExportFixture);
const inProgress = () => jsonResponse({ ...pageFields, status: "in_progress" });
const OPEN = { sentence: "", button: { text: "导出", disabled: false } };
const EXPORTING = { sentence: "", button: { text: "正在导出…", disabled: true } };

// ADR 0123 rule 2: 正在导出… shows on the button from the click until the export is downloaded or fails.
it.each([
  { end: "ready", after: "closed", files: [FILE] },
  { end: "historical", after: { sentence: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, button: null }, files: [] },
])("shows 正在导出… from the click until the export is $end", async ({ end, after, files }) => {
  const page = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") {
      return end === "ready" ? admitted()
        : historicalProblem("The original human-readable export acknowledgement cannot be recovered.");
    }
    return path === READY_PAGE && method === "GET" ? ready() : undefined;
  });
  try {
    await page.open();
    const pages = recordPages(page.card);
    const sent = page.methods.length;
    page.arm();
    page.start()?.click();
    await expect.poll(page.challenge.held).toBe(1);
    const waiting = page.card();
    page.challenge.release();
    await expect.poll(page.card).toEqual(after);
    // The workspace also reads its activity on a timer, so the test keeps only the requests of the export.
    const exportRequests = page.methods.slice(sent).filter((request) =>
      request.includes("/anti-forgery-challenges") || request.includes(EXPORTS));
    expect({ waiting, pages: pages.stop(), sent: exportRequests, files: await page.files(),
      outcome: page.root.querySelector("[data-readable-export]")?.getAttribute("data-export-outcome"),
      focus: end === "ready" ? document.activeElement === page.entry() : undefined, unexpected: page.unexpected })
      .toEqual({
        waiting: EXPORTING,
        pages: [OPEN, EXPORTING, after],
        // A historical acknowledgement ends the command with no retry.
        sent: [`POST /api/v1/projects/${PROJECT}/anti-forgery-challenges`, `POST ${EXPORTS}`,
          ...end === "ready" ? [`GET ${READY_PAGE}`] : []],
        files,
        outcome: end,
        focus: end === "ready" ? true : undefined,
        unexpected: [],
      });
  } finally {
    await page.close();
  }
});

it.each([
  { result: "failed", first: () => jsonResponse({ ...pageFields, status: "failed" }) },
  { result: "outcome_unknown", first: () => jsonResponse({ ...pageFields, status: "outcome_unknown" }) },
  { result: "unavailable", first: () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable",
    message: "The requested resource is unavailable." }, 404) },
])("keeps the card open with 这次没有导出成功。 and 重试 after a $result export, and 重试 downloads it", async ({ first }) => {
  let reads = 0;
  const page = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") return admitted();
    if (path !== READY_PAGE || method !== "GET") return undefined;
    reads += 1;
    return reads === 1 ? first() : ready();
  });
  try {
    await page.open();
    page.start()?.click();
    await expect.poll(page.card).toEqual({ sentence: "这次没有导出成功。", button: { text: "重试", disabled: false } });
    expect(page.count()).toBe(0);
    page.start()?.click();
    await expect.poll(page.card).toBe("closed");
    expect({ files: await page.files(), unexpected: page.unexpected }).toEqual({ files: [FILE], unexpected: [] });
  } finally {
    await page.close();
  }
});

it("starts no download after a close of the card during the export, and the next export downloads", async () => {
  let reads = 0;
  let readyRead!: () => void;
  const late = new Promise<void>((resolve) => { readyRead = resolve; });
  const page = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") return admitted();
    if (path !== READY_PAGE || method !== "GET") return undefined;
    reads += 1;
    // The first export reads its progress, then its second read waits until the card is closed.
    if (reads === 1) return inProgress();
    if (reads === 2) return late.then(ready);
    return ready();
  });
  try {
    await page.open();
    page.start()?.click();
    await expect.poll(() => reads).toBe(2);
    page.dialog()?.querySelector<HTMLButtonElement>(".export-cancel")?.click();
    await expect.poll(page.card).toBe("closed");
    readyRead();
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 300); }); });
    const afterClose = { count: page.count(), reads };
    await page.open();
    expect(page.card()).toEqual(OPEN);
    page.start()?.click();
    await expect.poll(page.card).toBe("closed");
    expect({ afterClose, files: await page.files(), unexpected: page.unexpected })
      .toEqual({ afterClose: { count: 0, reads: 2 }, files: [FILE], unexpected: [] });
  } finally {
    await page.close();
  }
});

it("closes the card at Esc and at a click beside it, and gives the focus back to 导出稿件", async () => {
  const page = await exportPage(() => undefined);
  try {
    await page.open();
    const focusAtOpen = document.activeElement === page.start();
    await userEvent.keyboard("{Escape}");
    await expect.poll(page.card).toBe("closed");
    const focusAfterEsc = document.activeElement === page.entry();
    await page.open();
    // A click in the card keeps it open; a click on the dialog itself is a click beside the card.
    page.dialog()?.querySelector<HTMLElement>(".workspace-card")?.click();
    const openAfterInnerClick = page.card() !== "closed";
    page.dialog()?.click();
    await expect.poll(page.card).toBe("closed");
    expect({ focusAtOpen, focusAfterEsc, openAfterInnerClick, focusAfterBeside: document.activeElement === page.entry(),
      files: page.count(), unexpected: page.unexpected }).toEqual({ focusAtOpen: true, focusAfterEsc: true,
      openAfterInnerClick: true, focusAfterBeside: true, files: 0, unexpected: [] });
  } finally {
    await page.close();
  }
});

it("shows the counts of the Volumes and the Chapters at 全部稿件", async () => {
  const page = await exportPage(() => undefined);
  try {
    await page.open();
    expect(page.dialog()?.querySelector(".export-choice")?.textContent).toBe("全部稿件1 卷 1 章");
  } finally {
    await page.close();
  }
});

it("names the file with the Project title, with _ for each character that a file name cannot have", () => {
  expect(exportFileName("雾/尽\\时:与*月?同\"归<一>|\u0007\u009f卷")).toBe("雾_尽_时_与_月_同_归_一____卷.txt");
});
