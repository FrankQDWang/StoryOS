import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import statisticsFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-statistics.json";
import { ManuscriptStatisticsPanel } from "../../src/manuscript-statistics.tsx";
import { CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";

// The statistics read of an open, its saves, and later trees (#1937, #2429).
const STATISTICS = `GET /api/v1/projects/${PROJECT}/manuscript/statistics`;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Mounts the panel. The fake serves only the statistics read and records each other request. */
async function mountPanel(answers: Record<string, () => Response | Promise<Response>> = {
  [STATISTICS]: () => jsonResponse(statisticsFixture),
}) {
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const requests: string[] = [];
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    const request = `${method} ${url.pathname}${url.search}`;
    const answer = answers[request];
    if (answer === undefined) {
      unexpected.push(request);
      throw new Error(`unexpected request: ${request}`);
    }
    requests.push(request);
    return answer();
  };
  cleanups.push(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct });
  });
  const show = (props: { open: unknown; saveState: string; treeRevision: string | undefined;
    openTree?: boolean; currentChapterId?: string; projectId?: string }) => act(async () => {
    root.render(createElement(ManuscriptStatisticsPanel, { projectId: PROJECT, baseUrl: location.origin, fetchImpl,
      currentChapterId: CHAPTER, openTree: true, ...props }));
  });
  const watermark = () => host.querySelector("[data-manuscript-statistics]")?.getAttribute("data-statistics-watermark");
  return { show, requests, unexpected, host, watermark };
}

it("reads the statistics one time for an open and its first tree, and again for a later tree of the open", async () => {
  const panel = await mountPanel();
  const open = {};

  await panel.show({ open, saveState: "saved", treeRevision: undefined });
  await panel.show({ open, saveState: "saved", treeRevision: "3" });
  const first = panel.requests.length;
  await panel.show({ open, saveState: "saved", treeRevision: "4" });

  expect({ first, all: panel.requests.length, unexpected: panel.unexpected })
    .toEqual({ first: 1, all: 2, unexpected: [] });
});

it("reads the statistics after a save when the first tree of the open arrives during the save", async () => {
  const panel = await mountPanel();
  const open = {};

  await panel.show({ open, saveState: "saved", treeRevision: undefined });
  await panel.show({ open, saveState: "saving", treeRevision: undefined });
  await panel.show({ open, saveState: "saving", treeRevision: "3" });
  const during = panel.requests.length;
  await panel.show({ open, saveState: "saved", treeRevision: "3" });

  expect({ during, all: panel.requests.length, unexpected: panel.unexpected })
    .toEqual({ during: 1, all: 2, unexpected: [] });
});

it("reads the statistics again at a new open with the tree of the earlier open", async () => {
  const panel = await mountPanel();

  await panel.show({ open: {}, saveState: "saved", treeRevision: "3" });
  await panel.show({ open: {}, saveState: "saved", treeRevision: "3" });

  expect({ all: panel.requests.length, unexpected: panel.unexpected }).toEqual({ all: 2, unexpected: [] });
});

it("reads the statistics again when the first tree of an open is not the tree read of the open", async () => {
  const panel = await mountPanel();
  const open = {};

  await panel.show({ open, saveState: "saved", treeRevision: undefined });
  // A tree read after a Chapter creation replaced the tree read of the open.
  await panel.show({ open, saveState: "saved", treeRevision: "4", openTree: false });

  expect({ all: panel.requests.length, unexpected: panel.unexpected }).toEqual({ all: 2, unexpected: [] });
});

it("gives no Server Chapter count for the count of another Chapter, and shows no count with no editor", async () => {
  const panel = await mountPanel();

  // The fixture gives the count of the Chapter CHAPTER.
  await panel.show({ open: {}, saveState: "saved", treeRevision: undefined,
    currentChapterId: "018f0000-0000-7001-8000-000000000a65" });

  const section = () => panel.host.querySelector("[data-manuscript-statistics]");
  await expect.poll(() => section()?.getAttribute("data-statistics-outcome")).toBe("ready");
  expect({ characters: section()?.getAttribute("data-statistics-chapter-characters"), text: section()?.textContent,
    unexpected: panel.unexpected }).toEqual({ characters: "", text: "本章 — 字", unexpected: [] });
});

