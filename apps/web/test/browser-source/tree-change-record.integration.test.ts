import { afterEach, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import type { GetManuscriptTreeResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { type TreeChangeEnd, type TreeChanges, useTreeChanges } from "../../src/tree-change.ts";
import { withActEnvironment } from "./proposal-display-harness.ts";

// The record of one unconfirmed change of the tree: which tree read changes the shown tree, and how each end ends the
// record (ADR 0123, #2294).

const tree = (title: string, revision: string): GetManuscriptTreeResponse => ({
  ...treeFixture, snapshot: { ...treeFixture.snapshot, snapshot_kind: "canonical" }, tree_revision: revision,
  volumes: [{ volume_id: "V", title, order: "1", chapters: [{ chapter_id: "c", title, order: "1" }] }],
});

let root: Root | undefined;
afterEach(async () => {
  await withActEnvironment(async () => { await act(async () => { root?.unmount(); }); });
  root = undefined;
});

/** Shows the hook with the tree read `read`. Each tree read starts with `start` and arrives with `arrive`. */
async function record() {
  const reads = { current: 0 };
  const view: { changes?: TreeChanges } = {};
  let read = tree("Old", "1");
  function Probe() { view.changes = useTreeChanges(read, reads); return null; }
  root = createRoot(document.createElement("div"));
  const step = (run: () => void) => withActEnvironment(async () => { await act(async () => { run(); }); });
  await step(() => root!.render(createElement(Probe)));
  const changes = () => view.changes!;
  return {
    changes,
    title: () => changes().shown?.volumes[0]?.chapters[0]?.title,
    /** The Volume title, which the change does not change: it shows the tree read of the change. */
    base: () => changes().shown?.volumes[0]?.title,
    start: () => { reads.current += 1; return reads.current; },
    arrive: (sequence: number, title: string) => step(() => {
      read = tree(title, String(sequence + 1));
      root!.render(createElement(Probe));
      changes().arrived(sequence, read);
    }),
    fail: (sequence: number) => step(() => changes().readFailed(sequence)),
    begin: async () => {
      let end: TreeChangeEnd | undefined;
      await step(() => { end = changes().begin({ kind: "rename", item: "chapter", id: "c", title: "New" }); });
      return end!;
    },
    end: (run: () => void) => step(run),
  };
}

type Page = Awaited<ReturnType<typeof record>>;

it("applies the change to a tree read that started before the click and arrives after it", async () => {
  const page = await record();
  const early = page.start();
  await page.begin();
  await page.arrive(early, "Other");
  expect([page.base(), page.title(), page.changes().waits()]).toEqual(["Other", "New", true]);
});

it("shows no row of a tree read that started after the click until the end, and shows it after a failure", async () => {
  const page = await record();
  const change = await page.begin();
  const late = page.start();
  await page.arrive(late, "Other");
  expect([page.base(), page.title()]).toEqual(["Old", "New"]);
  await page.end(() => change.end());
  expect([page.base(), page.title(), page.changes().waits()]).toEqual(["Other", "Other", false]);
});

it("ends the record with the first tree read that started after the applied answer", async () => {
  const page = await record();
  const change = await page.begin();
  const before = page.start();
  await page.end(() => change.applied());
  await page.arrive(before, "Old");
  expect([page.title(), page.changes().waits()]).toEqual(["New", true]);
  const after = page.start();
  await page.arrive(after, "Server");
  expect([page.title(), page.changes().waits()]).toEqual(["Server", false]);
});

it.each([
  { name: "a failed tree read after the answer", end: async (page: Page, change: TreeChangeEnd) => {
    await page.end(() => change.applied());
    await page.fail(page.start());
  } },
  { name: "an end after the answer, with no tree read", end: (page: Page, change: TreeChangeEnd) =>
    page.end(() => { change.applied(); change.end(); }) },
])("lets the next change go after $name, and shows the change until the next tree read", async ({ end }) => {
  const page = await record();
  const change = await page.begin();
  await end(page, change);
  expect([page.title(), page.changes().waits()]).toEqual(["New", false]);
  await page.arrive(page.start(), "Server");
  expect(page.title()).toBe("Server");
});

it("refuses a second change while one waits, and a step after the end changes nothing", async () => {
  const page = await record();
  const change = await page.begin();
  expect(await page.begin()).toBeUndefined();
  await page.end(() => { change.end(); change.applied(); change.end(); });
  expect([page.title(), page.changes().waits()]).toEqual(["Old", false]);
  expect(await page.begin()).toBeDefined();
});
