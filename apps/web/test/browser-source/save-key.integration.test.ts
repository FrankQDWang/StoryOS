import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { MAC } from "../../src/manuscript-tiptap-adapter.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, VOLUME, asksToStay, openWorkspace, saveTries, suggestBlockEdit, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { editInOtherTab } from "./other-page-lock.ts";
import { CHAPTER, PROJECT } from "./scenario.ts";

// ⌘S in the page (docs/design/ui-standards.md, "Manuscript", and issue 2637). `save-state-line.integration.test.ts` has the
// states of the line.
useArrivalWorkspace();

const save = () => userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector);
const click = async (selector: string) => {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector)!);
};
const open = () => openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true, assistance: true }); });
/** The selection and the focus of the page. */
const place = () => {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = getSelection()!;
  return { anchorNode, anchorOffset, focusNode, focusOffset, focus: document.activeElement };
};

it("sends the text that waits with no idle wait, shows 保存中 at once, and 已保存 when the save is applied", async () => {
  const workspace = await open();
  workspace.stopIdle();
  await workspace.typeAtEnd("甲");
  await expect.poll(workspace.idles).toBe(1);
  const before = { footer: workspace.footer(), saves: saveTries(workspace.server), place: place() };
  workspace.server.hold(AUTHOR_EDITS);
  await save();
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  const during = { footer: workspace.footer(), place: place() };
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(workspace.footer).toBe("已保存");

  expect({ before: [before.footer, before.saves], during, after: place(), body: workspace.shown().body,
    saves: saveTries(workspace.server) }).toEqual({ before: ["", 0], during: { footer: "保存中", place: before.place },
    after: before.place, body: "Base甲", saves: 1 });
  await expect.poll(workspace.footer, { timeout: 4_000 }).toBe("");
});

it("shows no 已保存 while a letter from after the press waits, and shows it when all text is saved", async () => {
  const workspace = await open();
  workspace.stopIdle();
  await workspace.typeAtEnd("甲");
  workspace.server.hold(AUTHOR_EDITS);
  await save();
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await applyTrustedInput({ operation: "insert_text", text: "乙" });
  await expect.poll(() => workspace.shown().body).toBe("Base甲乙");
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.server.answered.filter((name) => name === AUTHOR_EDITS).length).toBe(1);
  await frames(3);
  const during = workspace.footer();
  workspace.runIdle();
  await expect.poll(workspace.footer).toBe("已保存");

  expect([during, saveTries(workspace.server)]).toEqual(["保存中", 2]);
});

it("keeps an open composition at ⌘S, and shows 已保存 after its text is saved", async () => {
  const workspace = await open();
  await workspace.typeAtEnd("甲");
  await expect.poll(workspace.saveState).toBe("saved");
  await applyImeComposition({ text: "zhong", replacementStart: 5, replacementEnd: 5, selectionStart: 5, selectionEnd: 5 });
  await expect.poll(() => workspace.shown().body).toBe("Base甲zhong");
  const ends: Event[] = [];
  const ended = (event: Event) => { ends.push(event); };
  document.addEventListener("compositionend", ended, true);
  await save();
  await frames(3);
  const during = [workspace.footer(), workspace.shown().body, ends.length];
  document.removeEventListener("compositionend", ended, true);
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  await expect.poll(workspace.footer).toBe("已保存");

  expect([during, workspace.server.texts[CHAPTER]!.body]).toEqual([["保存中", "Base甲zhong", 0], "Base甲中"]);
});

// The editor part starts again when the Server has the new Chapter.
it("goes on with ⌘S in a new Chapter that the Server does not have yet", async () => {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, sessionBases: true, undoEdits: true, deleteChapter: true });
  });
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  workspace.server.hold(create);
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await expect.poll(() => element("form[data-create-chapter] input")).not.toBeNull();
  await userEvent.keyboard("New{Enter}");
  await expect.poll(() => workspace.server.isHeld(create)).toBe(true);
  await applyTrustedInput({ operation: "insert_text", text: "甲" });
  await expect.poll(() => workspace.shown().body).toBe("甲");
  await save();
  await frames(3);
  const during = workspace.footer();
  workspace.server.release(create);
  await expect.poll(workspace.footer).toBe("已保存");

  expect([during, workspace.server.texts[workspace.server.created.at(-1)!]?.body]).toEqual(["保存中", "甲"]);
});

/** Sends the key to the element with the focus. True when the browser would open its save dialog. */
const opensDialog = () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "s", code: "KeyS",
  bubbles: true, cancelable: true, [MAC ? "metaKey" : "ctrlKey"]: true }));
const PLACES: Record<string, () => Promise<unknown>> = {
  "the manuscript": () => userEvent.click(element("[data-manuscript-editor]")!),
  "a candidate": () => click(".block-proposal-text"),
  "the message field": () => click('textarea[name="assistant-message"]'),
  "a title field": async () => {
    await click(`[data-chapter-menu="${CHAPTER}"]`);
    await click("[data-begin-rename-chapter]");
  },
  "a menu": () => click("[data-manuscript-more]"),
  "a card": () => click("[data-export-entry]"),
};
it.each(Object.keys(PLACES))("opens no save dialog of the browser from %s, and keeps the focus there", async (name) => {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, sessionBases: true, assistance: true });
    suggestBlockEdit(server);
  });
  await PLACES[name]!();
  await frames(2);
  const before = place();
  const opens = opensDialog();
  await expect.poll(workspace.footer).toBe("已保存");

  expect({ opens, place: place(), focused: before.focus !== document.body }).toEqual({ opens: false, place: before, focused: true });
});

it("shows no 已保存 in a tab that does not edit, and opens no dialog", async () => {
  const close = await editInOtherTab(PROJECT);
  const workspace = await openWorkspace(() => {}, { editable: false });
  await expect.poll(() => element("[data-read-only-line]")).not.toBeNull();
  const opens = opensDialog();
  await frames(3);

  expect([opens, workspace.footer()]).toEqual([false, ""]);
  close();
});

// The letters of a Chapter that is not open are only in the store, so not all text is saved.
it("shows no 已保存 while letters from before the load wait for the open of their Chapter", async () => {
  const workspace = await open();
  workspace.stopIdle();
  await workspace.typeAtEnd("甲");
  await expect.poll(asksToStay).toBe(false);
  workspace.server.moveTo(CHAPTER_B);
  await workspace.reload();
  await workspace.opened("Chapter B");
  await expect.poll(workspace.saveState).toBe("saved");
  await save();
  await frames(3);

  expect([workspace.footer(), workspace.server.texts[CHAPTER]!.body]).toEqual(["", "Base"]);
});