it("reads nothing again for a later tree of an open with the revision of the tree read of the open", async () => {
  const panel = await mountPanel();
  const open = {};

  await panel.show({ open, saveState: "saved", treeRevision: undefined });
  await panel.show({ open, saveState: "saved", treeRevision: "3" });
  await panel.show({ open, saveState: "saved", treeRevision: "3", openTree: false });

  expect({ all: panel.requests.length, unexpected: panel.unexpected }).toEqual({ all: 1, unexpected: [] });
});

function delayedRead() {
  let answer!: (value: Response) => void;
  const pending = new Promise<Response>((resolve) => { answer = resolve; });
  return { pending, finish: (value: Response) => act(async () => { answer(value); }) };
}

function ready(watermark: string, projectId: string = PROJECT, chapterId: string = CHAPTER) {
  const scope = { ...statisticsFixture.project_scope, project_id: projectId };
  return jsonResponse({ ...statisticsFixture, project_scope: scope,
    current_chapter: { ...statisticsFixture.current_chapter, chapter_id: chapterId },
    projection_watermark: watermark, projection_generation: watermark,
    source_snapshot: { ...statisticsFixture.source_snapshot, project_scope: scope, project_activity_position: watermark } });
}

it("starts one fresh read for a burst even when the earlier read fails", async () => {
  const first = delayedRead();
  let count = 0;
  const panel = await mountPanel({ [STATISTICS]: () => ++count === 1 ? first.pending : ready("12") });
  const props = { open: {}, treeRevision: "3" };
  await panel.show({ ...props, saveState: "saved" });
  for (let i = 0; i < 3; ++i) {
    await panel.show({ ...props, saveState: "saving" });
    await panel.show({ ...props, saveState: "saved" });
  }
  const during = count;
  // The Server returns 503 when the required watermark is not ready.
  await first.finish(jsonResponse({ schema_id: "storyos.problem.v1", code: "projection_not_ready",
    message: "The required statistics projection watermark is not ready." }, 503));
  await expect.poll(panel.watermark).toBe("12");
  expect({ during, count, unexpected: panel.unexpected }).toEqual({ during: 1, count: 2, unexpected: [] });
});

it("opens another Project at once and discards a delayed response and its pending refresh", async () => {
  const projectId = "018f0000-0000-7001-8000-000000000a64";
  const currentChapterId = "018f0000-0000-7001-8000-000000000a65";
  const other = `GET /api/v1/projects/${projectId}/manuscript/statistics`;
  const first = delayedRead();
  const panel = await mountPanel({ [STATISTICS]: () => first.pending, [other]: () => ready("5", projectId, currentChapterId) });
  const props = { open: {}, treeRevision: "3" };
  for (const saveState of ["saved", "saving", "saved"]) await panel.show({ ...props, saveState });
  await panel.show({ open: {}, projectId, currentChapterId, treeRevision: "2", saveState: "saved" });
  await expect.poll(panel.watermark).toBe("5");
  await first.finish(ready("21"));
  expect({ after: panel.watermark(), requests: panel.requests, unexpected: panel.unexpected })
    .toEqual({ after: "5", requests: [STATISTICS, other], unexpected: [] });
});

it("keeps the newer watermark when a later tree answers before the old read", async () => {
  const first = delayedRead();
  let count = 0;
  const panel = await mountPanel({ [STATISTICS]: () => ++count === 1 ? first.pending : ready("12") });
  const open = {};
  await panel.show({ open, saveState: "saved", treeRevision: "3" });
  await panel.show({ open, saveState: "saved", treeRevision: "4", openTree: false });
  await expect.poll(panel.watermark).toBe("12");
  await first.finish(ready("8"));
  expect({ after: panel.watermark(), count, unexpected: panel.unexpected })
    .toEqual({ after: "12", count: 2, unexpected: [] });
});
