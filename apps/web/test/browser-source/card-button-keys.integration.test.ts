import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import type { FirstLine } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { CHALLENGE, UNDO, openWorkspace, suggestBlockEdit, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { accepted, rejected, server, withdrawn, type FakeOptions } from "./decision-page-fake.ts";
import { frames } from "./frames.ts";
import { THIRD_BLOCK, candidateFor, decisionControlsReady, openBlocksWorkspace, page, renderTab, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2553: the buttons of a candidate card are in the editor. While one of them has the focus, no input changes the
// text, wherever the caret of the editor is.

const ID = proposalFixture.proposal.proposal_id;
const CANDIDATE = proposalFixture.proposal.operations[0]!.candidate_text;
const CONDITION = "018f0000-0000-7001-8000-000000255301";
const REVISED = "018f0000-0000-7001-8000-000000255302";
const REF: string = "proposal_recovery_conflict_ref";
type Control = "accept" | "reject" | "withdraw" | "copy";

/** The paragraphs Base and Second, and Third with the candidate. 撤回 and 复制 show at a recovery conflict. */
async function withCard(control: Control, check: (view: View) => Promise<void>,
  options: { second?: FirstLine; fake?: FakeOptions } = {}) {
  const test = await openBlocksWorkspace(3, undefined, [undefined, options.second]);
  const base = candidateFor(test.workspace);
  const proposal = { ...base, manuscript_block_id: THIRD_BLOCK,
    operations: base.operations.map((item) => ({ ...item, manuscript_block_id: THIRD_BLOCK })),
    ...control === "withdraw" || control === "copy" ? { base_authoritative_revision_id: CONDITION,
      condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } } : {},
  } as Proposal;
  const fake = server(test.workspace, proposal, [control === "accept" ? accepted({ kind: "applied" })
    : control === "withdraw" ? withdrawn({ kind: "resolved" }) : rejected({ kind: "resolved" })], [], [],
  { holdAnswers: true, ...options.fake });
  let writing: ReturnType<typeof createEditorSessionWritingController>;
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [{ proposalId: ID, runId: proposal.source.run_id,
      decisionId: proposal.source.decision_id }], fake.fetchImpl, undefined, (made) => { writing = made; return {}; });
    try {
      const card = () => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${ID}"]`);
      await decisionControlsReady(card);
      await check(viewOf(tab, fake, card, control, writing));
      expect({ unexpected: fake.unexpected, failures: tab.failures }).toEqual({ unexpected: [], failures: [] });
    } finally {
      await tab.unmount(); fake.releaseEdits(); fake.releaseAnswers(); await test.close();
    }
  });
}
type View = ReturnType<typeof viewOf>;

function viewOf(tab: Awaited<ReturnType<typeof renderTab>>, fake: ReturnType<typeof server>,
  card: () => HTMLElement | null, control: Control, writing: ReturnType<typeof createEditorSessionWritingController>) {
  const dom = tab.host.querySelector<TiptapEditorHTMLElement>("[data-manuscript-editor]")!;
  const buttons = () => [...card()?.querySelectorAll<HTMLButtonElement>(".proposal-actions button") ?? []];
  const button = () => card()?.querySelector<HTMLButtonElement>(`button[data-proposal-${control}]`) ?? null;
  return { fake, button, buttons, page: () => page(tab.host),
    /** Each Block and the candidate of the editor: its kind, its text, and its first line. */
    text: () => dom.editor!.state.doc.content.content.map((node) =>
      [node.type.name, node.textContent, node.attrs.firstLine as unknown]),
    refused: () => tab.host.querySelector("[data-proposal-input-refused]") !== null,
    focus: () => document.activeElement === dom ? "the text" : document.activeElement === document.body ? "the page"
      : document.activeElement?.textContent,
    /** Sends each input that the editor has, and waits for the end of its requests. */
    async saved() { await frames(2); await writing.flush(); await writing.whenIdle(); },
    /** Selects from `from` in the candidate text, or in the paragraph `at`, to `to` there or in the paragraph `end`. */
    async select(at: "candidate" | number, from: number, to = from, end = at) {
      const text = (place: "candidate" | number) => (place === "candidate" ? card()!.querySelector(".block-proposal-text")!
        : dom.querySelectorAll(":scope > p")[place]!).firstChild!;
      dom.focus();
      getSelection()!.setBaseAndExtent(text(at), from, text(end), to);
      document.dispatchEvent(new Event("selectionchange"));
      await frames(1);
    } };
}

