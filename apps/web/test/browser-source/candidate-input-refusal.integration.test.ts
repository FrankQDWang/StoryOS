import { act } from "react";
import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import type { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { baseColour } from "./base-colour.ts";
import { BLOCK_IDS, blocks, candidateOf, loadWorkspaceStyles, showEditor, unmountEditor }
  from "./manuscript-editor-harness.ts";
import { candidateFor, openTwoBlockWorkspace, proposalTransport, renderTab, withActEnvironment, type Proposal }
  from "./proposal-display-harness.ts";

// #2358 (ADR 0125): a paragraph with an open candidate takes no input. The author accepts or rejects the candidate, or
// changes the candidate text. The card gives the reason.

beforeAll(loadWorkspaceStyles);

const SENTENCE = "这段有待处理的建议。请先接受或拒绝，或直接修改候选文字。";
const MAC = navigator.platform.toLowerCase().includes("mac");

/** The Proposal of the workspace on its first Block `Base`: a change, or a removal of the Block (ADR 0116). */
function proposalOf(workspace: EditorReadyState, kind: "change" | "removal"): Proposal {
  const proposal = candidateFor(workspace);
  return kind === "change" ? proposal : { ...proposal, candidate_text: "", operations: proposal.operations.map(
    (operation) => ({ ...operation, operation_kind: "removal", candidate_text: "", explanation: "重复。" })) } as Proposal;
}

type Writing = ReturnType<typeof createEditorSessionWritingController>;

/**
 * Opens the Chapter `Base` / `Second` with the candidate of `kind` on `Base`, and runs `check`. Each request other than
 * the reads of the Proposal goes to `requests` and gets no answer.
 */
async function withCandidate(kind: "change" | "removal",
  check: (tab: { host: HTMLElement; editor: HTMLElement; requests: string[]; writing: () => Writing;
    failures: unknown[] }) => Promise<void>) {
  const test = await openTwoBlockWorkspace();
  const proposal = proposalOf(test.workspace, kind);
  const requests: string[] = [];
  const transport = proposalTransport(test.workspace, proposal, { proposals: [proposal], completeness: "complete" },
    async (input) => {
      requests.push(new URL(input instanceof Request ? input.url : input).pathname.split("/").at(-1)!);
      return new Promise<Response>(() => {});
    });
  let writing: Writing | undefined;
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
      decisionId: proposal.source.decision_id }], transport.fetchImpl, undefined, (controller) => {
      writing = controller;
      return {};
    });
    try {
      const editor = tab.host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
      await expect.poll(() => [editor.getAttribute("contenteditable"),
        tab.host.querySelector(".block-proposal")?.getAttribute("data-proposal-eligibility")])
        .toEqual(["true", "eligible"]);
      await check({ host: tab.host, editor, requests, writing: () => writing!, failures: tab.failures });
    } finally {
      await tab.unmount(); await test.close();
    }
  });
}

/** The paragraph `index` of the manuscript (0: `Base`, 1: `Second`). */
const paragraph = (editor: HTMLElement, index: number) => editor.querySelectorAll<HTMLElement>(":scope > p")[index]!;

/** Selects from `from` to `to`, each a paragraph and an offset in its text. */
async function select(editor: HTMLElement, from: [number, number], to: [number, number] = from) {
  editor.focus();
  const node = (index: number) => paragraph(editor, index).firstChild!;
  getSelection()!.setBaseAndExtent(node(from[0]), from[1], node(to[0]), to[1]);
  document.dispatchEvent(new Event("selectionchange"));
  await new Promise(requestAnimationFrame);
}

/** What the page shows: the text of each paragraph, the selection, the save state, and the sentence. */
function shown(editor: HTMLElement, host: HTMLElement, writing: Writing) {
  const selection = getSelection()!;
  return { paragraphs: [...editor.querySelectorAll(":scope > p")].map((block) => block.textContent),
    selection: [selection.anchorOffset, selection.focusOffset],
    save: writing.snapshot().projection.save_state,
    sentence: host.querySelector("[data-proposal-input-refused]")?.textContent ?? null };
}

