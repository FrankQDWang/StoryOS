import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import statisticsFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-statistics.json";
import { uuidV7 } from "../../src/client-identity.ts";
import { AUTHOR_EDIT_BATCH_IDLE_MS } from "../../src/author-edit-limit.ts";
import { arrivalServer } from "./chapter-arrival-harness.ts";
import { ManuscriptStatisticsPanel } from "../../src/manuscript-statistics.tsx";
import { CHAPTER, PROJECT, jsonResponse } from "./scenario.ts";

// The statistics read of an open, its saves, and later trees (#1937, #2429).
const STATISTICS = `GET /api/v1/projects/${PROJECT}/manuscript/statistics`;

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function ready(watermark: string, projectId: string = PROJECT, chapterId: string = CHAPTER) {
  const scope = { ...statisticsFixture.project_scope, project_id: projectId };
  return jsonResponse({ ...statisticsFixture, project_scope: scope, query_id: uuidV7(crypto), correlation_id: uuidV7(crypto),
    page_bytes: String(new TextEncoder().encode(JSON.stringify(statisticsFixture.manuscript)).length),
    current_chapter: { ...statisticsFixture.current_chapter, chapter_id: chapterId },
    projection_watermark: watermark, projection_generation: watermark,
    source_snapshot: { ...statisticsFixture.source_snapshot, project_scope: scope, snapshot_id: uuidV7(crypto),
      project_activity_position: watermark } });
}

async function mountPanel() {
  const { server, fetchImpl } = arrivalServer();
  server.routes.set(STATISTICS, () => ready("4"));
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  cleanups.push(async () => {
    await act(async () => { root.unmount(); });
    host.remove();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct });
  });
  const show = (props: { open: unknown; saveState: string; treeRevision: string | undefined;
    openTree?: boolean; currentChapterId?: string; projectId?: string }) => act(async () => {
    root.render(createElement(ManuscriptStatisticsPanel, { projectId: PROJECT, baseUrl: location.origin, fetchImpl,
      currentChapterId: CHAPTER, openTree: true, countAtStart: { count: undefined, read: () => {} }, ...props }));
  });
  const watermark = () => host.querySelector("[data-manuscript-statistics]")?.getAttribute("data-statistics-watermark");
  const release = () => act(async () => { server.release(STATISTICS); });
  return { show, server, requests: server.requests, unexpected: server.unexpected, host, watermark, release };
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

const saved = { open: {}, treeRevision: "3", saveState: "saved" };
const saving = { ...saved, saveState: "saving" };

it("starts one fresh read for a burst even when the earlier read fails", async () => {
  const panel = await mountPanel();
  panel.server.holdAnswer(STATISTICS);
  panel.server.routes.set(STATISTICS, () => jsonResponse({ schema_id: "storyos.problem.v1",
    code: "project_store_unavailable", message: "The Project store is unavailable." }, 503));
  await panel.show(saved);
  panel.server.routes.set(STATISTICS, () => ready("12"));
  for (let i = 0; i < 3; ++i) {
    await panel.show(saving);
    await panel.show(saved);
  }
  const during = panel.requests.length;
  await panel.release();
  await expect.poll(panel.watermark).toBe("12");
  expect({ during, count: panel.requests.length, unexpected: panel.unexpected })
    .toEqual({ during: 1, count: 2, unexpected: [] });
});

it("waits for a save in progress when the earlier read finishes", async () => {
  const panel = await mountPanel();
  panel.server.holdAnswer(STATISTICS);
  for (const state of [saved, saving, saved, saving]) await panel.show(state);
  await panel.release();
  const during = { requests: panel.requests.length, watermark: panel.watermark() };
  panel.server.routes.set(STATISTICS, () => ready("12"));
  await panel.show(saved);
  await expect.poll(panel.watermark).toBe("12");
  expect({ during, requests: panel.requests })
    .toEqual({ during: { requests: 1, watermark: null }, requests: [STATISTICS, STATISTICS] });
});

it("replaces a stalled read once after the last save, ignores a late answer and resumes normal reads", async () => {
  const panel = await mountPanel();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const idle = () => act(async () => { await vi.advanceTimersByTimeAsync(AUTHOR_EDIT_BATCH_IDLE_MS); });
  let signal: AbortSignal | null | undefined;
  panel.server.routes.set(STATISTICS, (init) => { signal = init?.signal; return ready("4"); });
  panel.server.holdAnswer(STATISTICS);
  for (const state of [saved, saving, saved, saving]) await panel.show(state);
  await idle();
  const during = panel.requests.length;
  panel.server.routes.set(STATISTICS, () => ready("12"));
  panel.server.holdAnswer(STATISTICS);
  await panel.show(saved);
  await idle();
  await idle();
  const waiting = panel.requests.length;
  await act(async () => { panel.server.releaseLast(STATISTICS); });
  vi.useRealTimers();
  await expect.poll(panel.watermark).toBe("12");
  await panel.release();
  const after = panel.watermark();
  panel.server.routes.set(STATISTICS, () => ready("13"));
  await panel.show(saving);
  await panel.show(saved);
  await expect.poll(panel.watermark).toBe("13");
  expect({ during, waiting, after, aborted: signal?.aborted, requests: panel.requests.length })
    .toEqual({ during: 1, waiting: 2, after: "12", aborted: true, requests: 3 });
});

it("opens another Project at once and discards a delayed response and its pending refresh", async () => {
  const projectId = "018f0000-0000-7001-8000-000000000a64";
  const currentChapterId = "018f0000-0000-7001-8000-000000000a65";
  const other = `GET /api/v1/projects/${projectId}/manuscript/statistics`;
  const panel = await mountPanel();
  panel.server.holdAnswer(STATISTICS);
  panel.server.routes.set(STATISTICS, () => ready("21"));
  panel.server.routes.set(other, () => ready("5", projectId, currentChapterId));
  for (const state of [saved, saving, saved]) await panel.show(state);
  await panel.show({ open: {}, projectId, currentChapterId, treeRevision: "2", saveState: "saved" });
  await expect.poll(panel.watermark).toBe("5");
  await panel.release();
  expect({ after: panel.watermark(), requests: panel.requests, unexpected: panel.unexpected })
    .toEqual({ after: "5", requests: [STATISTICS, other], unexpected: [] });
});

it("keeps the newer watermark when a later tree answers before the old read", async () => {
  const panel = await mountPanel();
  panel.server.holdAnswer(STATISTICS);
  await panel.show(saved);
  panel.server.routes.set(STATISTICS, () => ready("12"));
  await panel.show({ ...saved, treeRevision: "4", openTree: false });
  await expect.poll(panel.watermark).toBe("12");
  await panel.release();
  expect({ after: panel.watermark(), count: panel.requests.length, unexpected: panel.unexpected })
    .toEqual({ after: "12", count: 2, unexpected: [] });
});