const press = (keys: string) => () => userEvent.keyboard(keys);
const trusted = (operation: "cut" | "move_block_down" | "move_block_up" | "paragraph_menu" | "paste" | "retype_block"
  | "select_all") => () => applyTrustedInput({ operation });
const then = (first: () => Promise<unknown>, second: () => Promise<unknown>) => async () => { await first(); await second(); };
type Row = { name: string; input: () => Promise<unknown>; second?: FirstLine; on?: "last"; focus?: string };

it.each<Row>([
  { name: "a letter", input: press("a") },
  { name: "a text with no key", input: () => applyTrustedInput({ operation: "insert_text", text: "字" }) },
  { name: "Tab", input: press("{Tab}"), second: "flush", focus: "拒绝" },
  { name: "Tab on the last button", input: press("{Tab}"), second: "flush", on: "last", focus: "the page" },
  { name: "Shift+Tab", input: press("{Shift>}{Tab}{/Shift}"), second: "indented", focus: "the text" },
  { name: "Backspace", input: press("{Backspace}"), second: "indented" },
  { name: "⌘Backspace", input: press("{Meta>}{Backspace}{/Meta}") },
  { name: "⌥Backspace", input: press("{Alt>}{Backspace}{/Alt}") },
  { name: "⌃H", input: press("{Control>}h{/Control}") },
  { name: "Delete", input: press("{Delete}") },
  { name: "⌃D", input: press("{Control>}d{/Control}") },
  { name: "a paste", input: async () => { await navigator.clipboard.writeText("贴"); await trusted("paste")(); } },
  { name: "a cut", input: trusted("cut") },
  { name: "⌘↑", input: trusted("move_block_up") },
  { name: "⌘↓", input: trusted("move_block_down") },
  { name: "⌘⌥1", input: trusted("retype_block") },
  { name: "⌘/", input: trusted("paragraph_menu") },
  { name: "⌘A", input: trusted("select_all") },
  { name: "⌘A and Backspace", input: then(trusted("select_all"), press("{Backspace}")), second: "indented" },
  { name: "⌘A and ⌘X", input: then(trusted("select_all"), trusted("cut")) },
  { name: "the arrows", input: press("{ArrowLeft}{ArrowRight}{ArrowUp}{ArrowDown}") },
  { name: "Esc", input: press("{Escape}") },
  { name: "⌘B", input: press("{Meta>}b{/Meta}") },
  { name: "⌘Enter", input: press("{Meta>}{Enter}{/Meta}") },
  { name: "⇧⌘Z", input: press("{Meta>}{Shift>}z{/Shift}{/Meta}") },
  { name: "⌘Y", input: press("{Meta>}y{/Meta}") },
])("changes no text for $name on a button of a card", async ({ input, second, on, focus }) => {
  await updateClipboardPermission({ action: "grant" });
  await withCard("accept", async (view) => {
    const before = view.text();
    const requests = view.fake.requests.length;
    const places: [string, () => Promise<void>][] = [
      ["never set", async () => {}],
      ["in the candidate", () => view.select("candidate", 3)],
      ["a selection in the candidate", () => view.select("candidate", 1, 3)],
      ["in the paragraph of the candidate", () => view.select(2, 3)],
      ["at the start of another paragraph", () => view.select(1, 0)],
      ["a selection in another paragraph", () => view.select(1, 1, 3)],
      ["a selection over two paragraphs", () => view.select(0, 2, 3, 1)],
    ];
    const result: unknown[] = [];
    for (const [place, select] of places) {
      await select();
      const button = on === "last" ? view.buttons().at(-1)! : view.button()!;
      button.focus();
      await input();
      await frames(2);
      result.push([place, view.text(), view.refused(), document.querySelector('[role="menu"]') !== null, view.focus()]);
    }
    expect(result).toEqual(places.map(([place]) => [place, before, false, false, focus ?? "接受"]));
    await view.saved();
    expect(view.fake.requests.slice(requests)).toEqual([]);
  }, second === undefined ? {} : { second });
});

