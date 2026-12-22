import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { projectBlockProposals, type BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import type { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { storyosEditorProps, storyosManuscriptExtensions } from "../../src/manuscript-tiptap-adapter.ts";
import { applyImeComposition, applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import { accepted, rejected, server, withdrawn } from "./decision-page-fake.ts";
import { frames } from "./frames.ts";
import { SECOND_BLOCK, candidateFor, decisionControlsReady, openBlocksWorkspace, page, renderTab, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";
import { BLOCK } from "./scenario.ts";

// Part (a) of issue 2541: a card keeps its buttons when it changes, so a press and the focus on a button stay, and a
// decision is for the text that the author saw at the press.

const ID = proposalFixture.proposal.proposal_id;
const OTHER = "018f0000-0000-7001-8000-0000002541a1";
const [R2, R3] = ["018f0000-0000-7001-8000-0000002541b2", "018f0000-0000-7001-8000-0000002541b3"];
const CONDITION = "018f0000-0000-7001-8000-0000002541b4";
const REF: string = "proposal_recovery_conflict_ref";
const TEXT = proposalFixture.proposal.operations[0]!.candidate_text;
const CHANGED = "候选文字已变化。请检查当前版本。";
const ROUTE = { accept: "acceptances", reject: "rejections", withdraw: "withdrawals", copy: "" } as const;
type Control = keyof typeof ROUTE;

/** The paragraphs Base and Second, each with a candidate. 撤回 and 复制 show at a recovery conflict. */
async function withCards(control: Control, check: (view: View) => Promise<void>) {
  const test = await openBlocksWorkspace(2);
  const base = candidateFor(test.workspace);
  const main = { ...base, ...control === "withdraw" || control === "copy" ? { base_authoritative_revision_id: CONDITION,
    condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } } : {},
  } as Proposal;
  const other = { ...base, proposal_id: OTHER, revision_id: "018f0000-0000-7001-8000-0000002541b0",
    manuscript_block_id: SECOND_BLOCK, operations: base.operations.map((item) => ({ ...item,
      operation_id: "018f0000-0000-7001-8000-0000002541c1", manuscript_block_id: SECOND_BLOCK })) } as Proposal;
  const fake = server(test.workspace, main, [control === "accept" ? accepted({ kind: "applied" })
    : control === "withdraw" ? withdrawn({ kind: "resolved" }) : rejected({ kind: "resolved" })], [other], [],
  { holdAnswers: true, holdEdits: true, revisions: [R2] });
  // The Proposal Revision of each decision command.
  const decided: string[] = [];
  const send = fake.fetchImpl;
  const fetchImpl: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (/\/(acceptances|rejections|withdrawals)$/.test(url)) {
      decided.push(/"proposal_revision_id":"([^"]+)"/.exec(String(init?.body))?.[1] ?? "no revision");
    }
    return send(input, init);
  };
  const props = { refreshKey: 0, reportedAt: new Map<string, number>() };
  let writing: ReturnType<typeof createEditorSessionWritingController>;
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [main, other].map((item) => ({ proposalId: item.proposal_id,
      runId: item.source.run_id, decisionId: item.source.decision_id })), fetchImpl, undefined, (made) => {
      writing = made;
      return { get refreshKey() { return props.refreshKey; }, get reportedAt() { return props.reportedAt; } };
    });
    try {
      const view = viewOf(tab, fake, control, decided, writing, async (id) => {
        props.reportedAt = new Map([[id, props.refreshKey += 1]]);
        await tab.rerender();
      }, other);
      await decisionControlsReady(view.card);
      await decisionControlsReady(() => view.card(OTHER));
      await check(view);
      expect({ unexpected: fake.unexpected, failures: tab.failures }).toEqual({ unexpected: [], failures: [] });
    } finally {
      await tab.unmount(); fake.releaseEdits(); fake.releaseAnswers(); fake.releaseList(); fake.releaseProposalRead();
      await test.close();
    }
  });
}
type View = ReturnType<typeof viewOf>;

