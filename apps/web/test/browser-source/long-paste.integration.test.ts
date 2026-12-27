import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { AUTHOR_EDIT_MAX_WIRE_BODY_BYTES, CHAPTER_STORED_MAX_BYTES, chapterBound }
  from "../../src/author-edit-limit.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import { AUTHOR_EDITS, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";

// A paste of more lines than the old limit of 240 primitives is one Author Edit, and an edit that one Author Edit
// cannot have is refused with a sentence (ADR 0136, #2385).

useArrivalWorkspace();

// The controlled clock gives each input its time, so the batches do not depend on the speed of the host.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2026-08-15T08:00:00.000Z"));
});
afterEach(() => { vi.useRealTimers(); });

/** The wait for the state of a large edit: a slow host takes more than the default of 1 s. */
const LARGE = { timeout: 60_000 };

const TOO_LARGE = "这次改动太大，没有执行。请分几次进行，一次最多 2,000 段或约 20 万字。";
const FULL_CHAPTER = "这一章已经太长，这次改动没有执行。请把一部分内容放到新的一章。";

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

/** The text of `count` lines. */
const texts = (count: number, line = (index: number) => `第${index + 1}行`) =>
  Array.from({ length: count }, (_, index) => line(index));
/**
 * `count` lines, each after a line break, so that each makes a new paragraph after the text of the paragraph: one
 * replacement and `count` splits.
 */
const lines = (count: number, line?: (index: number) => string) =>
  texts(count, line).map((text) => `\n${text}`).join("");

/** Pastes or drops `text` as plain text at the end of the editor, as the author does. */
async function putAtEnd(workspace: Workspace, kind: "paste" | "drop", text: string) {
  const editor = workspace.editor();
  focusManuscriptEnd(editor, window);
  document.dispatchEvent(new Event("selectionchange"));
  await new Promise(requestAnimationFrame);
  const data = new DataTransfer();
  data.setData("text/plain", text);
  const box = editor.querySelector(":scope > p:last-of-type")!.getBoundingClientRect();
  await act(async () => {
    editor.dispatchEvent(kind === "paste"
      ? new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true })
      : new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true,
        clientX: box.right - 2, clientY: box.top + box.height / 2 }));
  });
}

/** The page: the save state, the failure of the editor, the alert, and the paragraphs. */
const page = (workspace: Workspace) => {
  const paragraphs = [...workspace.editor().querySelectorAll(":scope > p")].map((block) => block.textContent);
  return { line: workspace.footer(), failure: workspace.failure(), alert: workspace.shown().alert,
    editable: workspace.shown().editable, paragraphs };
};

/** The primitives of each Author Edit request, by kind. */
const sent = (workspace: Workspace) => workspace.server.editRequests.map((request) =>
  (request.author_edit_units as { normalized_primitives: { kind: string }[] }[]).map((unit) =>
    [...unit.normalized_primitives.reduce((counts, { kind }) => counts.set(kind, (counts.get(kind) ?? 0) + 1),
      new Map<string, number>())]));

it.each([["paste", 1000], ["drop", 1000], ["paste", 1999]] as const)("saves a %s of %i lines as one Author Edit, and "
  + "shows it after a reload", async (kind, count) => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  const before = page(workspace);
  await putAtEnd(workspace, kind, lines(count));
  await expect.poll(() => workspace.server.editRequests.length, LARGE).toBe(1);
  await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  const saved = { ...before, paragraphs: [...before.paragraphs, ...texts(count)] };
  expect({ page: page(workspace), sent: sent(workspace) }).toEqual({ page: saved,
    sent: [[[["replace_block_selection", 1], ["split_block", count]]]] });
  await workspace.reload();
  await expect.poll(() => page(workspace).paragraphs.length, LARGE).toBe(count + 1);
  expect(page(workspace)).toEqual(saved);
});

it.each([
  ["2,001 primitives", lines(2000)],
  // The text of the Chapter stays below the size limit, but its request with the splits is above it.
  ["a request above the size limit", lines(1000, () => "字".repeat(320))],
])("refuses a paste of %s with the sentence, and the next letter removes the sentence", async (_name, text) => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  const before = page(workspace);
  expect(new TextEncoder().encode(`${before.paragraphs.join("\n")}${text}`).byteLength)
    .toBeLessThan(AUTHOR_EDIT_MAX_WIRE_BODY_BYTES);
  await putAtEnd(workspace, "paste", text);
  await expect.poll(() => page(workspace).alert, LARGE).toBe(TOO_LARGE);
  expect({ page: page(workspace), sent: sent(workspace) })
    .toEqual({ page: { ...before, alert: TOO_LARGE }, sent: [] });
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await expect.poll(() => workspace.server.editRequests.length).toBe(1);
  await expect.poll(() => workspace.saveState()).toBe("saved");
  expect(page(workspace)).toEqual({ ...before,
    paragraphs: [...before.paragraphs.slice(0, -1), `${before.paragraphs.at(-1)}!`] });
});

