import { afterEach, beforeEach, expect, it } from "vitest";
import { page as browser, userEvent } from "vitest/browser";

import { font, textSize } from "../../src/appearance.ts";
import "../support/short-poll.ts";
import { openWorkspace, P } from "./chapter-arrival-harness.ts";
import { click, element, SCOPE, useDecisionPage } from "./decision-page.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

// docs/design/ui-standards.md, "The fonts and the text size": the manuscript after a change of the appearance (#2764).
useDecisionPage();
beforeEach(() => browser.viewport(1440, 860));
afterEach(() => {
  localStorage.clear();
  font.choose("song");
  textSize.choose("standard");
});

const LINE = "江上的雾一直没有散，渡口的人都在等那条迟到的船。";
const slide = async (of: string, key: string) => {
  element<HTMLInputElement>(`${of} input[type=range]`)!.focus();
  await userEvent.keyboard(key);
};
/** Another tab of this browser made the choice. */
const otherTabChooses = (key: string, value: string) => {
  localStorage.setItem(key, value);
  dispatchEvent(new StorageEvent("storage", { key }));
};

it("keeps the text at the top of the view after a new text size, from the card, the settings, and another tab", async () => {
  await openWorkspace((server) => {
    const blocks = Array.from({ length: 40 }, (_, index) => ({ text: LINE.repeat(4),
      manuscript_block_id: index === 0 ? BLOCK : `018f0000-0000-7001-8000-0000002764${String(index).padStart(2, "0")}` }));
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map(({ text }) => text).join("\n") };
    // The reads of the settings card.
    for (const [path, schema, body] of [["instruction", "project-instruction", { instruction: null }],
      ["memory-entries", "memory-entries", { entries: [] }]] as const) {
      server.routes.set(`GET ${P}/${path}`, () => jsonResponse({ schema_id: `storyos.query.${schema}.response.v1`,
        correlation_id: "018f0000-0000-7001-8000-000000276401", project_scope: SCOPE, ...body }));
    }
  });
  const panel = element(".editor-panel")!;
  const paragraph = element("[data-manuscript-editor]")!.querySelectorAll(":scope > p")[20]!;
  const line = document.createRange();
  line.setStart(paragraph.firstChild!, 60);
  line.setEnd(paragraph.firstChild!, 61);
  const top = () => line.getBoundingClientRect().top - panel.getBoundingClientRect().top;
  panel.scrollTop += top();
  const before = top();
  const inPlace = () => Math.abs(top() - before) <= Number.parseFloat(getComputedStyle(paragraph).lineHeight);
  const places = [];
  await click("[data-look-switch]");
  await slide(".look-switch", "{End}");
  places.push([textSize.now(), inPlace()]);
  await click("[data-project-settings-link]");
  await click('[data-settings-item="appearance"]');
  await slide(".settings-section", "{Home}");
  places.push([textSize.now(), inPlace()]);
  otherTabChooses("text-size", "larger");
  places.push([textSize.now(), inPlace()]);
  expect(places).toEqual([["largest", true], ["smallest", true], ["larger", true]]);
});

it("gives the field of the Chapter title the height of its title in each font of the computer and after a new text size", async () => {
  await openWorkspace((server) => { server.acceptEdits = true; });
  await userEvent.click(element(".chapter-title h2 > button")!);
  const field = () => element<HTMLTextAreaElement>(".chapter-title textarea")!;
  await userEvent.fill(field(), LINE.repeat(3));
  const fits = () => [field().clientHeight === element(".chapter-title h2")!.clientHeight, field().scrollHeight <= field().clientHeight];
  for (const each of ["song", "fangsong", "kai", "hei"]) {
    otherTabChooses("font", each);
    expect([each, fits()]).toEqual([each, [true, true]]);
  }
  otherTabChooses("text-size", "largest");
  expect(fits()).toEqual([true, true]);
});

it("takes the last edit of the manuscript back by ⌘Z after an arrow key on the track of the text size", async () => {
  const { shown } = await openWorkspace((server) => { server.acceptEdits = true; });
  const before = shown().body;
  await userEvent.click(element("[data-manuscript-editor] > p")!);
  await userEvent.keyboard("xy");
  const typed = shown().body;
  await click("[data-look-switch]");
  await slide(".look-switch", "{ArrowRight}");
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => shown().body).toBe(before);
  expect([typed === before, textSize.now()]).toEqual([false, "larger"]);
});
