import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, P, UNDO, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";
import { withoutNumber } from "../support/chapter-name.ts";

// Issue 2609: an Author Undo that opens a Chapter puts the caret at the start of its text.
useArrivalWorkspace();

const EDITOR = "[data-manuscript-editor]";
const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
const click = async (selector: string) => {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector)!);
};
const chapters = () => [...document.querySelectorAll("[data-chapter-title]")].map((item) => withoutNumber(item.textContent?.trim()));
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
const inEditor = () => document.activeElement?.closest(EDITOR) != null;
const inText = () => element(EDITOR)!.contains(document.activeElement);

const deleteOpen = async () => {
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await expect.poll(chapters).not.toContain("Chapter C");
  await expect.poll(() => element("[aria-busy]")).toBeNull();
};
type Kind = "the only Chapter" | "one of three Chapters";
/** A Project with the open Chapter C, the only one or one of three. */
async function open(kind: Kind) {
  const workspace = await openWorkspace((server) => {
    if (kind === "the only Chapter") {
      Reflect.deleteProperty(server.texts, CHAPTER);
      Reflect.deleteProperty(server.texts, CHAPTER_B);
    }
    server.moveTo(CHAPTER_C);
    Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true });
    const scope = { project_scope: { owner_user_id: OWNER, project_id: PROJECT } };
    server.routes.set(`GET ${P}/assistance`, async () => jsonResponse({ ...assistanceFixture, ...scope }));
    server.routes.set(`GET ${P}/skills`, async () => jsonResponse({ ...skillsFixture, ...scope }));
  });
  return workspace;
}
const held = (workspace: Awaited<ReturnType<typeof open>>) => expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
/** Deletes the open Chapter, and holds the Undo of the delete. */
async function heldUndo(kind: Kind) {
  const workspace = await open(kind);
  await deleteOpen();
  if (kind === "one of three Chapters") {
    await expect.poll(workspace.shown).toMatchObject({ title: "Chapter B", editable: true });
    await userEvent.click(element(EDITOR)!);
  }
  workspace.server.hold(UNDO);
  await undo();
  await held(workspace);
  return workspace;
}
const opens = async (workspace: Awaited<ReturnType<typeof heldUndo>>) => {
  workspace.server.release(UNDO);
  await expect.poll(() => element(EDITOR)).not.toBeNull();
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter C", body: "Gamma", editable: true });
};
const KINDS = ["the only Chapter", "one of three Chapters"] as const;

it.each(KINDS)("takes the next letter at the start of the text after the Undo gives %s back", async (kind) => {
  const workspace = await heldUndo(kind);
  await opens(workspace);
  await expect.poll(inText).toBe(true);
  await userEvent.keyboard("a");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual(["aGamma", "saved"]);
});

it.each(KINDS)("leaves the caret in the message of the author when the Undo gives %s back", async (kind) => {
  const workspace = await heldUndo(kind);
  await click("textarea");
  await userEvent.keyboard("ask");
  await opens(workspace);
  await userEvent.keyboard("x");
  expect([inText(), workspace.shown().body, element<HTMLTextAreaElement>("textarea")!.value]).toEqual([false, "Gamma", "askx"]);
});

it.each(KINDS)("takes the next letter in the text when a button had the focus at the press, and the Undo gives %s back", async (kind) => {
  const workspace = await open(kind);
  await deleteOpen();
  if (kind === "one of three Chapters") await expect.poll(workspace.shown).toMatchObject({ title: "Chapter B", editable: true });
  workspace.server.hold(UNDO);
  element("[data-manuscript-more]")!.focus();
  await undo();
  await held(workspace);
  // One of three shows at the press, and the text gets the focus with it.
  expect([document.activeElement === element("[data-manuscript-more]"), inEditor()]).toEqual(kind === "the only Chapter" ? [true, false] : [false, true]);
  await opens(workspace);
  await userEvent.keyboard("a");
  await expect.poll(() => workspace.shown().body).toBe("aGamma");
});

it.each(KINDS)("takes the next letter in the text after the row 撤销 gives %s back", async (kind) => {
  const workspace = await open(kind);
  await deleteOpen();
  if (kind === "one of three Chapters") await expect.poll(workspace.shown).toMatchObject({ title: "Chapter B", editable: true });
  workspace.server.hold(UNDO);
  await click("[data-manuscript-more]");
  await click('[data-menu-row="undo"]');
  await held(workspace);
  if (kind === "one of three Chapters") await userEvent.keyboard("x");
  workspace.server.release(UNDO);
  const early = kind === "one of three Chapters" ? "x" : "";
  await expect.poll(() => element(EDITOR) && workspace.ready()).toMatchObject({ title: "Chapter C", body: `${early}Gamma`, editable: true });
  await userEvent.keyboard("a");
  await expect.poll(() => [workspace.shown().body, workspace.saveState()]).toEqual([`${early}aGamma`, "saved"]);
});

it.each(KINDS)("leaves the caret in the message when the author goes to it while a second press waits: %s", async (kind) => {
  const workspace = await open(kind);
  await deleteOpen();
  await click("[data-add-chapter]");
  await click("[data-create-volume-action]");
  await userEvent.keyboard("Later{Enter}");
  await expect.poll(() => [document.querySelectorAll("[data-volume-title]").length, element("[aria-busy]")]).toEqual([2, null]);
  if (kind === "one of three Chapters") {
    await expect.poll(workspace.shown).toMatchObject({ title: "Chapter B", editable: true });
    await userEvent.click(element(EDITOR)!);
  }
  workspace.server.hold(UNDO);
  await undo();
  await undo();
  await held(workspace);
  await click("textarea");
  await userEvent.keyboard("ask");
  await opens(workspace);
  await userEvent.keyboard("x");
  expect([inText(), workspace.shown().body, element<HTMLTextAreaElement>("textarea")!.value]).toEqual([false, "Gamma", "askx"]);
});

it("puts no letter of a search into the text when the Undo gives the only Chapter back", async () => {
  const workspace = await heldUndo("the only Chapter");
  await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
  await expect.poll(() => document.activeElement?.getAttribute("name")).toBe("manuscript-search-query");
  await userEvent.keyboard("q");
  await opens(workspace);
  await frames(5);
  await userEvent.keyboard("w");
  expect([inText(), workspace.shown().body]).toEqual([false, "Gamma"]);
});

it("keeps the unsent message with its Skill when the only Chapter goes, and when it comes back", async () => {
  const workspace = await open("the only Chapter");
  const typed = () => [element<HTMLTextAreaElement>("textarea")!.value,
    [...document.querySelectorAll("[data-remove-skill]")].length];
  await click("textarea");
  await userEvent.keyboard("$");
  await expect.poll(() => element("[data-skill-picker]")).not.toBeNull();
  await userEvent.keyboard("{Enter}ask");
  expect(typed()).toEqual(["ask", 1]);
  await deleteOpen();
  await expect.poll(typed).toEqual(["ask", 1]);
  await userEvent.click(element(".no-chapter-line")!);
  await undo();
  await expect.poll(() => element(EDITOR)).not.toBeNull();
  await expect.poll(workspace.shown).toMatchObject({ body: "Gamma", editable: true });
  await expect.poll(typed).toEqual(["ask", 1]);
});
