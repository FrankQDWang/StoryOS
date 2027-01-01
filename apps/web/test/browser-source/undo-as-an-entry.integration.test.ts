import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { searchManuscriptFor, showMatches } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, JUMP, P, SESSION_READ, SWITCH, UNDO, VOLUME, openProposals, searchMatch, suggestFromRun } from "./chapter-arrival-harness.ts";
import { movesChapter } from "./chapter-move.ts";
import { ONE, cards, click, useDecisionPage, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";
import { NEW, OLD, PART, READY, REMOVE, RENAME_B, RESTS, UNCHANGED, accepted, answers, body, buttons, count, decided, deletesC, eachFrame, end,
  heldUndo, letter, noCardOnce, opens, page, pressed, rename, rests, serverText, shortLimits, start, undo } from "./undo-decision-page.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// ADR 0164: an Author Undo is an entry of the queue of the page, so each later act goes after its result.
useDecisionPage();

const EXPORT = `POST ${P}/manuscript/exports`;
const MESSAGE = `POST ${P}/agent-runs`;
const title = ({ button }: Workspace) => withoutNumber(button(CHAPTER_B).textContent);

const withExport = (server: Server) => {
  suggestFromRun(server);
  server.acceptRuns = true;
  server.routes.set(EXPORT, () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "No." }, 404));
};

// The letter ends the state 正在撤销…, and the Undo of the rename still has no answer.
it.each<[string, (workspace: Workspace) => Promise<unknown>, string]>([
  ["导出", async () => {
    await click("[data-export-entry]");
    await click("[data-export-start]");
  }, EXPORT],
  ["a message", async () => {
    await click('textarea[name="assistant-message"]');
    await userEvent.keyboard("Help.{Enter}");
  }, MESSAGE],
  ["a click on another Chapter", ({ button }) => userEvent.click(button(CHAPTER_B)), SWITCH],
  ["a jump to a candidate in another Chapter", () => click(JUMP), SWITCH],
  ["a command of the tree", async () => {
    await movesChapter(CHAPTER_B, "before", CHAPTER);
  }, RENAME_B],
])("does %s after an Author Undo and the letter after it", async (_name, act, command) => {
  const workspace = await start(ONE, withExport);
  await rename();
  await expect.poll(() => answers(workspace, [RENAME_B]).length).toBe(1);
  await rests(workspace);
  // The Server took the rename back, and only its answer is late.
  workspace.server.holdAnswer(UNDO);
  await undo();
  await heldUndo(workspace);
  await end(2);
  await userEvent.keyboard("q");
  await expect.poll(() => body(workspace)).toBe(`${OLD}q`);
  const before = count(workspace, command);
  await act(workspace);
  await frames(10);
  expect([count(workspace, command) - before, title(workspace), workspace.shown().alert])
    .toEqual([0, "Chapter B", undefined]);
  workspace.server.release(UNDO);
  await expect.poll(() => count(workspace, command) - before).toBeGreaterThan(0);
  await expect.poll(() => [title(workspace), serverText(workspace)]).toEqual(["Chapter B", `${OLD}q`]);
});

/** The decision, and the page after it. */
const DECISIONS = {
  接受: { decide: accepted, text: NEW },
  拒绝: { decide: async (workspace: Workspace) => {
    await click("[data-proposal-reject]");
    await expect.poll(cards).toEqual([]);
    await rests(workspace);
  }, text: OLD },
};
const orders = (Object.keys(DECISIONS) as (keyof typeof DECISIONS)[]).flatMap((decision) => [[decision, true], [decision, false]] as const);