function viewOf(tab: Awaited<ReturnType<typeof renderTab>>, fake: ReturnType<typeof server>, control: Control,
  decided: string[], writing: ReturnType<typeof createEditorSessionWritingController>,
  report: (id: string) => Promise<void>, other: Proposal) {
  const dom = tab.host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
  const card = (id = ID) => tab.host.querySelector<HTMLElement>(`.block-proposal[data-proposal-id="${id}"]`);
  const button = (kind = control) => card()?.querySelector<HTMLButtonElement>(`button[data-proposal-${kind}]`) ?? null;
  const place = (node: Node, at: number) => {
    dom.focus();
    getSelection()!.collapse(node, at);
    document.dispatchEvent(new Event("selectionchange"));
  };
  const revisionShown = (id: string, revision: string) =>
    expect.poll(() => card(id)?.getAttribute("data-proposal-revision-id")).toBe(revision);
  return { tab, dom, fake, card, button, decided,
    text: () => card()?.querySelector(".block-proposal-text")?.textContent,
    statuses: () => JSON.stringify(page(tab.host).statuses),
    /** Where the focus is, and the text before the caret of the page. */
    focus: () => ({ on: document.activeElement === dom ? "the text" : document.activeElement === document.body ? "the page"
      : document.activeElement?.textContent, before: getSelection()?.anchorNode?.textContent?.slice(0,
      getSelection()?.anchorOffset) }),
    caretInCandidate: () => { place(card()!.querySelector(".block-proposal-text")!.firstChild!, 3); return frames(1); },
    caretInSecond: () => { place(dom.querySelectorAll(":scope > p")[1]!.firstChild!, 3); return frames(1); },
    async type(text: string) {
      await this.caretInCandidate();
      await applyTrustedInput({ operation: "insert_text", text });
      await expect.poll(fake.heldEdits).toBe(1);
    },
    /** The save of the author settles, and the read of its Revision answers before the list. */
    async saved() {
      fake.holdList(); fake.holdProposalRead();
      fake.releaseEdits();
      await expect.poll(() => [fake.heldList(), fake.heldProposalReads() > 0]).toEqual([1, true]);
      fake.releaseProposalRead();
      await revisionShown(ID, R2);
    },
    /** A Run makes the next Revision of the candidate, or of the other candidate, and its read answers before the list. */
    async revise(id: string, text = TEXT) {
      fake.holdList(); fake.holdProposalRead();
      if (id === ID) fake.revise(R2, text); else Object.assign(other, { revision_id: R3 });
      await report(id);
      await expect.poll(() => [fake.heldList(), fake.heldProposalReads()]).toEqual([1, 1]);
      fake.releaseProposalRead();
      await revisionShown(id, id === ID ? R2 : R3);
    },
    /** The end of each request that the page starts. */
    async settled() {
      fake.releaseList(); await frames(2); await writing.flush(); await writing.whenIdle(); await frames(2);
    } };
}

const press = { mouse: { down: (control: Control) => applyTrustedInput({ operation: "pointer_down",
  selector: `[data-proposal-id="${ID}"] button[data-proposal-${control}]` }),
up: () => applyTrustedInput({ operation: "pointer_up" }) },
Space: { down: async (control: Control) => {
  document.querySelector<HTMLButtonElement>(`[data-proposal-id="${ID}"] button[data-proposal-${control}]`)!.focus();
  await applyTrustedInput({ operation: "space_down" });
}, up: () => applyTrustedInput({ operation: "space_up" }) } };
type By = keyof typeof press;
const BY: By[] = ["mouse", "Space"];

it.each<{ change: "the own save" | "another candidate"; control: Control; by: By }>(BY.flatMap((by) => [
  ...(["accept", "reject"] as const).map((control) => ({ change: "the own save" as const, control, by })),
  ...(["accept", "reject", "withdraw"] as const).map((control) => ({ change: "another candidate" as const, control, by })),
]))("starts one decision when $change changes the card in the press: $control, $by", async ({ change, control, by }) => {
  await withCards(control, async (view) => {
    if (change === "the own save") await view.type("!");
    await press[by].down(control);
    if (change === "the own save") await view.saved(); else await view.revise(OTHER);
    await press[by].up();
    await expect.poll(view.fake.heldAnswers).toBe(1);
    await view.settled();
    expect({ commands: view.fake.commands.map(({ route }) => route), decided: view.decided }).toEqual({
      commands: [ROUTE[control]], decided: [change === "the own save" ? R2 : proposalFixture.proposal.revision_id] });
  });
});

