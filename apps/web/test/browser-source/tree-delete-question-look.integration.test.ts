import { afterEach, beforeAll, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { ManuscriptTree } from "../../src/manuscript-tree.tsx";
import { withActEnvironment } from "./proposal-display-harness.ts";
import { CHAPTER, PROJECT } from "./scenario.ts";

const VOLUME = "018f0000-0000-7001-8000-000000209501";

let mounted: { root: Root; page: HTMLElement } | undefined;

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

afterEach(async () => {
  if (mounted !== undefined) {
    const { root, page } = mounted;
    await withActEnvironment(async () => { await act(async () => { root.unmount(); }); });
    page.remove();
    mounted = undefined;
  }
});

/**
 * Shows the contents of a Volume `第一卷` with the Chapter `雨夜来客` in the tree panel of a workspace, with a height in
 * which the list just fits. The fake Server records and throws at each request: the delete question sends no request.
 */
async function showContents(unexpected: string[]) {
  const page = document.createElement("section");
  page.className = "workspace";
  page.style.height = "600px";
  page.innerHTML = '<aside class="tree-panel"></aside><section class="editor-panel"></section><aside></aside>';
  document.body.append(page);
  const root = createRoot(page.querySelector(".tree-panel")!);
  mounted = { root, page };
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    unexpected.push(request);
    throw new Error(`unexpected request: ${request}`);
  };
  const tree = { ...treeFixture, snapshot: { ...treeFixture.snapshot, snapshot_kind: "canonical" as const },
    volumes: [{ volume_id: VOLUME, title: "第一卷", order: "1",
    chapters: [{ chapter_id: CHAPTER, title: "雨夜来客", order: "1" }] }] };
  await withActEnvironment(async () => {
    await act(async () => {
      // The delete question sends nothing, so no change of the tree starts.
      const changes = { tree, shown: tree, newItem: undefined, waits: () => false, refuses: () => false,
        shows: () => ({ sent: () => {}, end: () => {} }), newRows: [], onCreated: () => () => {}, begin: () => undefined, renameChapter: () => false,
        take: () => false, readFailed: () => {} };
      root.render(createElement(ManuscriptTree, { projectId: PROJECT, tree, changes, baseUrl: location.origin, fetchImpl,
        cryptoImpl: crypto, onSelectChapter: () => {}, onChapterCreated: () => {}, onVolumeUpdated: () => {},
        onRemoveChapter: () => {}, onRemoveVolume: () => {} }));
    });
  });
  // The list just fits in the panel, so the line of the question makes it scroll. 8 px stay free below the list.
  const list = page.querySelector<HTMLElement>(".tree-panel nav > ul")!;
  const free = page.querySelector("nav")!.getBoundingClientRect().bottom - list.getBoundingClientRect().bottom - 8;
  page.style.height = `${600 - Math.floor(free)}px`;
  expect({ fits: list.scrollHeight <= list.clientHeight, free: Math.floor(page.querySelector("nav")!
    .getBoundingClientRect().bottom - list.getBoundingClientRect().bottom) }).toEqual({ fits: true, free: 8 });
  return page;
}

/** The width of the title, the count of its text lines, and its bottom edge. */
function measure(title: HTMLElement) {
  const text = document.createRange();
  text.selectNodeContents(title);
  return { width: title.getBoundingClientRect().width, lines: new Set([...text.getClientRects()]
    .map((line) => Math.round(line.top))).size, bottom: title.getBoundingClientRect().bottom };
}

const inside = (inner: DOMRect, outer: DOMRect) => inner.left >= outer.left && inner.right <= outer.right
  && inner.top >= outer.top && inner.bottom <= outer.bottom;

it.each([
  { kind: "chapter", row: "li[data-chapter-id]", title: "[data-chapter-title]", menu: "[data-chapter-menu]" },
  { kind: "volume", row: ".volume-row", title: "[data-volume-title]", menu: "[data-create-chapter-menu]" },
])("keeps the title of a $kind on its line and at its width while the delete question shows below it",
  async ({ kind, row, title, menu }) => {
    const unexpected: string[] = [];
    const page = await showContents(unexpected);
    const titleOf = () => page.querySelector<HTMLElement>(title)!;
    const before = measure(titleOf());
    expect(before.lines).toBe(1);

    await withActEnvironment(async () => {
      await act(async () => { page.querySelector<HTMLButtonElement>(menu)!.click(); });
      await act(async () => { document.querySelector<HTMLButtonElement>(`[data-delete-${kind}]`)!.click(); });
    });

    const shown = measure(titleOf());
    // Headless Chrome shows no scroll bar. With a classic scroll bar, as on Windows or Linux, the list keeps the width
    // of the title only when it reserves the space of the scroll bar before it scrolls.
    const list = page.querySelector<HTMLElement>(".tree-panel nav > ul")!;
    expect({ scrolls: list.scrollHeight > list.clientHeight, gutter: getComputedStyle(list).scrollbarGutter })
      .toEqual({ scrolls: true, gutter: "stable" });
    const rowBox = page.querySelector(row)!.getBoundingClientRect();
    const question = [`[data-confirm-delete-${kind}]`, `[data-cancel-delete-${kind}]`]
      .map((name) => page.querySelector(name)!.getBoundingClientRect());
    expect({ lines: shown.lines, width: shown.width, below: question.map((box) => box.top >= shown.bottom),
      inRow: question.map((box) => inside(box, rowBox)), unexpected })
      .toEqual({ lines: 1, width: before.width, below: [true, true], inRow: [true, true], unexpected: [] });
  });
