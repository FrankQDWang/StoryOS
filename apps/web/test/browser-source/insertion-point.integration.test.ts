import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import type { CreateAgentRunInput } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { searchManuscriptFor } from "../support/manuscript-search.ts";
import { AUTHOR_EDITS, CHAPTER_B, LOCATION, RUN, UNDO, openWorkspace, searchMatch, seedRun, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, click, suggest } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT } from "./scenario.ts";
import { named } from "./search-manuscript-page.ts";
import { authorCanSend } from "./send-control.ts";
import { SOURCE, chapterSource, settingsRoutes } from "./settings-card-sources.ts";

// The caret that an act of the author gave goes with each request (#2779).
useArrivalWorkspace();

type Page = Awaited<ReturnType<typeof openWorkspace>>;
const KEY = `last_places:${OWNER}:${PROJECT}`;
const SECOND = "018f0000-0000-7001-8000-000000277902";
const TEXTS = ["Rain fell.", "Wind rose."];
const start = async (setup: (server: Page["server"]) => void = () => {}) => {
  const page = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, sessionBases: true, assistance: true, acceptRuns: true });
    for (const id of [CHAPTER, CHAPTER_B]) {
      server.texts[id] = { ...server.texts[id]!, body: TEXTS.join("\n"),
        blocks: [BLOCK, SECOND].map((block, index) => ({ manuscript_block_id: block, text: TEXTS[index]! })) };
    }
    setup(server);
  });
  await page.opened("Chapter A");
  await frames(3);
  return page;
};
const paragraph = (page: Page, index: number) => page.editor().querySelectorAll<HTMLElement>(":scope > p")[index]!;
/** The author clicks into a paragraph, and the caret goes after its first `offset` characters. */
const goesTo = async (page: Page, index: number, offset: number) => {
  await userEvent.click(paragraph(page, index));
  await userEvent.keyboard(`{Home}{ArrowRight>${String(offset)}/}`);
};
const reloads = async (page: Page, change: () => void = () => {}) => {
  await page.reload(false, { between: async () => { change(); } });
  await page.opened("Chapter A");
  await frames(5);
};
const offsetShown = () => getSelection()!.anchorOffset;
/** The Insertion Point of the one request as the Block, the offset, and the Revision. */
async function sent(page: Page) {
  await expect.poll(() => page.server.runRequests.length).toBe(1);
  const input = page.server.runRequests[0]!.body.create_agent_run_input as CreateAgentRunInput;
  const { working_target: target, insertion_point: point } = input;
  const chapterId = target?.kind === "current_chapter" ? target.chapter_id : undefined;
  if (point === undefined) return { chapterId, point };
  const { base_authoritative_revision_id: revision, point: { manuscript_block_id: block, offset } } = point;
  return { chapterId, point: [block, offset], saved: revision === page.server.texts[page.server.currentChapter()]!.revision };
}
/** Sends a message from the composer. */
async function sends(page: Page) {
  await userEvent.click(document.querySelector('textarea[name="assistant-message"]')!);
  await userEvent.keyboard("问");
  await expect.poll(() => authorCanSend()).toBe(true);
  await userEvent.keyboard("{Enter}");
  return sent(page);
}
const none = (chapterId = CHAPTER) => ({ chapterId, point: undefined });
const at = (block: string, offset: number, chapterId = CHAPTER) => ({ chapterId, point: [block, offset], saved: true });

// A key that does not move the caret or change the text gives no caret.
it.each(["no key", "{Shift}", "{Meta>}c{/Meta}", "{Escape}", "{ArrowLeft}"])("sends no point for the caret that the page puts at the start of a Chapter, after %s", async (key) => {
  const page = await start();
  if (key !== "no key") await userEvent.keyboard(key);
  await frames(3);
  expect([document.activeElement === page.editor(), offsetShown()]).toEqual([true, 0]);
  expect(await sends(page)).toEqual(none());
});

it("sends and keeps no point after the shortcut of a reload in a Chapter with no place", async () => {
  const page = await start();
  // The browser of the tests does not load the page at ⌘R.
  page.editor().dispatchEvent(new KeyboardEvent("keydown", { key: "r", code: "KeyR", metaKey: true, bubbles: true, cancelable: true }));
  await reloads(page);
  expect(JSON.parse(localStorage.getItem(KEY)!)[CHAPTER].caret).toBe(undefined);
  expect(await sends(page)).toEqual(none());
});

it("sends the start when the author clicks there", async () => {
  const page = await start((server) => { server.firstLine = "flush"; });
  await userEvent.click(paragraph(page, 0), { position: { x: 1, y: 8 } });
  await frames(3);
  expect(await sends(page)).toEqual(at(BLOCK, 0));
});

it("sends the caret of a key, and of typed text in the saved Revision", async () => {
  const page = await start();
  await goesTo(page, 1, 4);
  await userEvent.keyboard("新");
  await expect.poll(() => page.server.texts[CHAPTER]!.body).toBe("Rain fell.\nWind新 rose.");
  expect(await sends(page)).toEqual(at(SECOND, 5));
});