it.each(orders)("shows what the Server has after the Undo of %s with no answer at all: it applied is %s", async (decision, applied) => {
  const { decide, text } = DECISIONS[decision];
  const workspace = await start();
  const { server } = workspace;
  await decide(workspace);
  if (applied) server.lostUndo = 3;
  else server.refuse.add(UNDO);
  await undo();
  await expect.poll(() => server.undoKeys.length).toBe(3);
  if (applied) {
    await expect.poll(() => [...page(workspace), buttons()]).toEqual([OLD, PART, OLD, "saved", true, "", undefined, READY]);
  } else {
    await expect.poll(() => page(workspace)).toEqual([text, [], text, "saved", true, "", UNCHANGED]);
    // The next press is the same command.
    server.refuse.clear();
    await undo();
    await expect.poll(() => [...page(workspace), buttons()]).toEqual([OLD, PART, OLD, "saved", true, "", undefined, READY]);
  }
  expect(new Set(server.undoKeys).size).toBe(1);
  // The page goes on from the text of the Server.
  await end(2);
  await userEvent.keyboard("z");
  await expect.poll(() => [serverText(workspace), workspace.saveState()]).toEqual([`${OLD}z`, "saved"]);
});

it("goes on with the press behind an Undo that applied with no answer", async () => {
  const workspace = await start();
  await rename();
  await expect.poll(() => answers(workspace, [RENAME_B]).length).toBe(1);
  await accepted(workspace);
  workspace.server.lostUndo = 3;
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  await undo();
  workspace.server.release(UNDO);
  await expect.poll(() => title(workspace)).toBe("Chapter B");
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, PART));
  expect(new Set(workspace.server.undoKeys).size).toBe(2);
});

/** The commands of the tree, with the name of the request and the names of the Chapters after it. */
const COMMANDS: Record<string, [() => Promise<unknown>, string, readonly string[]]> = {
  "a delete": [deletesC, REMOVE, ["Chapter A", "Chapter B"]],
  "a rename": [() => rename(), RENAME_B, ["Chapter A", "Chapter B!", "Chapter C"]],
  "a new Chapter": [async () => {
    await click(`[data-chapter-menu="${CHAPTER_C}"]`);
    await click('[data-menu-row="after"]');
    await userEvent.keyboard("Chapter D{Enter}");
  }, `POST ${P}/volumes/${VOLUME}/chapters`, ["Chapter A", "Chapter B", "Chapter C", "Chapter D"]],
};
const titles = () => [...document.querySelectorAll("[data-chapter-title]")].map((item) => withoutNumber(item.textContent));

it.each(Object.keys(COMMANDS).flatMap((name) => [[name, "waits"], [name, "never answers"]] as const))(
  "does %s after a press that shows while the list read of the Undo before it %s", async (name, read) => {
    const [act, command, tree] = COMMANDS[name]!;
    const workspace = await decided(["accept", "accept"], "", (server) => { server.deleteChapter = true; });
    const { server } = workspace;
    const list = openProposals(CHAPTER);
    await pressed(workspace, 1);
    const from = server.answered.length;
    if (read === "waits") server.hold(list);
    else {
      shortLimits();
      let lists = 0;
      server.silent = (request) => request === list && (lists += 1) === 1;
    }
    server.release(UNDO);
    await expect.poll(() => [answers(workspace, [UNDO]).length, serverText(workspace)]).toEqual([1, NEW]);
    if (read === "waits") await expect.poll(() => server.isHeld(list)).toBe(true);
    await undo();
    await expect.poll(() => body(workspace)).toBe(OLD);
    await act();
    if (read === "waits") server.release(list);
    const names = [UNDO, command];
    await expect.poll(() => server.answered.slice(from).filter((request) => names.includes(request))).toEqual([UNDO, UNDO, command]);
    await expect.poll(() => [titles(), workspace.shown().alert, body(workspace), serverText(workspace)])
      .toEqual([tree, undefined, name === "a new Chapter" ? "" : OLD, OLD]);
  });