it("saves a delete of a selection over 300 paragraphs as one Author Edit", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await putAtEnd(workspace, "paste", lines(300));
  await expect.poll(() => workspace.server.editRequests.length, LARGE).toBe(1);
  await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  await applyTrustedInput({ operation: "select_all" });
  await applyTrustedInput({ operation: "backspace" });
  await expect.poll(() => workspace.server.editRequests.length, LARGE).toBe(2);
  await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  expect({ page: page(workspace), sent: sent(workspace)[1] }).toEqual({
    page: { line: "", failure: "", alert: undefined, editable: true, paragraphs: [""] },
    sent: [[["join_blocks", 300], ["replace_block_selection", 1]]] });
});

// #2382: a letter over a selection of two paragraphs is a join, so it is its own Author Undo step. The letters after it
// share one step with each other, also when the request of the join is still in flight.
it.each([{ inFlight: false }, { inFlight: true }])("puts the letters after a letter over two paragraphs in one Undo "
  + "step of their own, with a request in flight $inFlight", async ({ inFlight }) => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await putAtEnd(workspace, "paste", "\n二三");
  await expect.poll(() => workspace.saveState()).toBe("saved");
  workspace.stopIdle();
  if (inFlight) workspace.server.holdAnswer(AUTHOR_EDITS);
  const editor = workspace.editor();
  const text = (index: number) => editor.querySelectorAll(":scope > p")[index]!.firstChild!;
  getSelection()!.setBaseAndExtent(text(0), 2, text(1), 1);
  document.dispatchEvent(new Event("selectionchange"));
  await new Promise(requestAnimationFrame);
  await applyTrustedInput({ operation: "insert_text", text: "a" });
  await expect.poll(() => workspace.server.editRequests.length).toBe(2);
  if (!inFlight) await expect.poll(() => workspace.saveState()).toBe("saved");
  for (const letter of ["b", "c", "d"]) await applyTrustedInput({ operation: "insert_text", text: letter });
  if (inFlight) workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => workspace.runIdle() || workspace.server.editRequests.length).toBe(3);
  await expect.poll(() => workspace.saveState()).toBe("saved");
  const steps = workspace.server.editRequests.slice(1).map((request) => ({ group: request.undo_group_id,
    units: (request.author_edit_units as { normalized_primitives: { kind: string; text?: string }[] }[]).map((unit) =>
      unit.normalized_primitives.map((primitive) => primitive.text ?? primitive.kind).join("+")) }));
  expect({ paragraphs: page(workspace).paragraphs, steps: steps.map((step) => step.units),
    groups: new Set(steps.map((step) => step.group)).size }).toEqual({ paragraphs: ["Baabcd三"],
    steps: [["join_blocks+a"], ["bcd"]], groups: 2 });
});

// #2389: two pastes, each below the size limit of one Author Edit, make a Chapter of about 1.2 MB. The second one
// changes nothing, the sentence of a full Chapter shows, and the editor stays in use. The next letter removes the
// sentence and saves.
it("refuses a paste that makes the Chapter larger than the store holds", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  const half = lines(1000, () => "字".repeat(200));
  await putAtEnd(workspace, "paste", half);
  await expect.poll(() => workspace.server.editRequests.length, LARGE).toBe(1);
  await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  const before = page(workspace);
  await putAtEnd(workspace, "paste", half);
  await expect.poll(() => page(workspace).alert, LARGE).toBe(FULL_CHAPTER);
  const after = page(workspace);
  expect({ failure: after.failure, line: after.line, editable: after.editable,
    count: after.paragraphs.length, sent: workspace.server.editRequests.length })
    .toEqual({ failure: before.failure, line: before.line, editable: true, count: before.paragraphs.length, sent: 1 });
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await expect.poll(() => workspace.server.editRequests.length, LARGE).toBe(2);
  await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  expect({ alert: page(workspace).alert, last: page(workspace).paragraphs.at(-1) })
    .toEqual({ alert: undefined, last: `${before.paragraphs.at(-1)}!` });
});

