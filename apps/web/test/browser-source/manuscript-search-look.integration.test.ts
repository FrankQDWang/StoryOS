import { afterEach, beforeAll, expect, it } from "vitest";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import { ManuscriptSearchPanel } from "../../src/manuscript-search.tsx";
import { withActEnvironment } from "./proposal-display-harness.ts";
import { CHAPTER, OWNER, PROJECT } from "./scenario.ts";

const BLOCK = "018f0000-0000-7001-8000-000000209211";
const TWENTY = "江上的雾一直没有散渡口的人都在等那条船";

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

/** Shows the search panel in the tree panel of a workspace, and gives the result rows of a search for `query`. */
async function searchRows(query: string, items: Record<string, unknown>[]) {
  const page = document.createElement("section");
  page.className = "workspace";
  page.style.height = "600px";
  page.innerHTML = '<aside class="tree-panel"></aside><section class="editor-panel"></section><aside></aside>';
  document.body.append(page);
  const root = createRoot(page.querySelector(".tree-panel")!);
  mounted = { root, page };
  const fetchImpl: typeof fetch = async () => new Response(JSON.stringify({
    schema_id: "storyos.query.manuscript-search.response.v1", completeness: "complete", items, lag: "0",
    projection_watermark: "1", source_snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000209212",
      project_scope: { owner_user_id: OWNER, project_id: PROJECT } },
  }), { status: 200, headers: { "content-type": "application/json" } });
  await withActEnvironment(async () => {
    await act(async () => {
      root.render(createElement(ManuscriptSearchPanel, { projectId: PROJECT, baseUrl: location.origin, fetchImpl,
        chapterTitles: new Map([[CHAPTER, "第一章"]]) }));
    });
  });
  const input = page.querySelector<HTMLInputElement>('input[name="manuscript-search-query"]')!;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, query);
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.form!.requestSubmit();
  await expect.poll(() => page.querySelectorAll("[data-search-text]").length).toBe(items.length);
  return [...page.querySelectorAll<HTMLElement>("[data-search-text]")];
}

const inside = (inner: DOMRect, outer: DOMRect) => inner.left >= outer.left && inner.right <= outer.right
  && inner.top >= outer.top && inner.bottom <= outer.bottom;

it("shows all the text of each search result line, with the match in the line and a cut sign only where the Server cut",
  async () => {
    const lines = await searchRows("星辰", [
      { chapter_id: CHAPTER, manuscript_block_id: BLOCK, start: "21", end: "23", before_text: TWENTY,
        before_truncated: true, after_text: TWENTY, after_truncated: false },
      { chapter_id: CHAPTER, manuscript_block_id: BLOCK, start: "0", end: "2", before_text: "",
        before_truncated: false, after_text: TWENTY, after_truncated: true },
    ]);

    // The panel is narrower than a line of 42 characters, so the line goes on to more rows of the panel.
    expect(lines.map((line) => ({ text: line.textContent, hidden: line.scrollWidth > line.clientWidth,
      markShown: inside(line.querySelector("mark")!.getBoundingClientRect(), line.getBoundingClientRect()),
      shown: inside(line.getBoundingClientRect(), line.closest("button")!.getBoundingClientRect()) }))).toEqual([
      { text: `…${TWENTY}星辰${TWENTY}`, hidden: false, markShown: true, shown: true },
      { text: `星辰${TWENTY}…`, hidden: false, markShown: true, shown: true },
    ]);
  });