// The Server took the 接受 back, and no answer came. The acts go after the page opened again and read the tree.
const MOVED: Record<string, [act: (workspace: Workspace) => Promise<unknown>, command: string, seen: (workspace: Workspace) => unknown, unknown]> = {
  "a move": [async () => {
    await movesChapter(CHAPTER_B, "before", CHAPTER);
  }, RENAME_B, titles, ["Chapter B!", "Chapter A", "Chapter C"]],
  "a delete": [deletesC, REMOVE, titles, ["Chapter A", "Chapter B!"]],
  "导出": [async () => {
    await click("[data-export-entry]");
    await click("[data-export-start]");
  }, EXPORT, (workspace) => count(workspace, EXPORT) > 0, true],
  "a message": [async () => {
    await click('textarea[name="assistant-message"]');
    await userEvent.keyboard("Help.{Enter}");
  }, MESSAGE, (workspace) => count(workspace, MESSAGE) > 0, true],
  "a jump to a candidate": [() => click(JUMP), SWITCH, ({ ready }) => [ready().title, "arriving" in ready()],
    ["Chapter C", false]],
  "a click on another Chapter": [({ button }) => userEvent.click(button(CHAPTER_B)), SWITCH, ({ ready }) => [ready().title, "arriving" in ready()],
    ["Chapter B!", false]],
};
it.each(Object.keys(MOVED))("does %s after an Undo that applied with no answer", async (name) => {
  const [act, command, seen, expected] = MOVED[name]!;
  const workspace = await start(ONE, (server) => {
    withExport(server);
    server.deleteChapter = true;
  });
  const { server } = workspace;
  await rename();
  await expect.poll(() => answers(workspace, [RENAME_B]).length).toBe(1);
  await accepted(workspace);
  server.lostUndo = 3;
  server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  const texts = eachFrame(() => workspace.shown().title === "Chapter A" ? body(workspace) : OLD);
  await act(workspace);
  const [reopen, sent] = [`GET ${P}`, count(workspace, command)];
  server.hold(reopen);
  server.release(UNDO);
  await expect.poll(() => server.isHeld(reopen)).toBe(true);
  await frames(20);
  expect(count(workspace, command)).toBe(sent);
  server.release(reopen);
  await expect.poll(() => count(workspace, command)).toBeGreaterThan(sent);
  await expect.poll(() => seen(workspace)).toEqual(expected);
  await expect.poll(() => [workspace.shown().alert, serverText(workspace), workspace.saveState()]).toEqual([undefined, OLD, "saved"]);
  // The accepted text never shows again.
  expect([texts(), new Set(server.undoKeys).size]).toEqual([[OLD], 1]);
});

it("takes the earlier act back, and saves a letter, after an Undo that applied with no answer", async () => {
  const workspace = await start();
  const { server } = workspace;
  await rename();
  await expect.poll(() => answers(workspace, [RENAME_B]).length).toBe(1);
  await accepted(workspace);
  server.lostUndo = 3;
  await undo();
  await expect.poll(() => [...page(workspace), server.undoKeys.length]).toEqual([...RESTS(OLD, PART), 3]);
  await letter(workspace, "z");
  await undo();
  await expect.poll(() => page(workspace)).toEqual(RESTS(OLD, PART));
  await undo();
  await expect.poll(() => title(workspace)).toBe("Chapter B");
  expect([workspace.shown().alert, new Set(server.undoKeys).size]).toEqual([undefined, 2]);
});

it.each([["applied", false], ["did not apply", true]] as const)("reads the Server again after an Undo with no network, which %s", async (_name, stays) => {
  const workspace = await start();
  const { server } = workspace;
  await accepted(workspace);
  const away = ({ refuse }: Server) => { for (const name of [SESSION_READ, openProposals(CHAPTER)]) refuse.add(name); };
  away(server);
  if (stays) server.refuse.add(UNDO);
  else server.lostUndo = 9;
  const lists = count(workspace, openProposals(CHAPTER));
  await undo();
  await expect.poll(() => [body(workspace), workspace.shown().alert], { timeout: 5_000 }).toEqual([NEW, UNCHANGED]);
  // The page reads the list again by itself, and it fails too.
  await expect.poll(() => count(workspace, openProposals(CHAPTER))).toBe(lists + 1);
  await frames(5);
  server.lostUndo = 0;
  server.refuse.clear();
  dispatchEvent(new Event("online"));
  await expect.poll(() => page(workspace), { timeout: 5_000 }).toEqual(stays ? [NEW, [], NEW, "saved", true, "", UNCHANGED] : RESTS(OLD, PART));
});