/** The inputs, each from a caret or a selection in `Base`. */
const INPUTS: { input: string; from: [number, number]; to?: [number, number]; act: (editor: HTMLElement) => Promise<void> }[] = [
  { input: "a letter", from: [0, 4], act: async () => { await applyTrustedInput({ operation: "insert_text", text: "x" }); } },
  { input: "Enter", from: [0, 2], act: async () => { await userEvent.keyboard("{Enter}"); } },
  { input: "Backspace in the text", from: [0, 4], act: async () => { await userEvent.keyboard("{Backspace}"); } },
  { input: "Delete in the text", from: [0, 0], act: async () => { await userEvent.keyboard("{Delete}"); } },
  { input: "a paste", from: [0, 4], act: async (editor) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "雨");
    editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  } },
  { input: "a cut", from: [0, 1], to: [0, 3], act: async (editor) => {
    editor.dispatchEvent(new ClipboardEvent("cut", { bubbles: true, cancelable: true, clipboardData: new DataTransfer() }));
  } },
  { input: "a drop", from: [0, 4], act: async (editor) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.setData("text/plain", "雨");
    const end = paragraph(editor, 0).getBoundingClientRect();
    editor.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer,
      clientX: end.right - 2, clientY: end.top + end.height / 2 }));
  } },
  { input: "Backspace at the start of the next paragraph", from: [1, 0], act: async () => {
    await userEvent.keyboard("{Backspace}");
  } },
  { input: "Delete at the end of the paragraph", from: [0, 4], act: async () => { await userEvent.keyboard("{Delete}"); } },
  { input: "a letter over the edge of the paragraph", from: [0, 2], to: [1, 3], act: async () => {
    await applyTrustedInput({ operation: "insert_text", text: "x" });
  } },
  { input: "a paste over the edge of the paragraph", from: [0, 2], to: [1, 3], act: async (editor) => {
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "雨");
    editor.dispatchEvent(new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }));
  } },
  { input: "Backspace over the edge of the paragraph", from: [0, 2], to: [1, 3], act: async () => {
    await userEvent.keyboard("{Backspace}");
  } },
];

it.each(["change", "removal"] as const)("refuses each input in a paragraph with an open %s candidate, with no request, "
  + "no move of the text and the caret, and the reason on the card", async (kind) => {
  const results: Record<string, unknown> = {};
  for (const { input, from, to, act: run } of INPUTS) {
    await withCandidate(kind, async ({ host, editor, requests, writing, failures }) => {
      await select(editor, from, to);
      const before = shown(editor, host, writing());
      await act(async () => { await run(editor); });
      await expect.poll(() => host.querySelector("[data-proposal-input-refused]")?.textContent).toBe(SENTENCE)
        .catch(() => undefined);
      await new Promise(requestAnimationFrame);
      const after = shown(editor, host, writing());
      const same = JSON.stringify({ ...after, sentence: before.sentence }) === JSON.stringify(before);
      results[input] = { same, before: before.sentence, after: same ? after.sentence : after, requests, failures };
    });
  }
  const expected = Object.fromEntries(INPUTS.map(({ input }) =>
    [input, { same: true, before: null, after: SENTENCE, requests: [], failures: [] }]));
  expect(results).toEqual(expected);
});

it.each(["change", "removal"] as const)("refuses an IME composition in a paragraph with an open %s candidate, and leaves "
  + "no text and no open composition", async (kind) => {
  await withCandidate(kind, async ({ host, editor, requests, writing, failures }) => {
    await select(editor, [0, 4]);
    const before = shown(editor, host, writing());
    // The composition offsets count the rendered text of the editor.
    await applyImeComposition({ text: "zhong", replacementStart: 4, replacementEnd: 4, selectionStart: 5,
      selectionEnd: 5 });
    await applyTrustedInput({ operation: "insert_text", text: "中" });
    await expect.poll(() => host.querySelector("[data-proposal-input-refused]")?.textContent).toBe(SENTENCE);
    await new Promise(requestAnimationFrame);
    await userEvent.keyboard("x");
    await new Promise(requestAnimationFrame);
    // The view of the editor has no open composition.
    const tiptap: { view: { composing: boolean } } = Reflect.get(editor, "editor");
    const view = tiptap.view;
    expect({ ...shown(editor, host, writing()), composing: view.composing, requests, failures })
      .toEqual({ ...before, sentence: SENTENCE, composing: false, requests: [], failures: [] });
  });
});

// A paragraph of 330 px is the text width of the workspace at 1000 px: there the sentence has two lines.
for (const { kind, width, lines, shape } of [
  { kind: "change" as const, width: 0, lines: 1, shape: "one line" },
  { kind: "removal" as const, width: 0, lines: 1, shape: "one line" },
  { kind: "change" as const, width: 330, lines: 2, shape: "two lines" },
  { kind: "removal" as const, width: 330, lines: 2, shape: "two lines" },
]) {
  it(`shows the reason of the ${kind} card in 12 px muted text in its row of actions in ${shape}, with no move of the `
    + "text, for a screen reader one time, and keeps it while the card is open", async () => {
    await withCandidate(kind, async ({ host, editor, writing }) => {
      if (width > 0) {
        const gutter = editor.getBoundingClientRect().width - paragraph(editor, 0).getBoundingClientRect().width;
        editor.style.width = `${width + gutter}px`;
      }
      const status = host.querySelector<HTMLElement>("[role=status].editor-announcement")!;
      // The editor draws the card again with the sentence, so each read finds it again.
      const card = () => host.querySelector<HTMLElement>(".block-proposal-text, .block-proposal-removal-sentence")!;
      const tops = () => [paragraph(editor, 0), paragraph(editor, 1), card()].map((element) =>
        Math.round(element.getBoundingClientRect().top));
      const controls = () => [...host.querySelectorAll(".proposal-actions > button")].map((button) =>
        Math.round(button.getBoundingClientRect().width));
      const before = { tops: tops(), controls: controls(), status: status.textContent };
      const announced: string[] = [];
      const watch = new MutationObserver(() => { announced.push(status.textContent ?? ""); });
      watch.observe(status, { childList: true, characterData: true, subtree: true });
      await select(editor, [0, 4]);
      await applyTrustedInput({ operation: "insert_text", text: "x" });
      await expect.poll(() => host.querySelector("[data-proposal-input-refused]")).not.toBeNull();
      await userEvent.keyboard("{Enter}");
      await select(editor, [1, 2]);
      await new Promise(requestAnimationFrame);
      watch.disconnect();
      const sentence = host.querySelector<HTMLElement>("[data-proposal-input-refused]")!;
      expect({ before, tops: tops(), controls: controls(), announced,
        row: sentence.parentElement?.classList.contains("proposal-actions"), size: getComputedStyle(sentence).fontSize, colour: getComputedStyle(sentence).color,
        hidden: sentence.getAttribute("aria-hidden"),
        lines: Math.round(sentence.getBoundingClientRect().height / parseFloat(getComputedStyle(sentence).lineHeight)),
        save: writing().snapshot().projection.save_state })
        .toEqual({ before: { tops: before.tops, controls: before.controls, status: "" }, tops: before.tops,
          controls: before.controls, announced: [SENTENCE], row: true,
          size: "12px", colour: baseColour("--muted"), hidden: "true", lines, save: "saved" });
    });
  });
}