it("sends the caret of the Revision with the letters when the author sends during their save", async () => {
  const page = await start();
  await goesTo(page, 1, 4);
  page.server.hold(AUTHOR_EDITS);
  await userEvent.keyboard("新");
  await expect.poll(() => page.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await userEvent.click(document.querySelector('textarea[name="assistant-message"]')!);
  await userEvent.keyboard("问{Enter}");
  await frames(5);
  expect(page.server.runRequests).toEqual([]);
  page.server.release(AUTHOR_EDITS);
  expect(await sent(page)).toEqual(at(SECOND, 5));
});

it("sends the last place that an act of the author gave, after a reload and after another Chapter", async () => {
  const page = await start();
  await goesTo(page, 1, 4);
  await reloads(page);
  await userEvent.click(page.button(CHAPTER_B));
  await page.opened("Chapter B");
  await userEvent.click(page.button(CHAPTER));
  await page.opened("Chapter A");
  await frames(5);
  expect(await sends(page)).toEqual(at(SECOND, 4));
});

it("sends no point for a Chapter with no place, after a place in another Chapter", async () => {
  const page = await start();
  await goesTo(page, 1, 4);
  await userEvent.click(page.button(CHAPTER_B));
  await page.opened("Chapter B");
  await frames(5);
  expect(await sends(page)).toEqual(none(CHAPTER_B));
});

it.each(["no act", "a key"])("shows a place of an earlier release, and sends it after %s in the text", async (act) => {
  const page = await start();
  await reloads(page, () => {
    localStorage.setItem(KEY, JSON.stringify({ [CHAPTER]: { caret: { owner: SECOND, offset: 4 } } }));
  });
  expect(offsetShown()).toBe(4);
  // A reload with no act keeps the earlier place as it was.
  await reloads(page);
  expect(offsetShown()).toBe(4);
  if (act === "a key") await userEvent.keyboard("{ArrowRight}");
  expect(await sends(page)).toEqual(act === "a key" ? at(SECOND, 5) : none());
});

it("sends no point when the paragraph of the last place left the text", async () => {
  const page = await start();
  await goesTo(page, 1, 4);
  await reloads(page, () => {
    page.server.texts[CHAPTER] = { ...page.server.texts[CHAPTER]!, body: TEXTS[0]!,
      revision: "018f0000-0000-7001-8000-000000277990", blocks: [{ manuscript_block_id: BLOCK, text: TEXTS[0]! }] };
  });
  expect(await sends(page)).toEqual(none());
});

it("sends the end of a search match that the author opened", async () => {
  const page = await start((server) => { server.search = [searchMatch(CHAPTER, SECOND, 5, 9)]; });
  await userEvent.click(page.button(CHAPTER_B));
  await page.opened("Chapter B");
  await click("[data-search-toggle]");
  await userEvent.keyboard("rose");
  await click("[data-search-each]");
  await click("[data-search-match]");
  await page.opened("Chapter A");
  await frames(5);
  expect(await sends(page)).toEqual(at(SECOND, 9));
});

// After a reload the page has no copy of the Chapter.
it.each([["in that Chapter", "a copy"], ["in that Chapter", "no copy"], ["after another Chapter and back", "a copy"],
  ["after another Chapter and back", "no copy"]])("gives no caret at a source link, and keeps the place of the author: %s, with %s", async (when, copy) => {
  const page = await start((server) => { settingsRoutes(server, [chapterSource(CHAPTER_B)]); });
  await userEvent.click(page.button(CHAPTER_B));
  await page.opened("Chapter B");
  await goesTo(page, 1, 4);
  await userEvent.click(page.button(CHAPTER));
  await page.opened("Chapter A");
  if (copy === "no copy") await reloads(page);
  await click("[data-project-settings-link]");
  await click('[data-settings-item="memory"]');
  await click(SOURCE);
  await page.opened("Chapter B");
  await frames(5);
  expect(offsetShown()).toBe(0);
  if (when === "in that Chapter") return expect(await sends(page)).toEqual(none(CHAPTER_B));
  await userEvent.click(page.button(CHAPTER));
  await page.opened("Chapter A");
  await userEvent.click(page.button(CHAPTER_B));
  await page.opened("Chapter B");
  await frames(5);
  expect(await sends(page)).toEqual(at(SECOND, 4, CHAPTER_B));
});

it("sends the end of the paragraph for the location of a change that the author opened", async () => {
  const page = await start((server) => {
    suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: SECOND }],
      source: { kind: "agent_run_decision", run_id: RUN, decision_id: "018f0000-0000-7001-8000-000000000473" } });
    seedRun(server, CHAPTER, [{ ...LOCATION, chapter_id: CHAPTER, manuscript_block_id: SECOND,
      outcome: { ...LOCATION.outcome, operation_id: FIRST_PART.operation_id } }]);
  });
  await expect.poll(() => document.querySelector(".block-proposal-text")).not.toBeNull();
  await click("[data-proposal-location]");
  await frames(5);
  expect(await sends(page)).toEqual(at(SECOND, TEXTS[1]!.length));
});

