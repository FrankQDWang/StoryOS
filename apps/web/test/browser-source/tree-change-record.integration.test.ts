import { afterEach, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import type { GetManuscriptTreeResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { startProjectReads } from "../../src/project-reads.ts";
import { startTreeRead } from "../../src/manuscript-tree-read.ts";
import { createAuthorQueue } from "../../src/author-queue.ts";
import { type TreeChangeEnd, type TreeChanges, useTreeChanges } from "../../src/tree-change.ts";
import { withActEnvironment } from "./proposal-display-harness.ts";

// Which tree read changes the shown tree, and how each end ends the change (ADR 0123, #2294).

const tree = (title: string, revision: string): GetManuscriptTreeResponse => ({
  ...treeFixture, snapshot: { ...treeFixture.snapshot, snapshot_kind: "canonical" }, tree_revision: revision,
  volumes: [{ volume_id: "V", title, order: "1", chapters: [{ chapter_id: "c", title, order: "1" }] }],
});

let root: Root | undefined;
afterEach(async () => {
  await withActEnvironment(async () => { await act(async () => { root?.unmount(); }); });
  root = undefined;
});

async function record() {
  let reads = 0;
  const view: { changes?: TreeChanges } = {};
  const never = () => new Promise<never>(() => {});
  const queue = createAuthorQueue({ started: () => reads, send: never, newKey: () => "key",
    read: () => ({ sequence: 0, tree: never() }) });
  queue.landed(0, tree("Old", "1"));
  function Probe() { view.changes = useTreeChanges(queue, tree("Old", "1")); return null; }
  root = createRoot(document.createElement("div"));
  const step = (run: () => void) => withActEnvironment(async () => { await act(async () => { run(); }); });
  await step(() => root!.render(createElement(Probe)));
  const changes = () => view.changes!;
  return {
    changes,
    /** The Volume title, the Chapter title (the change does not change it), and the revision of the tree read. */
    shown: () => [changes().shown?.volumes[0]?.title, changes().shown?.volumes[0]?.chapters[0]?.title,
      changes().tree?.tree_revision, changes().waits()],
    start: () => { reads += 1; return reads; },
    arrive: (sequence: number, title: string) => step(() => { changes().take(sequence, tree(title, String(sequence + 1))); }),
    fail: (sequence: number) => step(() => changes().readFailed(sequence)),
    begin: async (title = "New") => {
      let end: TreeChangeEnd | undefined;
      await step(() => { end = changes().begin({ kind: "rename", item: "volume", id: "V", title }); });
      return end!;
    },
    end: (run: () => void) => step(run),
    step,
  };
}

type Page = Awaited<ReturnType<typeof record>>;

it("applies the change to a tree read that started before the click and arrives after it", async () => {
  const page = await record();
  const early = page.start();
  await page.begin();
  await page.arrive(early, "Other");
  expect(page.shown()).toEqual(["New", "Other", String(early + 1), true]);
});

it("keeps the base of a create for a read before the click that already has the new Chapter", async () => {
  const page = await record();
  const early = page.start();
  await page.step(() => { page.changes().begin({ kind: "create-chapter", key: "k", volumeId: "V", title: "New" }); });
  // The read ran at the Server after the create and before its answer.
  const created = tree("Old", "2");
  created.volumes[0]!.chapters.push({ chapter_id: "n", title: "New", order: "2" });
  await page.step(() => { page.changes().take(early, created); });
  expect([page.changes().shown?.volumes[0]?.chapters.map((chapter) => chapter.title), page.changes().newItem?.title])
    .toEqual([["Old"], "New"]);
});

it("shows no row of a tree read that started after the click until the end, and shows it after a failure", async () => {
  const page = await record();
  const change = await page.begin();
  const late = page.start();
  await page.arrive(late, "Other");
  expect(page.shown()).toEqual(["New", "Old", String(late + 1), true]);
  await page.end(() => change.end());
  expect(page.shown()).toEqual(["Other", "Other", String(late + 1), false]);
});

it("keeps the change for a tree read that started before the answer and arrives after it", async () => {
  const page = await record();
  const change = await page.begin();
  const before = page.start();
  await page.end(() => change.applied());
  await page.arrive(before, "Old");
  expect(page.shown()).toEqual(["New", "Old", String(before + 1), true]);
  const after = page.start();
  await page.arrive(after, "Server");
  expect(page.shown()).toEqual(["Server", "Server", String(after + 1), false]);
});

it.each([
  { name: "a failed read after the answer", end: async (page: Page, change: TreeChangeEnd) => {
    await page.end(() => change.applied());
    await page.fail(page.start());
  } },
  { name: "an end after the answer", end: (page: Page, change: TreeChangeEnd) =>
    page.end(() => { change.applied(); change.end(); }) },
])("puts the change into the last tree read after $name", async ({ end }) => {
  const page = await record();
  const change = await page.begin();
  // A read with a later revision arrives during the wait.
  const kept = page.start();
  await page.arrive(kept, "Other");
  const before = page.start();
  await end(page, change);
  expect(page.shown()).toEqual(["New", "Other", String(kept + 1), false]);
  // No read from before the answer replaces it, and a failed second change keeps it.
  await page.arrive(before, "Old");
  const second = await page.begin("Second");
  await page.end(() => second.end());
  expect(page.shown()).toEqual(["New", "Other", String(kept + 1), false]);
  const next = page.start();
  await page.arrive(next, "Server");
  expect(page.shown()).toEqual(["Server", "Server", String(next + 1), false]);
});

it("refuses a second change while one waits, and a step after the end changes nothing", async () => {
  const page = await record();
  const change = await page.begin();
  expect(await page.begin()).toBeUndefined();
  await page.end(() => { change.end(); change.applied(); change.end(); });
  expect(page.shown()).toEqual(["Old", "Old", "1", false]);
  expect(await page.begin()).toBeDefined();
});

it("numbers the tree read of an open when it starts, not when the view takes it", () => {
  const options = { baseUrl: location.origin, projectId: "p", fetchImpl: (() => new Promise(() => {})) as typeof fetch };
  const early = startProjectReads(options);
  const later = startTreeRead(options);
  expect(early.takeTree()!.sequence).toBeLessThan(later.sequence);
});

// #2308: a create takes the tree revision at its send. A send between the take of a read and the next render uses the
// revision of that read, not the revision of the last render.
it("gives a change the revision of the last tree read, also before the next render", async () => {
  const page = await record();
  const read = page.start();
  const before = page.changes();
  let revision: string | undefined;
  await page.step(() => {
    before.take(read, tree("Other", "7"));
    revision = before.begin({ kind: "create-chapter", key: "k", volumeId: "V", title: "New" })?.revision;
  });
  expect(revision).toBe("7");
});
