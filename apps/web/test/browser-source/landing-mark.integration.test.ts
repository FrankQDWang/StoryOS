import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { BLOCK, CHAPTER } from "./scenario.ts";
import { openWorkspace, searchMatch, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { openSearch, typeSearch } from "../support/manuscript-search.ts";
import { BLOCK_IDS, blocks, candidateOf, showEditor, unmountEditor } from "./manuscript-editor-harness.ts";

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
    server.search = [searchMatch(CHAPTER, blocks[12]!.manuscript_block_id, 2, 4)];
  });
  workspace.holdPauses();
  typeSearch(await openSearch(workspace.root), "江上");
  workspace.pause();
  await expect.poll(() => document.querySelector("[data-search-outcome]")).not.toBeNull();
  const before = { text: workspace.editor().textContent, saveState: workspace.saveState(),
    requests: workspace.server.requests.length };
  await userEvent.keyboard("{Enter}{Enter}");
  const marked = () => workspace.editor().children[12]!.classList.contains("landing-mark");
  await expect.poll(marked).toBe(true);
  await expect.poll(marked, { timeout: 3_000 }).toBe(false);
  // A save sends an Author Edit, which is a POST request.
  expect({ text: workspace.editor().textContent, saveState: workspace.saveState(),
    posts: workspace.server.requests.slice(before.requests).filter((request) => request.startsWith("POST")),
    unexpected: workspace.server.unexpected })
    .toEqual({ text: before.text, saveState: before.saveState, posts: [], unexpected: [] });
});

it("marks the candidate of each jump one time, on its text, and not again after a moment with no input", async () => {
  const OTHER = "018f0000-0000-7001-8000-0000002343b2";
  const first = candidateOf(BLOCK_IDS[0]!, "新的第一段");
  const second = { ...candidateOf(BLOCK_IDS[1]!, "新的第二段"), proposalId: OTHER, operationId: OTHER, revisionId: OTHER };
  const view = await showEditor(blocks("第一段", "第二段"), { proposals: [first, second] });
  const jump = { chapterId: CHAPTER, proposalId: first.proposalId, operationId: first.operationId,
    blockId: first.blockId };
  // Each new mark, as the candidate and the name of its animation.
  const marks: string[] = [];
  const watch = new MutationObserver(() => {
    const now = [...view.editor.querySelectorAll<HTMLElement>(".landing-mark")].map((element) =>
      `${element.dataset.proposalId ?? element.tagName} ${element.classList.contains("landing-mark-0") ? 0 : 1}`).join();
    if (now !== "" && now !== marks.at(-1)) marks.push(now);
  });
  watch.observe(view.editor, { subtree: true, attributes: true, attributeFilter: ["class"], childList: true });
  const ground = Object.assign(document.createElement("i"), { style: "background: var(--mark)" });
  document.body.append(ground);
  const mark = getComputedStyle(ground).backgroundColor;
  ground.remove();

  await view.render({ focusProposal: jump });
  const card = view.editor.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${first.proposalId}"]`)!;
  const text = card.querySelector<HTMLElement>(".block-proposal-text")!;
  // The colour at the start of the fade.
  for (const animation of text.getAnimations()) { animation.pause(); animation.currentTime = 0; }
  const start = { text: getComputedStyle(text).backgroundColor, card: card.getAnimations().length };
  for (const animation of text.getAnimations()) animation.play();
  await view.render({ editable: false, focusProposal: jump });
  await view.render({ focusProposal: jump });
  // A second click on the same link is a new jump.
  await view.render({ focusProposal: { ...jump } });
  watch.disconnect();
  await unmountEditor();

  expect({ start, marks }).toEqual({ start: { text: mark, card: 0 },
    marks: [`${first.proposalId} 1`, `${first.proposalId} 0`] });
});

// #2354: a second jump to the same candidate whose focus the editor cannot take shows nothing: no landing mark and no
// focused look. The jump that landed kept its mark.
it("shows no mark and no focused look for a second jump to the same candidate when the page moved the focus", async () => {
  // The display gives the candidate of the jump its focused look.
  const first = { ...candidateOf(BLOCK_IDS[0]!, "新的第一段"), focused: true };
  const view = await showEditor(blocks("第一段", "第二段"), { proposals: [first] });
  const jump = { chapterId: CHAPTER, proposalId: first.proposalId, operationId: first.operationId,
    blockId: first.blockId };
  const card = () => view.editor.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${first.proposalId}"]`)!;
  const marks: string[] = [];
  const watch = new MutationObserver(() => {
    for (const element of view.editor.querySelectorAll<HTMLElement>(".landing-mark")) {
      const name = `${element.dataset.proposalId ?? element.tagName} ${element.classList.contains("landing-mark-0") ? 0 : 1}`;
      if (name !== marks.at(-1)) marks.push(name);
    }
  });
  watch.observe(view.editor, { subtree: true, attributes: true, attributeFilter: ["class"], childList: true });

  await view.render({ focusProposal: jump });
  const landed = { focused: card().dataset.proposalFocused, editor: view.editor.contains(document.activeElement) };
  const other = document.createElement("input");
  document.body.append(other);
  other.focus();
  await view.render({ focusProposal: { ...jump } });
  const second = { focused: card().dataset.proposalFocused, other: document.activeElement === other };
  watch.disconnect();
  other.remove();
  await unmountEditor();

  expect({ landed, second, marks }).toEqual({ landed: { focused: "true", editor: true },
    second: { focused: "false", other: true }, marks: [`${first.proposalId} 1`] });
});