it.each(BY.flatMap((by) => (["accept", "reject", "withdraw"] as const).map((control) => ({ control, by }))))(
  "decides nothing when a Run changes the text in the press, and gives the reason: $control, $by", async ({ control, by }) => {
    await withCards(control, async (view) => {
      await press[by].down(control);
      await view.revise(ID, "Another text.");
      // A held key repeats.
      if (by === "Space") await applyTrustedInput({ operation: "space_down" });
      await press[by].up();
      await expect.poll(view.statuses).toContain(CHANGED);
      await view.settled();
      expect({ text: view.text(), decided: view.decided, challenges: view.fake.challengeKeys })
        .toEqual({ text: "Another text.", decided: [], challenges: [] });
    });
  });

it.each(["accept", "reject", "withdraw", "copy"] as const)("keeps the focus on %s at a new text, and Enter decides that text",
  async (control) => {
    await updateClipboardPermission({ action: "grant" });
    await withCards(control, async (view) => {
      const button = view.button()!;
      button.focus();
      await view.revise(ID, "Another text.");
      view.fake.releaseList();
      await frames(2);
      expect(document.activeElement).toBe(button);
      await userEvent.keyboard("{Enter}");
      if (control === "copy") {
        await expect.poll(view.statuses).toContain("已复制候选文字。");
        expect(await navigator.clipboard.readText()).toBe("Another text.");
      } else await expect.poll(view.fake.heldAnswers).toBe(1);
      await view.settled();
      expect(view.decided).toEqual(control === "copy" ? [] : [R2]);
    });
  });

it("forgets a press that the author releases outside the editor", async () => {
  await withCards("accept", async (view) => {
    const outside = Object.assign(document.createElement("p"), { textContent: "outside" });
    view.tab.host.append(outside);
    await press.mouse.down("accept");
    await userEvent.hover(outside);
    await press.mouse.up();
    await view.revise(ID, "Another text.");
    view.fake.releaseList();
    await frames(2);
    view.button()!.focus();
    await userEvent.keyboard("{Enter}");
    await expect.poll(view.fake.heldAnswers).toBe(1);
    await view.settled();
    expect(view.decided).toEqual([R2]);
  });
});

it("starts one Acceptance for type, Tab, and Enter after the save", async () => {
  await withCards("accept", async (view) => {
    await view.type("!");
    await userEvent.keyboard("{Tab}");
    await view.saved();
    view.fake.releaseList();
    await frames(2);
    expect(view.focus().on).toBe("接受");
    await userEvent.keyboard("{Enter}");
    await expect.poll(view.fake.heldAnswers).toBe(1);
    await view.settled();
    expect(view.decided).toEqual([R2]);
  });
});

describe("a press with the mouse", () => {
  const down = press.mouse.down;

  it.each(["accept", "reject", "withdraw", "copy"] as const)("keeps the focus and the caret in the text: %s", async (control) => {
    await updateClipboardPermission({ action: "grant" });
    await withCards(control, async (view) => {
      await view.caretInSecond();
      await down(control);
      expect(view.focus()).toEqual({ on: "the text", before: "Sec" });
      await press.mouse.up();
      // A decision makes the editor read-only, and the browser then takes the focus from it.
      if (control !== "copy") return expect.poll(view.fake.heldAnswers).toBe(1);
      await expect.poll(view.statuses).toContain("已复制候选文字。");
      expect(view.focus()).toEqual({ on: "the text", before: "Sec" });
    });
  });

  it.each([
    { name: "the page", from: () => { (document.activeElement as HTMLElement).blur(); } },
    { name: "another control", from: () => { document.querySelector<HTMLElement>("[data-outside]")!.focus(); } },
    { name: "another button of the card", from: (view: View) => { view.button("withdraw")!.focus(); } },
  ])("gives the focus to the button when the focus was on $name", async ({ from }) => {
    const outside = Object.assign(document.createElement("input"), { value: "note" });
    outside.dataset.outside = "";
    document.body.append(outside);
    try {
      await withCards("copy", async (view) => {
        from(view);
        await down("copy");
        const focus = view.focus().on;
        await press.mouse.up();
        await expect.poll(view.statuses).toMatch(/已复制候选文字。|候选文字暂不能复制。/);
        expect(focus).toBe("复制");
      });
    } finally { outside.remove(); }
  });

  // The composition is of the test driver, not of a real input method.
  it("ends an open composition as before, and its text stays", async () => {
    await withCards("reject", async (view) => {
      await view.caretInCandidate();
      const selection = getSelection()!;
      const [node, offset] = [selection.anchorNode!, selection.anchorOffset];
      selection.setBaseAndExtent(view.dom, 0, node, offset);
      const at = selection.toString().length;
      selection.collapse(node, offset);
      await applyImeComposition({ text: "zhong", replacementStart: at, replacementEnd: at, selectionStart: 5, selectionEnd: 5 });
      const ends: string[] = [];
      view.dom.addEventListener("compositionend", (event) => { ends.push(event.data); });
      await down("reject");
      await frames(2);
      expect({ ends, on: view.focus().on, text: view.text() })
        .toEqual({ ends: ["zhong"], on: "拒绝", text: `${TEXT.slice(0, 3)}zhong${TEXT.slice(3)}` });
      await press.mouse.up();
    });
  });
});

