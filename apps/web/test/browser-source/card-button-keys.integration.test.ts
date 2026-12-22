import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { FirstLine } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import { accepted, rejected, server, withdrawn, type FakeOptions } from "./decision-page-fake.ts";
import { frames } from "./frames.ts";
import { SECOND_BLOCK, candidateFor, decisionControlsReady, openBlocksWorkspace, page, renderTab, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";

// Issue 2553: the buttons of a candidate card are in the editor. While one of them has the focus, the editor takes no
// input, wherever its caret is.

const ID = proposalFixture.proposal.proposal_id;
const CONDITION = "018f0000-0000-7001-8000-000000255301";
const REVISED = "018f0000-0000-7001-8000-000000255302";
const REF: string = "proposal_recovery_conflict_ref";
type Control = "accept" | "reject" | "withdraw" | "copy";

/** The paragraphs Base, Second with the candidate, and Third. 撤回 and 复制 show at a recovery conflict. */
async function withCard(control: Control, check: (view: View) => Promise<void>,
  options: { third?: FirstLine; fake?: FakeOptions } = {}) {
  const test = await openBlocksWorkspace(3, undefined, [undefined, undefined, options.third]);
  const base = candidateFor(test.workspace);
  const proposal = { ...base, manuscript_block_id: SECOND_BLOCK,
    operations: base.operations.map((item) => ({ ...item, manuscript_block_id: SECOND_BLOCK })),
    ...control === "withdraw" || control === "copy" ? { base_authoritative_revision_id: CONDITION,
      condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } } : {},
  } as Proposal;
  const fake = server(test.workspace, proposal, [control === "accept" ? accepted({ kind: "applied" })
    : control === "withdraw" ? withdrawn({ kind: "resolved" }) : rejected({ kind: "resolved" })], [], [],
  { holdDecisions: true, ...options.fake });
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [{ proposalId: ID, runId: proposal.source.run_id,
      decisionId: proposal.source.decision_id }], fake.fetchImpl);
    try {
      const card = () => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${ID}"]`);
      await decisionControlsReady(card);
      await check(viewOf(tab, fake, card, control));
      expect({ unexpected: fake.unexpected, failures: tab.failures }).toEqual({ unexpected: [], failures: [] });
    } finally {
      await tab.unmount(); fake.releaseEdits(); fake.release(); await test.close();
    }
  });
}
type View = ReturnType<typeof viewOf>;

function viewOf(tab: Awaited<ReturnType<typeof renderTab>>, fake: ReturnType<typeof server>,
  card: () => HTMLElement | null, control: Control) {
  const dom = tab.host.querySelector<TiptapEditorHTMLElement>("[data-manuscript-editor]")!;
  const button = () => card()?.querySelector<HTMLButtonElement>(`button[data-proposal-${control}]`) ?? null;
  return { fake, button, page: () => page(tab.host),
    /** Each Block and the candidate of the editor: its kind, its text, and its first line. */
    text: () => dom.editor!.state.doc.content.content.map((node) =>
      [node.type.name, node.textContent, node.attrs.firstLine as unknown]),
    refused: () => tab.host.querySelector("[data-proposal-input-refused]") !== null,
    /** Selects from `from` to `to` in the candidate text, or in the paragraph `at`. */
    async select(at: "candidate" | number, from: number, to = from) {
      const text = (at === "candidate" ? card()!.querySelector(".block-proposal-text")!
        : dom.querySelectorAll(":scope > p")[at]!).firstChild!;
      dom.focus();
      getSelection()!.setBaseAndExtent(text, from, text, to);
      document.dispatchEvent(new Event("selectionchange"));
      await frames(1);
    } };
}

const press = (keys: string) => () => userEvent.keyboard(keys);
const trusted = (operation: "cut" | "move_block_down" | "move_block_up" | "paragraph_menu" | "paste" | "retype_block"
  | "select_all") => () => applyTrustedInput({ operation });