it.each(["a click on another Chapter", "a click on a search result"])("keeps the sentence of an Undo that fails over %s", async (name) => {
  const searches = name.includes("search");
  const workspace = await start();
  await rename();
  await expect.poll(() => answers(workspace, [RENAME_B]).length).toBe(1);
  await rests(workspace);
  if (searches) {
    await click("[data-search-toggle]");
    await userEvent.keyboard("Beta");
    await expect.poll(() => document.querySelector("[data-search-each]")).not.toBeNull();
  }
  workspace.server.refuse.add(UNDO);
  workspace.server.hold(UNDO);
  await click("[data-manuscript-editor]");
  await undo();
  await heldUndo(workspace);
  if (searches) {
    await click('[data-search-query="Beta"] [data-search-each]');
    await click("[data-search-match]");
  } else await userEvent.click(workspace.button(CHAPTER_B));
  await frames(5);
  workspace.server.release(UNDO);
  await expect.poll(() => [workspace.ready().title, workspace.shown().alert]).toEqual(["Chapter B!", UNCHANGED]);
  await frames(10);
  expect(workspace.shown().alert).toBe(UNCHANGED);
});

it.each<[string, (workspace: Workspace) => Promise<unknown>, string]>([
  ["a click on another Chapter", ({ button }) => userEvent.click(button(CHAPTER_B)), SWITCH],
  ["a delete", deletesC, REMOVE],
])("stays in the Chapter at %s while the disk is full and has no place for a letter", async (_name, act, command) => {
  const workspace = await start(ONE, (server) => { server.deleteChapter = true; });
  const { server } = workspace;
  server.editConflict = "ownership_changed";
  server.hold(AUTHOR_EDITS);
  await end(2);
  await userEvent.keyboard("z");
  await expect.poll(() => server.isHeld(AUTHOR_EDITS)).toBe(true);
  const spies = (["add", "put"] as const).map((name) => vi.spyOn(IDBObjectStore.prototype, name)
    .mockImplementation(() => { throw new DOMException("The disk is full.", "QuotaExceededError"); }));
  // The Server refuses the letter, so its text is for 本地恢复内容 and no text of the Chapter waits.
  server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.saveState()).toBe("needs_attention");
  await act(workspace);
  await frames(20);
  expect([count(workspace, command), workspace.ready().title]).toEqual([0, "Chapter A"]);
  for (const spy of spies) spy.mockRestore();
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => document.querySelector("[data-local-recovery]")?.textContent).toContain("Thirdz");
});

it.each([["the contents", false], ["a search result at the end of an IME composition", true]] as const)(
  "switches at a click on %s from the Chapter that the Undo opens when a press that shows goes on and takes the open Chapter away", async (_name, isSearch) => {
  const workspace = await start(ONE, (server) => {
    Object.assign(server, { deleteChapter: true, search: [searchMatch(CHAPTER_C, BLOCK, 0, 5)] });
  });
  const { server } = workspace;
  // Chapter B is before Chapter A, so its delete opens Chapter A.
  await movesChapter(CHAPTER_B, "before", CHAPTER);
  await expect.poll(() => answers(workspace, [RENAME_B]).length).toBe(1);
  await opens(workspace, "Chapter B");
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await expect.poll(() => [workspace.ready().title, buttons()]).toEqual(["Chapter A", READY]);
  await rests(workspace);
  await click("[data-proposal-reject]");
  await expect.poll(cards).toEqual([]);
  await rests(workspace);
  noCardOnce(server);
  await pressed(workspace, 1);
  expect(cards()).toEqual(PART);
  const switches = server.switches.length;
  if (isSearch) {
    await searchManuscriptFor(workspace.root, "Gamma");
    const [match] = await showMatches(workspace.root);
    workspace.editor().dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
    match!.click();
    workspace.editor().dispatchEvent(new CompositionEvent("compositionend", { bubbles: true, data: "" }));
  } else await userEvent.click(workspace.button(CHAPTER_C));
  server.release(UNDO);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().alert]).toEqual(["Chapter C", false, undefined]);
  expect([titles(), server.switches.slice(switches)]).toEqual([["Chapter B", "Chapter A", "Chapter C"], [[CHAPTER_B, CHAPTER_C]]]);
  if (isSearch) await expect.poll(() => getSelection()!.toString()).toBe("Gamma");
});
