import { act } from "react";
import { expect, it } from "vitest";

import exportedFixture from "../../../../generated/golden-wire/storyos-public-release-1/export-human-readable-manuscript.json";
import readyExportFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-human-readable-manuscript-export.json";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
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

type Route = (method: string, path: string) => Response | Promise<Response> | undefined;

/**
 * Opens Chapter A with an export control. `route` serves the export requests. Each other request that the page sends
 * goes into `unexpected`. After `arm`, the page holds each Command Challenge until `release`.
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
  const button = () => loaded.root.querySelector<HTMLButtonElement>("[data-readable-export] button");
  await expect.poll(() => button() !== null).toBe(true);
  const outcome = () => [...loaded.root.querySelectorAll("[data-readable-export] p")].map((each) => each.textContent);
  return { methods, unexpected, challenge, button, outcome, arm: () => { armed = true; },
    close: () => closeOpenedChapter(scenario, openDatabases) };
}

// The Server admits an export with 202.
const admitted = () => jsonResponse(forProject(exportedFixture), 202);
const READY_PAGE = `${EXPORTS}/${readyExportFixture.export_id}`;
const { content_sha256: _sha, manuscript_utf8: _text, ...inProgressFields } = forProject(readyExportFixture);
const inProgress = () => jsonResponse({ ...inProgressFields, status: "in_progress" });

// ADR 0123 rule 2: `可读稿件正在导出。` shows in the outcome place from the click until the export is ready or fails.
it.each([
  { end: "ready", sentence: "导出已就绪。" },
  { end: "historical", sentence: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE },
])("shows 可读稿件正在导出。 from the click until the export is $end", async ({ end, sentence }) => {
  const page = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") {
      return end === "ready" ? admitted()
        : historicalProblem("The original human-readable export acknowledgement cannot be recovered.");
    }
    return path === READY_PAGE && method === "GET" ? jsonResponse(forProject(readyExportFixture)) : undefined;
  });
  try {
    const pages = recordPages(page.outcome);
    const sent = page.methods.length;
    page.arm();
    page.button()?.click();
    await expect.poll(page.challenge.held).toBe(1);
    const waiting = page.outcome();
    page.challenge.release();
    await expect.poll(page.outcome).toEqual([sentence]);
    // The workspace also reads its activity on a timer, so the test keeps only the requests of the export.
    const exportRequests = page.methods.slice(sent).filter((request) =>
      request.includes("/anti-forgery-challenges") || request.includes(EXPORTS));
    expect({ waiting, pages: pages.stop(), sent: exportRequests, unexpected: page.unexpected }).toEqual({
      waiting: ["可读稿件正在导出。"],
      pages: [[], ["可读稿件正在导出。"], [sentence]],
      sent: [`POST /api/v1/projects/${PROJECT}/anti-forgery-challenges`, `POST ${EXPORTS}`,
        ...end === "ready" ? [`GET ${READY_PAGE}`] : []],
      unexpected: [],
    });
  } finally {
    await page.close();
  }
});

// Export A polls and the button is free. Export B starts, and then a read of A fails. The sentence of B stays.
it("keeps 可读稿件正在导出。 of a later export when a read of an earlier export fails", async () => {
  let reads = 0;
  let failRead!: () => void;
  const failing = new Promise<void>((resolve) => { failRead = resolve; });
  const page = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") return admitted();
    if (path !== READY_PAGE || method !== "GET") return undefined;
    reads += 1;
    // The first read of A shows its progress. The second read of A fails. The read of B is ready.
    if (reads === 1) return inProgress();
    if (reads === 2) return failing.then(() => { throw new TypeError("Failed to fetch"); });
    return jsonResponse(forProject(readyExportFixture));
  });
  try {
    page.button()?.click();
    await expect.poll(() => reads).toBe(2);
    page.arm();
    page.button()?.click();
    await expect.poll(page.challenge.held).toBe(1);
    const pages = recordPages(page.outcome);
    failRead();
    await act(async () => { await new Promise((resolve) => { setTimeout(resolve, 50); }); });
    const afterFailure = page.outcome();
    page.challenge.release();
    await expect.poll(page.outcome).toEqual(["导出已就绪。"]);
    expect({ afterFailure, pages: pages.stop(), unexpected: page.unexpected }).toEqual({
      afterFailure: ["可读稿件正在导出。"], pages: [["可读稿件正在导出。"], ["导出已就绪。"]], unexpected: [] });
  } finally {
    await page.close();
  }
});

it("explains a historical human-readable export acknowledgement and does not retry it", async () => {
  const scenario = createBrowserScenario();
  const chapters = [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }];
  const { fetchImpl, methods } = recordingFetch(openedChapterRoute(scenario, "2", chapters, (method, path) => {
    if (method === "GET" && path === `/api/v1/projects/${PROJECT}/manuscript/statistics`) {
      return jsonResponse({
        schema_id: "storyos.problem.v1",
        code: "projection_not_ready",
        message: "The statistics projection is not ready.",
      }, 409);
    }
    if (path === `/api/v1/projects/${PROJECT}/manuscript/exports` && method === "POST") {
      return historicalProblem("The original human-readable export acknowledgement cannot be recovered.");
    }
    return undefined;
  }));

  const openDatabases = new Set<IDBDatabase>();
  await deleteJournal(scenario.journalName);
  try {
    const loaded = await mountApp(fetchImpl, `/projects/${PROJECT}`, indexedDB);
    if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
      trackDatabase(loaded.state.editor.database, openDatabases);
    }
    await expect.poll(() =>
      loaded.root.querySelector<HTMLButtonElement>("[data-readable-export] button")
        !== null
    ).toBe(true);
    loaded.root.querySelector<HTMLButtonElement>("[data-readable-export] button")?.click();
    await expect.poll(() =>
      loaded.root.querySelector("[data-readable-export-error]")?.textContent
    ).toBe(HISTORICAL_ACKNOWLEDGEMENT_MESSAGE);
    expect(loaded.root.querySelector("h2")?.textContent).toBe("Chapter A");
    expect(methods.filter((entry) =>
      entry === `POST /api/v1/projects/${PROJECT}/manuscript/exports`
    )).toEqual([
      `POST /api/v1/projects/${PROJECT}/manuscript/exports`,
    ]);
  } finally {
    await closeOpenedChapter(scenario, openDatabases);
  }
});