it.each([
  ["Tab", press("{Tab}"), "flush"],
  ["Backspace", press("{Backspace}"), "indented"],
  ["⌘Backspace", press("{Meta>}{Backspace}{/Meta}")],
  ["Delete", press("{Delete}")],
  ["a paste", trusted("paste")],
  ["a cut", trusted("cut")],
  ["a text with no key", () => applyTrustedInput({ operation: "insert_text", text: "字" })],
  ["⌘↑", trusted("move_block_up")],
  ["⌘↓", trusted("move_block_down")],
  ["⌘⌥1", trusted("retype_block")],
  ["⌘/", trusted("paragraph_menu")],
  ["⌘A and Backspace", async () => { await trusted("select_all")(); await userEvent.keyboard("{Backspace}"); }, "indented"],
] as [string, () => Promise<unknown>, FirstLine?][])("changes nothing for %s on a button of a card", async (name, input,
  third) => {
  await updateClipboardPermission({ action: "grant" });
  await withCard("accept", async (view) => {
    const before = view.text();
    const requests = view.fake.requests.length;
    const places: [string, () => Promise<void>][] = [
      ["never set", async () => {}],
      ["in the candidate", () => view.select("candidate", 3)],
      ["a selection in the candidate", () => view.select("candidate", 1, 3)],
      ["in the paragraph of the candidate", () => view.select(1, 3)],
      ["at the start of another paragraph", () => view.select(2, 0)],
      ["a selection in another paragraph", () => view.select(2, 1, 3)],
    ];
    const result: unknown[] = [];
    for (const [place, select] of places) {
      await select();
      view.button()!.focus();
      if (name === "a paste") await navigator.clipboard.writeText("贴");
      await input();
      await frames(2);
      // Tab goes to the next control.
      const next = view.button()?.nextElementSibling;
      result.push([place, view.text(), view.refused(), document.querySelector('[role="menu"]') !== null,
        document.activeElement === (name === "Tab" ? next : view.button())]);
    }
    expect(result).toEqual(places.map(([place]) => [place, before, false, false, true]));
    expect(view.fake.requests.slice(requests)).toEqual([]);
  }, third === undefined ? {} : { third });
});

it.each((["accept", "reject", "withdraw", "copy"] as const).flatMap((control) => ([["Enter", "{Enter}"],
  ["Shift+Enter", "{Shift>}{Enter}{/Shift}"], ["Space", "{ }"]] as const).map(([key, keys]) =>
  ({ control, key, keys }))))("presses $control one time for $key on it", async ({ control, keys }) => {
  await updateClipboardPermission({ action: "grant" });
  await withCard(control, async (view) => {
    // A candidate with a recovery conflict takes no input, so the caret is in another paragraph there.
    await view.select(control === "accept" || control === "reject" ? "candidate" : 2, 3);
    const paragraphs = () => view.text().filter(([kind]) => kind !== "blockProposal");
    const before = paragraphs();
    view.button()!.focus();
    let clicks = 0;
    const count = () => { clicks += 1; };
    addEventListener("click", count, true);
    try { await userEvent.keyboard(keys); } finally { removeEventListener("click", count, true); }
    if (control === "copy") {
      await expect.poll(() => JSON.stringify(view.page().statuses)).toContain("已复制候选文字。");
      expect(await navigator.clipboard.readText()).toBe(proposalFixture.proposal.candidate_text);
    } else await expect.poll(view.fake.held).toBe(1);
    expect({ clicks, paragraphs: paragraphs(), refused: view.refused() })
      .toEqual({ clicks: 1, paragraphs: before, refused: false });
  });
});

it("accepts the candidate for Tab and Enter after typing in it", async () => {
  await withCard("accept", async (view) => {
    await view.select("candidate", 3);
    await applyTrustedInput({ operation: "insert_text", text: "!" });
    await expect.poll(view.fake.heldEdits).toBe(1);
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(view.button());
    await userEvent.keyboard("{Enter}");
    await expect.poll(view.button).toBeNull();
    view.fake.releaseEdits();
    await expect.poll(view.fake.held).toBe(1);
    // One Author Edit went: the letter, and no line break.
    expect(view.fake.requests.filter((request) => request.endsWith("/author-edits")).length).toBe(1);
  }, { fake: { holdEdits: true, revisions: [REVISED] } });
});

it("undoes nothing for ⌘Z on a button of a card, also not with the undo of the browser", async () => {
  await withCard("accept", async (view) => {
    await view.select("candidate", 3);
    await userEvent.keyboard("ab");
    await expect.poll(() => view.button()?.closest("[data-proposal-revision-id]")
      ?.getAttribute("data-proposal-revision-id"), { timeout: 5000 }).toBe(REVISED);
    const before = view.text();
    const requests = view.fake.requests.length;
    view.button()!.focus();
    await applyTrustedInput({ operation: "undo_latest_author_action" });
    await frames(2);
    expect({ text: view.text(), requests: view.fake.requests.slice(requests),
      focus: document.activeElement === view.button() }).toEqual({ text: before, requests: [], focus: true });
  }, { fake: { revisions: [REVISED] } });
});