it("keeps a letter in the other paragraph, with no reason on the card", async () => {
  await withCandidate("change", async ({ host, editor, requests }) => {
    await select(editor, [1, 6]);
    await applyTrustedInput({ operation: "insert_text", text: "x" });
    await expect.poll(() => paragraph(editor, 1).textContent).toBe("Secondx");
    await expect.poll(() => requests.length).toBeGreaterThan(0);
    expect({ sentence: host.querySelector("[data-proposal-input-refused]"), base: paragraph(editor, 0).textContent })
      .toEqual({ sentence: null, base: "Base" });
  });
});

it("keeps a letter in the candidate text, with no reason on the card", async () => {
  await withCandidate("change", async ({ host, editor }) => {
    editor.focus();
    const text = host.querySelector<HTMLElement>(".block-proposal-text")!;
    getSelection()!.setBaseAndExtent(text.firstChild!, 5, text.firstChild!, 5);
    document.dispatchEvent(new Event("selectionchange"));
    await new Promise(requestAnimationFrame);
    await applyTrustedInput({ operation: "insert_text", text: "y" });
    await expect.poll(() => text.textContent?.slice(0, 6)).toBe("Guardy");
    expect({ sentence: host.querySelector("[data-proposal-input-refused]"), base: paragraph(editor, 0).textContent })
      .toEqual({ sentence: null, base: "Base" });
  });
});

it("refuses the change of kind (⌘⌥1) of a paragraph with an open candidate with the same rule", async () => {
  await withCandidate("change", async ({ host, editor, requests }) => {
    await select(editor, [0, 2]);
    await userEvent.keyboard(MAC ? "{Meta>}{Alt>}1{/Alt}{/Meta}" : "{Control>}{Alt>}1{/Alt}{/Control}");
    await new Promise(requestAnimationFrame);
    expect({ blocks: [...editor.querySelectorAll(":scope > *:not(.block-proposal)")].map((block) =>
      `${block.tagName}:${block.textContent}`), requests, sentence: host.querySelector("[data-proposal-input-refused]") })
      .toEqual({ blocks: ["P:Base", "P:Second"], requests: [], sentence: null });
  });
});

it("refuses Backspace at the start of a paragraph with an open candidate, which joins it into the paragraph above",
  async () => {
    const { editor } = await showEditor(blocks("甲。", "乙。"), { proposals: [candidateOf(BLOCK_IDS[1]!, "新的乙。")] });
    try {
      await select(editor, [1, 0]);
      await userEvent.keyboard("{Backspace}");
      await expect.poll(() => editor.querySelector("[data-proposal-input-refused]")?.textContent).toBe(SENTENCE);
      expect([...editor.querySelectorAll(":scope > p")].map((block) => block.textContent)).toEqual(["甲。", "乙。"]);
    } finally {
      await unmountEditor();
    }
  });

it("takes a letter in the paragraph after its candidate goes, as after 拒绝 or 接受", async () => {
  const view = await showEditor(blocks("甲。", "乙。"), { proposals: [candidateOf(BLOCK_IDS[0]!, "新的甲。")] });
  try {
    await select(view.editor, [0, 2]);
    await applyTrustedInput({ operation: "insert_text", text: "x" });
    await expect.poll(() => view.editor.querySelector("[data-proposal-input-refused]")).not.toBeNull();
    await view.render({ proposals: [] });
    await select(view.editor, [0, 2]);
    await applyTrustedInput({ operation: "insert_text", text: "x" });
    await expect.poll(() => paragraph(view.editor, 0).textContent).toBe("甲。x");
    expect({ announced: view.panel.querySelector(".editor-announcement")?.textContent,
      sentence: view.editor.querySelector("[data-proposal-input-refused]") }).toEqual({ announced: "", sentence: null });
  } finally {
    await unmountEditor();
  }
});