// The page puts the focus into the text when the button of the press has it.
it.each(["the text", "the message field"])("sends the place from before the press after 拒绝, with the focus in %s", async (focus) => {
  const page = await start((server) => { suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: BLOCK }] }); });
  await goesTo(page, 1, 4);
  if (focus === "the message field") await userEvent.click(document.querySelector('textarea[name="assistant-message"]')!);
  await click("[data-proposal-reject]");
  await expect.poll(() => [document.querySelector(".block-proposal-text"), page.saveState()]).toEqual([null, "saved"]);
  await frames(5);
  expect(await sends(page)).toEqual(at(SECOND, 4));
});

it("sends the change of an Author Undo from outside the text", async () => {
  const page = await start((server) => {
    suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: BLOCK }] });
    server.undoEdits = true;
  });
  await click("[data-proposal-accept]");
  await expect.poll(() => [document.querySelector(".block-proposal-text"), page.saveState()]).toEqual([null, "saved"]);
  (document.activeElement as HTMLElement).blur();
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => [paragraph(page, 0).textContent, page.saveState()]).toEqual([TEXTS[0], "saved"]);
  await frames(5);
  // The accepted text ends with the same full stop, so the change ends before it.
  expect(await sends(page)).toEqual(at(BLOCK, TEXTS[0]!.length - 1));
});

it("sends the change of an Author Undo whose text only the Server knows", async () => {
  const page = await start((server) => {
    server.undoEdits = true;
    server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, blocks: [{ manuscript_block_id: BLOCK, text: "河边有林舟。" }] };
    named("Base", "林舟来了", "河边有林舟。")(server);
  });
  await searchManuscriptFor(page.root, "林舟");
  await click("[data-replace-open]");
  await click("[data-replace-all]");
  await expect.poll(() => [page.server.texts[CHAPTER_B]!.body, page.saveState()]).toEqual(["河边有。", "saved"]);
  await userEvent.click(page.button(CHAPTER_B));
  await page.opened("Chapter B");
  page.server.hold(UNDO);
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => [page.footer(), page.server.isHeld(UNDO)]).toEqual(["正在撤销…", true]);
  page.server.release(UNDO);
  await expect.poll(() => [page.shown().body, page.shown().editable, page.saveState()]).toEqual(["河边有林舟。", true, "saved"]);
  await frames(5);
  expect(await sends(page)).toEqual(at(BLOCK, 5, CHAPTER_B));
});

it("sends the end of the paragraph for a caret in its candidate", async () => {
  const page = await start((server) => { suggest(server, ONE); });
  await expect.poll(() => document.querySelector(".block-proposal-text")).not.toBeNull();
  await userEvent.click(document.querySelector(".block-proposal-text")!);
  expect(await sends(page)).toEqual(at(BLOCK, TEXTS[0]!.length));
});

it("sends no point when the page moves its caret out of a paragraph that an accepted removal takes away", async () => {
  const page = await start((server) => {
    suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: BLOCK, operation_kind: "removal", candidate_text: "" }] });
  });
  await click("[data-proposal-accept]");
  await expect.poll(() => [page.shown().body, page.shown().editable, page.saveState()]).toEqual([TEXTS[1], true, "saved"]);
  await frames(5);
  expect(await sends(page)).toEqual(none());
});

it.each([["in it", 0, 0], ["in the next one", 1, 4]] as const)("keeps the caret of the author in the next editor after an accepted removal of a paragraph: %s", async (_name, index, offset) => {
  const page = await start((server) => {
    suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: BLOCK, operation_kind: "removal", candidate_text: "" }] });
    server.noSessionState = true;
  });
  await goesTo(page, index, 4);
  const before = page.editor();
  await click("[data-proposal-accept]");
  await expect.poll(() => [page.shown().body, page.editor() === before, page.shown().editable, page.saveState()]).toEqual([TEXTS[1], false, true, "saved"]);
  await frames(5);
  expect(await sends(page)).toEqual(at(SECOND, offset));
});

it.each(["a caret of the author", "no caret of the author"])("keeps %s in the next editor after 接受", async (kind) => {
  const page = await start((server) => {
    suggest(server, { ...ONE, operations: [{ ...FIRST_PART, manuscript_block_id: BLOCK }] });
    server.noSessionState = true;
  });
  const placed = kind === "a caret of the author";
  if (placed) await goesTo(page, 1, 4);
  const before = page.editor();
  await click("[data-proposal-accept]");
  await expect.poll(() => document.querySelector(".block-proposal-text")).toBeNull();
  await expect.poll(() => [page.editor() === before, page.shown().editable, page.saveState()]).toEqual([false, true, "saved"]);
  await frames(5);
  expect(await sends(page)).toEqual(placed ? at(SECOND, 4) : none());
});