describe("the card of the editor", () => {
  const editors: Editor[] = [];
  afterEach(() => {
    for (const editor of editors.splice(0)) {
      const host = editor.options.element as HTMLElement;
      editor.destroy();
      host.remove();
    }
  });
  const candidate = (overrides: Partial<BlockProposalProjection> = {}): BlockProposalProjection => ({ proposalId: ID,
    operationId: ID, revisionId: ID, blockId: BLOCK, sourceRunId: ID, sourceDecisionId: ID, text: TEXT, eligible: true,
    rejectEligible: true, expectedHeads: [ID], ...overrides });
  function open(cards: readonly BlockProposalProjection[]) {
    const host = document.createElement("div");
    document.body.append(host);
    const editor = new Editor({ element: host, extensions: storyosManuscriptExtensions(BLOCK, undefined, () => true),
      content: { type: "doc", content: [BLOCK, SECOND_BLOCK].map((id) => ({ type: "paragraph", attrs: { id },
        content: [{ type: "text", text: "Base" }] })) }, injectCSS: false, editorProps: storyosEditorProps(BLOCK) });
    editors.push(editor);
    projectBlockProposals(editor, cards);
    return editor.view.dom;
  }
  const drawing = (dom: HTMLElement) => [...dom.querySelectorAll(".block-proposal")].map((card) => card.outerHTML);

  it("keeps the focused button at each change, and shows what a new card shows", () => {
    const dom = open([candidate()]);
    const editor = editors[0]!;
    const reject = dom.querySelector<HTMLButtonElement>("button[data-proposal-reject]")!;
    reject.focus();
    for (const next of [{ inputRefused: true }, { earlierBase: true, revisionId: R2 }, { retryPending: true, eligible: false },
      { eligible: false, candidateEditable: false }, { retryRejection: true, conditionKind: "absent" },
      { withdrawEligible: true, copyEligible: true, eligible: false }, { text: "Another text.", revisionId: R3 }, {}]) {
      projectBlockProposals(editor, [candidate(next)]);
      expect({ next, kept: document.activeElement === reject, drawing: drawing(dom) })
        .toEqual({ next, kept: true, drawing: drawing(open([candidate(next)])) });
    }
  });

  // The button of a closed candidate does not become the button of the next one.
  it("draws a new card for another candidate of the paragraph, and for a removal", () => {
    const second = candidate({ proposalId: OTHER, operationId: OTHER, text: "Another text." });
    const removal = candidate({ removal: true, revisionId: R2, text: "", explanation: "说明" });
    const dom = open([candidate(), second]);
    for (const next of [second, candidate(), removal]) {
      const button = dom.querySelector<HTMLButtonElement>("button[data-proposal-accept]")!;
      button.focus();
      projectBlockProposals(editors[0]!, [next]);
      expect({ gone: !button.isConnected, focus: document.activeElement === document.body, drawing: drawing(dom) })
        .toEqual({ gone: true, focus: true, drawing: drawing(open([next])) });
    }
  });

  it("keeps the focused button when a candidate of another paragraph closes and opens", () => {
    const second = candidate({ proposalId: OTHER, operationId: OTHER, blockId: SECOND_BLOCK, expectedHeads: [ID, OTHER] });
    const dom = open([candidate(), second]);
    const button = dom.querySelector<HTMLButtonElement>(`[data-proposal-id="${OTHER}"] button[data-proposal-accept]`)!;
    button.focus();
    projectBlockProposals(editors[0]!, [{ ...second, expectedHeads: [OTHER] }]);
    expect(document.activeElement === button).toBe(true);
    projectBlockProposals(editors[0]!, [candidate(), second]);
    expect(document.activeElement === button).toBe(true);
  });
});
