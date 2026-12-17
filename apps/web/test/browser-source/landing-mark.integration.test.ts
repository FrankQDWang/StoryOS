import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { BLOCK, CHAPTER } from "./scenario.ts";
import { openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";

useArrivalWorkspace();

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

const LINE = "江上的雾一直没有散，渡口的人都在等那条迟到的船。";

it("marks the target of a jump for 1.8 s, with no change of the document and no save", async () => {
  const texts = Array.from({ length: 20 }, (_, index) => `${index}${LINE.repeat(3)}`);
  const blocks = texts.map((text, index) => ({ text, manuscript_block_id: index === 0 ? BLOCK
    : `018f0000-0000-7001-8000-0000002321${(index + 0x40).toString(16)}` }));
  const workspace = await openWorkspace((server) => {
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: texts.join("\n"), blocks };
  });
  const before = { text: workspace.editor().textContent, saveState: workspace.saveState(),
    requests: workspace.server.requests.length };
  await userEvent.hover(document.querySelector(".paragraph-rail-lines")!);
  await userEvent.click(document.querySelectorAll("[data-paragraph-rail-card] button")[12]!);
  const marked = () => workspace.editor().children[12]!.classList.contains("landing-mark");
  const shown = marked();
  await expect.poll(marked, { timeout: 3_000 }).toBe(false);
  // A save sends a Challenge and an Author Edit, which are POST requests.
  expect({ shown, text: workspace.editor().textContent, saveState: workspace.saveState(),
    posts: workspace.server.requests.slice(before.requests).filter((request) => request.startsWith("POST")),
    unexpected: workspace.server.unexpected })
    .toEqual({ shown: true, text: before.text, saveState: before.saveState, posts: [], unexpected: [] });
});
