import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { REMOVED_CHAPTER_SENTENCE } from "../../src/local-recovery-panel.tsx";
import { CHAPTER_C, openProposals, openWorkspace, P, UNDO, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";
import { frameOfUndo, undo } from "./undo-decision-page.ts";

// ADR 0168: ⌘Z of a new Chapter, or of the delete of the open one, shows the Chapter that its result opens at the press.
useArrivalWorkspace();

type Page = Awaited<ReturnType<typeof openWorkspace>>;
const READ_A = `GET ${P}/chapters/${CHAPTER}`;
const TREE = `GET ${P}/manuscript/tree`;
const ALL = ["Chapter A", "Chapter B", "Chapter C"];
const click = async (selector: string) => {
  await expect.poll(() => document.querySelector(selector)).not.toBeNull();
  await userEvent.click(document.querySelector(selector)!);
};
const rows = () => [...document.querySelectorAll("[data-chapter-title]")].map((item) => item.textContent);
const undoing = () => document.body.textContent.includes("正在撤销");
const seen = (page: Page) => ({ title: page.shown().title, body: page.shown().body, editable: page.shown().editable, rows: rows(), undoing: undoing(),
  inText: document.activeElement === page.editor() });
const held = (page: Page, name: string) => expect.poll(() => page.server.isHeld(name)).toBe(true);
const saved = (page: Page, title: string, body: string, alert?: string) => expect.poll(() => ({ ...page.ready(), save: page.saveState() }),
  { timeout: 8_000 }).toEqual({ title, body, editable: true, alert, save: "saved" });
/** The caret goes after the first two letters of Chapter A. */
const goesTo = async (page: Page) => {
  await userEvent.click(page.editor().querySelector("p")!);
  await userEvent.keyboard("{Meta>}{ArrowLeft}{/Meta}{ArrowRight>2/}");
};
const start = async (prepare: (server: Page["server"]) => void = () => {}) => {
  const page = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, sessionBases: true, deleteChapter: true, undoEdits: true });
    prepare(server);
  });
  await expect.poll(page.fact).toBe("");
  await expect.poll(() => page.server.answered.includes(openProposals(CHAPTER))).toBe(true);
  await goesTo(page);
  return page;
};
const ends = async () => { await expect.poll(() => document.querySelector("[aria-busy]")).toBeNull(); };
/** The author makes a Chapter from Chapter A, and the page opens it. */
const creates = async (page: Page) => {
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await expect.poll(() => document.querySelector("form[data-create-chapter] input")).not.toBeNull();
  await userEvent.keyboard("New{Enter}");
  await saved(page, "New", "");
  await ends();
};
/** The author deletes the open Chapter A, and the page opens Chapter B. */
const deletes = async (page: Page) => {
  for (const row of [`[data-chapter-menu="${CHAPTER}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) await click(row);
  await saved(page, "Chapter B", "Beta");
  await ends();
};
const ACTS = { "a new Chapter": creates, "the delete of the open Chapter": deletes };
type Act = keyof typeof ACTS;
const NAMES: Act[] = ["a new Chapter", "the delete of the open Chapter"];
/** The Server refuses the next Undo. */
const refuses = (page: Page) => {
  Object.assign(page.server, { undo: true, undoAnswer: { ...undoFixture,
    project: { ...undoFixture.project, open: { kind: "current_chapter", current_chapter_id: page.server.currentChapter() } },
    effect: { kind: "unavailable", reason: "barrier" },
    receipt: { ...undoFixture.receipt, result: "refused", author_action_sequence: null, authoritative_revision_ids: [], authoritative_commit_ids: [] } } });
};
const sentence = () => document.querySelector('.editor-panel [role="alert"]')?.textContent;

it.each(NAMES)("shows Chapter A at the last place at the press of ⌘Z of %s, and saves a letter from before the answer", async (name) => {
  const page = await start();
  await ACTS[name](page);
  page.server.hold(UNDO);
  const atPress = await frameOfUndo(() => seen(page));
  await held(page, UNDO);
  await userEvent.keyboard("!");
  const typed = page.shown().body;
  const titles = new Set<string | undefined>();
  let watches = true;
  const watch = () => { if (watches) { titles.add(page.shown().title); requestAnimationFrame(watch); } };
  watch();
  page.server.release(UNDO);
  await saved(page, "Chapter A", "Ba!se");
  await userEvent.keyboard("?");
  await saved(page, "Chapter A", "Ba!?se");
  watches = false;
  expect({ atPress, typed, titles: [...titles], rows: rows(), stored: page.server.texts[CHAPTER]!.body, switches: page.server.switches.length })
    .toEqual({ atPress: { title: "Chapter A", body: "Base", editable: true, rows: ALL, undoing: false, inText: true }, typed: "Ba!se",
      titles: ["Chapter A"], rows: ALL, stored: "Ba!?se", switches: name === "a new Chapter" ? 1 : 0 });
});

it("shows the text of the open Chapter that its delete saved, and not the one of its open", async () => {
  const page = await start();
  await userEvent.keyboard("!");
  await deletes(page);
  page.server.hold(UNDO);
  const { title, body } = await frameOfUndo(() => seen(page));
  page.server.release(UNDO);
  await saved(page, "Chapter A", "Ba!se");
  expect({ title, body }).toEqual({ title: "Chapter A", body: "Ba!se" });
});

it("shows the new Chapter again with a sentence when the Server refuses the Undo and the author typed nothing", async () => {
  const page = await start();
  await creates(page);
  refuses(page);
  page.server.hold(UNDO);
  await undo();
  await held(page, UNDO);
  const during = seen(page).title;
  page.server.release(UNDO);
  await expect.poll(sentence).toBeDefined();
  await saved(page, "New", "", sentence());
  await frames(20);
  expect({ during, rows: rows(), title: page.shown().title, switches: page.server.switches.length }).toEqual({ during: "Chapter A", rows: [...ALL, "New"],
    title: "New", switches: 1 });
});

it("stays in Chapter A with a sentence when the Server refuses the Undo and the author typed in it", async () => {
  const page = await start();
  await creates(page);
  refuses(page);
  page.server.hold(UNDO);
  await undo();
  await held(page, UNDO);
  await userEvent.keyboard("!");
  page.server.release(UNDO);
  await expect.poll(sentence).toBeDefined();
  await saved(page, "Chapter A", "Ba!se", sentence());
  expect({ rows: rows(), stored: page.server.texts[CHAPTER]!.body, switches: page.server.switches.length }).toEqual({ rows: [...ALL, "New"],
    stored: "Ba!se", switches: 2 });
});

it.each([["no letter", ""], ["a letter", "!"]])("shows Chapter B again when the Server refuses the Undo of a delete, with %s in Chapter A", async (_name, letter) => {
  const page = await start();
  await deletes(page);
  refuses(page);
  page.server.hold(UNDO);
  await undo();
  await held(page, UNDO);
  if (letter !== "") await userEvent.keyboard(letter);
  page.server.release(UNDO);
  await expect.poll(sentence).toBeDefined();
  await saved(page, "Chapter B", "Beta", sentence());
  // The Server does not have the Chapter, so only the list can have the letter.
  await expect.poll(() => [...document.querySelectorAll("[data-local-recovery-text]")].map((item) => item.textContent.trim()))
    .toEqual(letter === "" ? [] : ["Ba!se"]);
  expect({ rows: rows(), reason: document.body.textContent.includes(REMOVED_CHAPTER_SENTENCE) }).toEqual({ rows: ["Chapter B", "Chapter C"],
    reason: letter !== "" });
});

it("goes on when the answer of the Undo is lost, and sends the Undo again", async () => {
  const page = await start((server) => { server.lostUndo = 1; });
  await creates(page);
  await undo();
  await userEvent.keyboard("!");
  await saved(page, "Chapter A", "Ba!se");
  expect({ rows: rows(), undos: page.server.undoKeys.length, keys: new Set(page.server.undoKeys).size }).toEqual({ rows: ALL, undos: 2, keys: 1 });
});

it("takes the act before the new Chapter back at a second ⌘Z before the answer", async () => {
  const page = await start();
  await userEvent.keyboard("!");
  await saved(page, "Chapter A", "Ba!se");
  await creates(page);
  page.server.hold(UNDO);
  await undo();
  await held(page, UNDO);
  await undo();
  await frames(3);
  const during = { title: page.shown().title, body: page.shown().body, undoing: undoing() };
  page.server.release(UNDO);
  await saved(page, "Chapter A", "Base");
  // The second press waits for its act, and the state line says so.
  expect({ during, rows: rows() }).toEqual({ during: { title: "Chapter A", body: "Ba!se", undoing: true }, rows: ALL });
});

it("takes a letter from before the answer back at ⌘Z, and leaves the new Chapter away", async () => {
  const page = await start();
  await creates(page);
  page.server.hold(UNDO);
  await undo();
  await held(page, UNDO);
  await userEvent.keyboard("!");
  await undo();
  const during = page.shown().body;
  page.server.release(UNDO);
  await saved(page, "Chapter A", "Base");
  expect({ during, rows: rows() }).toEqual({ during: "Base", rows: ALL });
});

it.each([["no letter", ""], ["a letter", "!"]])("opens a Chapter that the author clicks before the answer after it, with %s in Chapter A", async (_name, letter) => {
  const page = await start();
  await page.copy(CHAPTER_C);
  await creates(page);
  page.server.hold(UNDO);
  await undo();
  await held(page, UNDO);
  if (letter !== "") await userEvent.keyboard(letter);
  page.button(CHAPTER_C).click();
  await frames(5);
  const during = page.shown().title;
  page.server.release(UNDO);
  await saved(page, "Chapter C", "Gamma");
  expect({ during, stored: page.server.texts[CHAPTER]!.body }).toEqual({ during: "Chapter A", stored: `Ba${letter}se` });
});

it("shows an open suggestion of Chapter A only after its open, and takes no letter before it", async () => {
  const page = await start();
  await creates(page);
  page.server.lists[CHAPTER] = "018f0000-0000-7001-8000-000000000474";
  // The pointer on the row reads the list of Chapter A again after a change of the suggestions.
  page.server.activity.push({ event_id: "018f0000-0000-7001-8000-000000000481", event_kind: "agent_run_completed" } as never);
  await userEvent.keyboard("x");
  await saved(page, "New", "x");
  await undo();
  await saved(page, "New", "");
  page.server.hold(UNDO);
  await undo();
  await held(page, UNDO);
  await userEvent.keyboard("!");
  const during = { title: page.shown().title, body: page.shown().body, editable: page.shown().editable };
  page.server.release(UNDO);
  await expect.poll(() => page.ready().title).toBe("Chapter A");
  expect({ during, stored: page.server.texts[CHAPTER]!.body }).toEqual({ during: { title: "Chapter A", body: "Base", editable: false }, stored: "Base" });
});

it("keeps the letters on the page, and opens Chapter A later, when its open after the answer fails one time", async () => {
  const page = await start();
  await creates(page);
  page.server.hold(UNDO);
  await undo();
  await held(page, UNDO);
  await userEvent.keyboard("!");
  page.server.refuse.add(READ_A);
  const answered = page.server.answered.length;
  page.server.release(UNDO);
  await expect.poll(() => page.server.answered.slice(answered).includes(READ_A)).toBe(true);
  await frames(5);
  const during = { title: page.shown().title, body: page.shown().body };
  page.server.refuse.delete(READ_A);
  await saved(page, "Chapter A", "Ba!se");
  expect({ during, stored: page.server.texts[CHAPTER]!.body }).toEqual({ during: { title: "Chapter A", body: "Ba!se" }, stored: "Ba!se" });
});

it("reads the tree and the Chapter together after the answer", async () => {
  const page = await start();
  await creates(page);
  page.server.hold(UNDO);
  await undo();
  await held(page, UNDO);
  page.server.hold(TREE);
  page.server.release(UNDO);
  await held(page, TREE);
  await expect.poll(() => page.ready().title).toBe("Chapter A");
  await expect.poll(() => page.ready().arriving).toBeUndefined();
  page.server.release(TREE);
  await saved(page, "Chapter A", "Base");
  expect(rows()).toEqual(ALL);
});
