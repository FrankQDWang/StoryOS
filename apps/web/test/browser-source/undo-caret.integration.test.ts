import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import "../support/short-poll.ts";
import { CHAPTER_B, CHAPTER_C, UNDO, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2609: an Author Undo that opens a Chapter puts the caret at the start of its text.
useArrivalWorkspace();

const EDITOR = "[data-manuscript-editor]";
const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
const click = async (selector: string) => {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector)!);
};
const chapters = () => [...document.querySelectorAll("[data-chapter-title]")].map((item) => item.textContent?.trim());
const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
const inText = () => element(EDITOR)!.contains(document.activeElement);

/** Deletes the open Chapter C, the only one or one of three, and holds the Undo of the delete. */
async function heldUndo(kind: "the only Chapter" | "one of three Chapters") {
  const workspace = await openWorkspace((server) => {
    if (kind === "the only Chapter") {
      Reflect.deleteProperty(server.texts, CHAPTER);
      Reflect.deleteProperty(server.texts, CHAPTER_B);
    }
    server.moveTo(CHAPTER_C);
    Object.assign(server, { deleteChapter: true, undoEdits: true, acceptEdits: true });
  });
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
  await expect.poll(chapters).not.toContain("Chapter C");
  await expect.poll(() => element("[aria-busy]")).toBeNull();
  if (kind === "one of three Chapters") {
    await expect.poll(workspace.shown).toMatchObject({ title: "Chapter B", editable: true });
    await userEvent.click(element(EDITOR)!);
  }
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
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