// #2389: two typed inputs whose request is above the size limit together go as two Author Edits. The second one waits
// until the Server answered the first one, and then it is its own Undo step: an Undo compensates the second, and the
// next Undo the first.
it("saves two inputs above the size limit together as two Author Edits, and two Undos compensate them in turn",
  async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; server.undoEdits = true; });
  // 510,000 letters: one request is about 543 KB, two are above 1 MiB, and the Chapter with both is below 1 MiB.
  const part = "a".repeat(510_000);
  workspace.stopIdle();
  focusManuscriptEnd(workspace.editor(), window);
  await applyTrustedInput({ operation: "insert_text", text: part });
  await applyTrustedInput({ operation: "insert_text", text: part });
  await expect.poll(() => workspace.runIdle() || workspace.server.editRequests.length, LARGE).toBe(2);
  await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  const requests = workspace.server.editRequests.map((request) => ({ group: request.undo_group_id,
    texts: (request.author_edit_units as { normalized_primitives: { text?: string }[] }[]).map((unit) =>
      unit.normalized_primitives.map((primitive) => primitive.text?.length)) }));
  expect({ lengths: page(workspace).paragraphs.map((text) => text?.length), texts: requests.map(({ texts }) => texts),
    groups: new Set(requests.map(({ group }) => group)).size })
    .toEqual({ lengths: [4 + 2 * part.length], texts: [[[part.length]], [[part.length]]], groups: 2 });
  // After a reload the page has no step of its own, so each key is an Author Undo (#2577).
  await workspace.reload();
  focusManuscriptEnd(workspace.editor(), window);
  for (const length of [4 + part.length, 4]) {
    await applyTrustedInput({ operation: "undo_latest_author_action" });
    await expect.poll(() => page(workspace).paragraphs.map((text) => text?.length), LARGE).toEqual([length]);
    await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  }
  expect({ line: page(workspace).line, failure: page(workspace).failure, paragraphs: page(workspace).paragraphs })
    .toEqual({ line: "", failure: "", paragraphs: ["Base"] });
});

// #2389: the Server refuses an Author Edit whose Chapter is larger than the store holds. The page goes on at the text of
// the Server, and the list has the text (ADR 0158).
it("puts the text of a save that the Server refuses with chapter_too_large into the list", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { editRefusal: "chapter_too_large", sessionBases: true }); });
  await putAtEnd(workspace, "paste", "x");
  await expect.poll(() => [document.querySelector("[data-local-recovery-text]")?.textContent, page(workspace)], LARGE)
    .toEqual(["Basex", { line: "", failure: "", alert: undefined, editable: true, paragraphs: ["Base"] }]);
  expect(workspace.server.editRequests.length).toBe(1);
});

// The page of the earlier release does not know the reason. The end is the one of each other refusal.
it("puts a text into the list when the Server refuses it with a reason of a later release", async () => {
  const workspace = await openWorkspace((server) => { server.editRefusal = "a_reason_of_a_later_release"; });
  await putAtEnd(workspace, "paste", "x");
  await expect.poll(() => [...document.querySelectorAll("[data-local-recovery-text]")].map((row) => row.textContent), LARGE).toEqual(["Basex"]);
  await expect.poll(() => page(workspace), LARGE).toEqual({ line: "", failure: "", alert: undefined, editable: true, paragraphs: ["Base"] });
  expect(workspace.server.editRequests.length).toBe(1);
});

// #2389: an input method composition at the limit of the Chapter. The editor measures only its commit: "zhong" is
// above the room of 3 bytes and does not stop the composition, and "你" is above the room of 2 bytes. The text before
// the commit is not in a request.
it.each([
  { composition: "zhong", commit: "中", room: 3, saved: true },
  { composition: "ni", commit: "你", room: 2, saved: false },
])("measures a composition of $composition at the limit of the Chapter at its commit $commit", async ({ composition,
  commit, room, saved }) => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await putAtEnd(workspace, "paste", lines(1000, () => "字".repeat(200)));
  await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  const bound = chapterBound(page(workspace).paragraphs.map((text) => ({ manuscript_block_id: "", text: text ?? "" })));
  await putAtEnd(workspace, "paste", "a".repeat(CHAPTER_STORED_MAX_BYTES - bound - room));
  await expect.poll(() => workspace.server.editRequests.length, LARGE).toBe(2);
  await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  const before = page(workspace);
  const editor = workspace.editor();
  getSelection()!.selectAllChildren(editor);
  const end = getSelection()!.toString().length;
  focusManuscriptEnd(editor, window);
  document.dispatchEvent(new Event("selectionchange"));
  await new Promise(requestAnimationFrame);
  await applyImeComposition({ text: composition, replacementStart: end, replacementEnd: end,
    selectionStart: composition.length, selectionEnd: composition.length });
  await applyTrustedInput({ operation: "insert_text", text: commit });
  if (saved) {
    await expect.poll(() => workspace.server.editRequests.length, LARGE).toBe(3);
    await expect.poll(() => workspace.saveState(), LARGE).toBe("saved");
  } else {
    await expect.poll(() => page(workspace).alert, LARGE).toBe(FULL_CHAPTER);
  }
  const sentTexts = workspace.server.editRequests.slice(2).flatMap((request) =>
    (request.author_edit_units as { normalized_primitives: { text?: string }[] }[]).flatMap((unit) =>
      unit.normalized_primitives.map((primitive) => primitive.text)));
  expect({ page: page(workspace), sent: sentTexts }).toEqual(saved
    ? { page: { ...before, paragraphs: [...before.paragraphs.slice(0, -1), `${before.paragraphs.at(-1)}${commit}`] },
      sent: [commit] }
    : { page: { ...before, alert: FULL_CHAPTER }, sent: [] });
});
