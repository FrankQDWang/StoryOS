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

// ADR 0123 rule 2: `可读稿件正在导出。` shows in the outcome place from the click until the export is ready or fails.
it.each([
  { end: "ready", sentence: "导出已就绪。" },
  { end: "historical", sentence: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE },
])("shows 可读稿件正在导出。 from the click until the export is $end", async ({ end, sentence }) => {
  const scenario = createBrowserScenario();
  const chapters = [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }];
  const { fetchImpl, methods } = recordingFetch(openedChapterRoute(scenario, "2", chapters, (method, path) => {
    if (method === "GET" && path === `/api/v1/projects/${PROJECT}/manuscript/statistics`) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "projection_not_ready",
        message: "The statistics projection is not ready." }, 409);
    }
    if (path === EXPORTS && method === "POST") {
      return end === "ready" ? jsonResponse(forProject(exportedFixture))
        : historicalProblem("The original human-readable export acknowledgement cannot be recovered.");
    }
    if (path === `${EXPORTS}/${readyExportFixture.export_id}` && method === "GET") {
      return jsonResponse(forProject(readyExportFixture));
    }
    return undefined;
  }));
  // The open of the page also sends a Challenge, so the hold starts at the click.
  let clicked = false;
  const challenge = heldRequests(fetchImpl, (path) => clicked && path.endsWith("/anti-forgery-challenges"));
  const openDatabases = new Set<IDBDatabase>();
  await deleteJournal(scenario.journalName);
  try {
    const loaded = await mountApp(challenge.fetchImpl, `/projects/${PROJECT}`, indexedDB);
    if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
      trackDatabase(loaded.state.editor.database, openDatabases);
    }
    const button = () => loaded.root.querySelector<HTMLButtonElement>("[data-readable-export] button");
    await expect.poll(() => button() !== null).toBe(true);
    const outcome = () => [...loaded.root.querySelectorAll("[data-readable-export] p")].map((each) => each.textContent);
    const pages = recordPages(outcome);
    const sent = methods.length;
    clicked = true;
    button()?.click();
    await expect.poll(challenge.held).toBe(1);
    const waiting = outcome();
    challenge.release();
    await expect.poll(outcome).toEqual([sentence]);
    expect({ waiting, pages: pages.stop(), sent: methods.slice(sent) }).toEqual({
      waiting: ["可读稿件正在导出。"],
      pages: [[], ["可读稿件正在导出。"], [sentence]],
      sent: [`POST /api/v1/projects/${PROJECT}/anti-forgery-challenges`, `POST ${EXPORTS}`,
        ...end === "ready" ? [`GET ${EXPORTS}/${readyExportFixture.export_id}`] : []],
    });
  } finally {
    await closeOpenedChapter(scenario, openDatabases);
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