const KEYS = { Enter: "{Enter}", "Shift+Enter": "{Shift>}{Enter}{/Shift}", Space: "{ }" };
type Key = keyof typeof KEYS;
const ROUTE = { accept: ["acceptances"], reject: ["rejections"], withdraw: ["withdrawals"], copy: [] };
it.each<{ control: Control; key: Key; across: boolean }>([
  ...(["accept", "reject", "withdraw", "copy"] as const).flatMap((control) =>
    (Object.keys(KEYS) as Key[]).map((key) => ({ control, key, across: false }))),
  // Here the editor of `main` replaces the selection.
  { control: "accept", key: "Enter", across: true }, { control: "accept", key: "Space", across: true },
])("starts only $control one time for $key, with a selection over two paragraphs: $across", async ({ control, key,
  across }) => {
  await updateClipboardPermission({ action: "grant" });
  await withCard(control, async (view) => {
    // A candidate with a recovery conflict takes no input, so the caret is in another paragraph there.
    if (across) await view.select(0, 2, 3, 1);
    else await view.select(control === "accept" || control === "reject" ? "candidate" : 1, 3);
    const [base, second, third, candidate] = view.text();
    const button = view.button()!;
    button.focus();
    const clicked: boolean[] = [];
    const count = (event: Event) => { clicked.push(event.target === button); };
    addEventListener("click", count, true);
    try { await userEvent.keyboard(KEYS[key]); } finally { removeEventListener("click", count, true); }
    if (control === "copy") {
      await expect.poll(() => JSON.stringify(view.page().statuses)).toContain("已复制候选文字。");
      expect(await navigator.clipboard.readText()).toBe(CANDIDATE);
    } else {
      await expect.poll(view.fake.heldAnswers).toBe(1);
      view.fake.releaseAnswers();
      await expect.poll(view.button).toBeNull();
    }
    // The Acceptance puts the candidate text that the author saw into its paragraph. The candidate goes at the click, and
    // this text comes after the answer.
    const text = [base, second, control === "accept" ? [third![0], CANDIDATE, third![2]] : third,
      ...control === "copy" ? [candidate] : []];
    await expect.poll(view.text).toEqual(text);
    await view.saved();
    expect({ clicked, commands: view.fake.commands.map(({ route }) => route), challenges: view.fake.challengeKeys.length,
      edits: view.fake.edits, text: view.text(), refused: view.refused() }).toEqual({ clicked: [true],
      commands: ROUTE[control], challenges: ROUTE[control].length, edits: [], text, refused: false });
  });
});

it("starts one Acceptance for Tab and Enter after typing in the candidate, and sends no line break", async () => {
  await withCard("accept", async (view) => {
    await view.select("candidate", 3);
    await userEvent.keyboard("a");
    await expect.poll(view.fake.heldEdits).toBe(1);
    await userEvent.keyboard("{Tab}");
    expect(view.focus()).toBe("接受");
    await userEvent.keyboard("{Enter}");
    await expect.poll(view.button).toBeNull();
    view.fake.releaseEdits();
    await expect.poll(view.fake.heldAnswers).toBe(1);
    await view.saved();
    expect({ commands: view.fake.commands.map(({ route }) => route), edits: view.fake.edits.map((edit) =>
      edit.author_edit_units.flatMap((unit) => unit.normalized_primitives.map((item) => "text" in item ? item.text : item))) })
      .toEqual({ commands: ["acceptances"], edits: [["a"]] });
  }, { fake: { holdEdits: true, revisions: [REVISED] } });
});

describe("in the full workspace", () => {
  useArrivalWorkspace();

  it("starts one Author Undo for ⌘Z on a button of a card", async () => {
    const workspace = await openWorkspace((fake) => {
      fake.undo = true;
      fake.undoAnswer = { ...undoFixture, project: { ...undoFixture.project,
        open: { kind: "current_chapter", current_chapter_id: CHAPTER } } };
      suggestBlockEdit(fake);
    });
    const button = () => document.querySelector<HTMLButtonElement>("button[data-proposal-accept]");
    await expect.poll(() => button()?.checkVisibility()).toBe(true);
    const sent = workspace.server.requests.length;
    button()!.focus();
    expect(document.activeElement).toBe(button());
    await applyTrustedInput({ operation: "undo_latest_author_action" });
    await expect.poll(() => workspace.server.answered.filter((name) => name === UNDO).length).toBe(1);
    await expect.poll(() => [workspace.footer(), workspace.saveState()]).toEqual(["", "saved"]);
    expect(workspace.server.requests.slice(sent).filter((name) => name.startsWith("POST"))).toEqual([CHALLENGE, UNDO]);
  });
});
