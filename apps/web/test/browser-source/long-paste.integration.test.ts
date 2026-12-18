import { act } from "react";
import { expect, it } from "vitest";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import { AUTHOR_EDITS, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";

// A paste of more lines than the old limit of 240 primitives is one Author Edit, and an edit that one Author Edit
// cannot have is refused with a sentence (ADR 0136, #2385).

useArrivalWorkspace();

const TOO_LARGE = "这次改动太大，没有执行。请分几次进行，一次最多 2,000 段或约 20 万字。";

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;

/** `count` lines, each after a line break, so that each makes a new paragraph after the text of the paragraph. */
const lines = (count: number, line = (index: number) => `第${index + 1}行`) =>
  Array.from({ length: count }, (_, index) => `\n${line(index)}`).join("");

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
    editable: workspace.shown().editable, count: paragraphs.length, last: paragraphs.at(-1) };
};

/** The primitives of each Author Edit request, by kind. */
const sent = (workspace: Workspace) => workspace.server.editRequests.map((request) =>
  (request.author_edit_units as { normalized_primitives: { kind: string }[] }[]).map((unit) =>
    [...unit.normalized_primitives.reduce((counts, { kind }) => counts.set(kind, (counts.get(kind) ?? 0) + 1),
      new Map<string, number>())]));

it.each(["paste", "drop"] as const)("saves a %s of 1,000 lines as one Author Edit, and shows it after a reload",
  async (kind) => {
    const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
    await putAtEnd(workspace, kind, lines(1000));
    await expect.poll(() => workspace.saveState()).toBe("saved");
    await expect.poll(() => workspace.server.editRequests.length).toBe(1);
    const saved = { line: "", failure: "", alert: undefined, editable: true, count: 1001, last: "第1000行" };
    expect({ page: page(workspace), sent: sent(workspace) }).toEqual({ page: saved,
      sent: [[[["replace_block_selection", 1], ["split_block", 1000]]]] });
    await workspace.reload();
    await expect.poll(() => page(workspace).count).toBe(1001);
    expect(page(workspace)).toEqual(saved);
  });

it.each([
  { name: "2,001 lines", text: lines(2001) },
  { name: "1,000 lines above the size limit", text: lines(1000, () => "字".repeat(400)) },
])("refuses a paste of $name with the sentence, and keeps the editor in use", async ({ text }) => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  const before = page(workspace);
  await putAtEnd(workspace, "paste", text);
  await expect.poll(() => page(workspace).alert).toBe(TOO_LARGE);
  expect({ page: page(workspace), sent: sent(workspace) })
    .toEqual({ page: { ...before, alert: TOO_LARGE }, sent: [] });
  await applyTrustedInput({ operation: "insert_text", text: "!" });
  await expect.poll(() => workspace.server.editRequests.length).toBe(1);
  await expect.poll(() => workspace.saveState()).toBe("saved");
  expect({ ...page(workspace), alert: undefined }).toEqual({ ...before, last: `${before.last}!` });
});

it("saves a delete of a selection over 300 paragraphs as one Author Edit", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await putAtEnd(workspace, "paste", lines(300));
  await expect.poll(() => workspace.server.editRequests.length).toBe(1);
  await expect.poll(() => workspace.saveState()).toBe("saved");
  await applyTrustedInput({ operation: "select_all" });
  await applyTrustedInput({ operation: "backspace" });
  await expect.poll(() => workspace.server.editRequests.length).toBe(2);
  await expect.poll(() => workspace.saveState()).toBe("saved");
  expect({ page: page(workspace), sent: sent(workspace)[1] }).toEqual({
    page: { line: "", failure: "", alert: undefined, editable: true, count: 1, last: "" },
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
  expect({ paragraphs: page(workspace).count, last: page(workspace).last, steps: steps.map((step) => step.units),
    groups: new Set(steps.map((step) => step.group)).size }).toEqual({ paragraphs: 1, last: "Baabcd三",
    steps: [["join_blocks+a"], ["b", "c", "d"]], groups: 2 });
});
