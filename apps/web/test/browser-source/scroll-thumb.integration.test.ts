import { expect, it } from "vitest";

import "../support/short-poll.ts";
import { openWorkspace } from "./chapter-arrival-harness.ts";
import { element, useDecisionPage } from "./decision-page.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";

useDecisionPage();

it("shows the scrollbar thumb of the manuscript while it scrolls, and hides it after the scroll", async () => {
  await openWorkspace((server) => {
    const blocks = Array.from({ length: 60 }, (_, index) => ({ text: "江上的雾一直没有散。",
      manuscript_block_id: index === 0 ? BLOCK : `018f0000-0000-7001-8000-0000002769${String(index).padStart(2, "0")}` }));
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map(({ text }) => text).join("\n") };
  });
  const panel = element(".editor-panel")!;
  const shown = () => panel.hasAttribute("data-scrolling");
  await expect.poll(shown).toBe(false);
  panel.scrollTop = 200;
  await expect.poll(shown).toBe(true);
  await expect.poll(shown, { timeout: 5_000 }).toBe(false);
});
