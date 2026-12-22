import { Editor } from "@tiptap/core";
import { afterEach, beforeAll, describe, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { projectBlockProposals, type BlockProposalProjection } from "../../src/block-proposal-decoration.ts";
import type { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { storyosEditorProps, storyosManuscriptExtensions } from "../../src/manuscript-tiptap-adapter.ts";
import { applyImeComposition, applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import { P, PROPOSAL, openWorkspace, suggestBlockEdit, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { accepted, rejected, server, withdrawn } from "./decision-page-fake.ts";
import { frames } from "./frames.ts";
import { SECOND_BLOCK, THIRD_BLOCK, candidateFor, decisionControlsReady, openBlocksWorkspace, page, renderTab, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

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

beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

type Bundle = "atomic" | "independent";
const PARTS = [ID, "018f0000-0000-7001-8000-0000002541d1", "018f0000-0000-7001-8000-0000002541d2"] as const;
/** The part of the main Proposal on the paragraph `at`. */
const part = (operation: Proposal["operations"][number], at: 0 | 1 | 2) => ({ ...operation, operation_id: PARTS[at],
  manuscript_block_id: [BLOCK, SECOND_BLOCK, THIRD_BLOCK][at]!, ...at === 0 ? {} : { candidate_text: `Part ${at}.` } });

/**
 * The paragraphs Base, Second, and Third. Base and Second have a candidate each: of two Proposals, or with `bundle` of
 * one Proposal with two parts. 撤回 and 复制 show at a recovery conflict.
 */
async function withCards(control: Control, check: (view: View) => Promise<void>, bundle?: Bundle) {
  const test = await openBlocksWorkspace(3);
  const base = candidateFor(test.workspace);
  const main = { ...base, ...control === "withdraw" || control === "copy" ? { base_authoritative_revision_id: CONDITION,
    condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } } : {},
    ...bundle === undefined ? {} : { bundle_policy: bundle, operations: [part(base.operations[0]!, 0),
      part(base.operations[0]!, 1)] },
  } as Proposal;
  const other = { ...base, proposal_id: OTHER, revision_id: "018f0000-0000-7001-8000-0000002541b0",
    manuscript_block_id: SECOND_BLOCK, operations: base.operations.map((item) => ({ ...item,
      operation_id: "018f0000-0000-7001-8000-0000002541c1", manuscript_block_id: SECOND_BLOCK })) } as Proposal;
  const fake = server(test.workspace, main, [control === "accept" ? accepted({ kind: "applied" })
    : control === "withdraw" ? withdrawn({ kind: "resolved" }) : rejected({ kind: "resolved" })],
  bundle === undefined ? [other] : [], [],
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
  // Each end of a read of the list or of the Proposals in the display.
  const ends: string[] = [];
  let writing: ReturnType<typeof createEditorSessionWritingController>;
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, (bundle === undefined ? [main, other] : [main]).map((item) => ({ proposalId: item.proposal_id,
      runId: item.source.run_id, decisionId: item.source.decision_id })), fetchImpl, undefined, (made) => {
      writing = made;
      return { get refreshKey() { return props.refreshKey; }, get reportedAt() { return props.reportedAt; },
        onSuggestionReads: (read: string) => { ends.push(read); } };
    });
    try {
      const view = viewOf(tab, fake, control, decided, writing, async (id) => {
        props.reportedAt = new Map([[id, props.refreshKey += 1]]);
        await tab.rerender();
      }, other, ends);
      await decisionControlsReady(view.card);
      if (bundle === undefined) await decisionControlsReady(() => view.card(OTHER));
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
  report: (id: string) => Promise<void>, other: Proposal, ends: string[]) {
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
  /** The list answers, and the display has the answers of the list and of the Proposals. */
  const listed = async () => {
    if (fake.heldList() === 0) return;
    fake.releaseList();
    await expect.poll(() => ends).toEqual(expect.arrayContaining(["list", "proposals"]));
    await frames(2);
  };
  return { tab, dom, fake, card, button, decided, listed,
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
      ends.splice(0);
      fake.holdList(); fake.holdProposalRead();
      fake.releaseEdits();
      await expect.poll(() => [fake.heldList(), fake.heldProposalReads() > 0]).toEqual([1, true]);
      fake.releaseProposalRead();
      await revisionShown(ID, R2);
    },
    /** A Run makes the next Revision of the candidate, or of the other candidate, and its read answers before the list. */
    async revise(id: string, next: string | ((proposal: Proposal) => object) = TEXT) {
      ends.splice(0);
      fake.holdList(); fake.holdProposalRead();
      if (id !== ID) Object.assign(other, { revision_id: R3 });
      else if (typeof next === "string") fake.revise(R2, next);
      else fake.change((proposal) => ({ ...proposal, revision_id: R2, ...next(proposal) }) as Proposal);
      await report(id);
      await expect.poll(() => [fake.heldList(), fake.heldProposalReads()]).toEqual([1, 1]);
      fake.releaseProposalRead();
      await revisionShown(id, id === ID ? R2 : R3);
    },
    /** The end of each read and of each request of the writing controller. */
    async settled() { await listed(); await writing.flush(); await writing.whenIdle(); } };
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
      await view.listed();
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

type Part = { name: string; change: (proposal: Proposal) => object; all: boolean; one: boolean };
const [first, second] = [0, 1] as const;
const texts = (at: 0 | 1, text: string) => ({ operations }: Proposal) => ({ operations: operations.map((operation, index) =>
  index === at ? { ...operation, candidate_text: text } : operation) });
// `all`: a decision of each part goes. `one`: a decision of the pressed part goes.
const PART_CHANGES: Part[] = [
  { name: "no text", change: () => ({}), all: true, one: true },
  { name: "the text of the pressed part", change: texts(first, "Another text."), all: false, one: false },
  { name: "the text of another part", change: texts(second, "Another text."), all: false, one: true },
  { name: "a new part", change: ({ operations }) => ({ operations: [...operations, part(operations[0]!, 2)] }),
    all: false, one: true },
  { name: "a new part whose paragraph is not in the Chapter", change: ({ operations }) => ({ operations: [...operations,
    { ...part(operations[0]!, 2), manuscript_block_id: CONDITION }] }), all: false, one: true },
  { name: "the end of another part", change: ({ operations }) => ({ operations: operations.map((operation, index) =>
    index === second ? { ...operation, resolution: "rejected", reservation_state: "resolved" } : operation) }),
  all: false, one: true },
];
it.each(PART_CHANGES.flatMap((row) => ([["accept", "atomic"], ["reject", "atomic"], ["withdraw", "atomic"],
  ["withdraw", "independent"], ["accept", "independent"], ["reject", "independent"]] as const).map(([control, bundle]) =>
  ({ change: row.name, control, bundle, next: row.change,
    goes: bundle === "atomic" || control === "withdraw" ? row.all : row.one }))))(
  "compares each part that $control covers, $bundle, when the press gets $change", async ({ control, bundle, next, goes }) => {
    await withCards(control, async (view) => {
      await press.mouse.down(control);
      await view.revise(ID, next);
      await press.mouse.up();
      if (goes) await expect.poll(view.fake.heldAnswers).toBe(1);
      else await expect.poll(view.statuses).toContain(CHANGED);
      await view.settled();
      expect({ decided: view.decided, challenges: view.fake.challengeKeys.length })
        .toEqual(goes ? { decided: [R2], challenges: 1 } : { decided: [], challenges: 0 });
    }, bundle);
  });

it("compares both parts when a Growth makes one part atomic in the press", async () => {
  await withCards("accept", async (view) => {
    await press.mouse.down("accept");
    await view.revise(ID, ({ operations }) => ({ bundle_policy: "atomic", operations: [...operations, part(operations[0]!, 2)] }));
    await press.mouse.up();
    await expect.poll(view.statuses).toContain(CHANGED);
    await view.settled();
    expect(view.decided).toEqual([]);
  });
});

it.each([["Space", " "], ["Enter", "{Enter}"]])("keeps the text of a press with the mouse at %s in the text", async (_key, keys) => {
  await withCards("accept", async (view) => {
    // The other candidate of this paragraph refuses the key, so no Author Edit goes.
    await view.caretInSecond();
    await press.mouse.down("accept");
    await view.revise(ID, "Another text.");
    await userEvent.keyboard(keys);
    await press.mouse.up();
    await expect.poll(view.statuses).toContain(CHANGED);
    await view.settled();
    expect(view.decided).toEqual([]);
  });
});

it("takes the text at Enter after a press that the author released outside the editor", async () => {
  await withCards("accept", async (view) => {
    const outside = Object.assign(document.createElement("p"), { textContent: "outside" });
    view.tab.host.append(outside);
    await press.mouse.down("accept");
    await userEvent.hover(outside);
    await press.mouse.up();
    await view.revise(ID, "Another text.");
    await view.listed();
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
    await view.listed();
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

  /** Presses at `selector`, gives the cards, releases, and gives the words of each clicked button. */
  async function pressDuring(dom: HTMLElement, selector: string, cards: readonly BlockProposalProjection[], by: By = "mouse") {
    const clicked: (string | null | undefined)[] = [];
    dom.addEventListener("click", (event) => { clicked.push((event.target as Element).closest("button")?.textContent); });
    if (by === "Space") dom.querySelector<HTMLElement>(selector)!.focus();
    await applyTrustedInput(by === "Space" ? { operation: "space_down" } : { operation: "pointer_down", selector });
    projectBlockProposals(editors[0]!, cards);
    await press[by].up();
    await frames(1);
    return clicked.filter((words) => words !== undefined);
  }
  it.each([
    // 拒绝 takes the place of 接受, so the pointer is then beside it.
    { name: "拒绝 while 接受 goes away", selector: "[data-proposal-reject]", next: { eligible: false }, clicked: [] },
    { name: "接受, which goes away", selector: "[data-proposal-accept]", next: { eligible: false }, clicked: [] },
    { name: "the symbol of 接受, which becomes 重试接受", selector: "[data-proposal-accept]", symbol: true,
      next: { eligible: false, retryPending: true }, clicked: ["重试接受"] },
    { name: "the symbol of 接受 at a new revision", selector: "[data-proposal-accept]", symbol: true,
      next: { revisionId: R2 }, clicked: ["接受"] },
  ])("gives the click of a press on $name", async ({ selector, symbol, next, clicked }) => {
    const dom = open([candidate()]);
    // `pointer_down` presses near the left edge of the button, and with no padding the symbol is there.
    if (symbol === true) dom.querySelector<HTMLElement>(selector)!.style.padding = "0";
    expect(await pressDuring(dom, selector, [candidate(next)])).toEqual(clicked);
  });

  // The cards below a closed card move up, so the pointer is then beside the button of the press.
  it.each([
    { name: "another paragraph", blockId: SECOND_BLOCK, by: "Space" as const, clicked: ["接受"], kept: true },
    { name: "another paragraph", blockId: SECOND_BLOCK, by: "mouse" as const, clicked: [], kept: true },
    { name: "the same paragraph", blockId: BLOCK, by: "mouse" as const, clicked: [], kept: false },
  ])("records a press with $by while the earlier candidate of $name closes", async ({ blockId, by, clicked, kept }) => {
    const second = candidate({ proposalId: OTHER, operationId: OTHER, blockId, expectedHeads: [ID, OTHER] });
    const dom = open([candidate(), second]);
    const button = dom.querySelector(`[data-proposal-id="${OTHER}"] [data-proposal-accept]`)!;
    expect({ clicked: await pressDuring(dom, `[data-proposal-id="${OTHER}"] [data-proposal-accept]`,
      [{ ...second, expectedHeads: [OTHER] }], by), kept: button.isConnected }).toEqual({ clicked, kept });
  });

  it("keeps the pair under the pointer when another candidate gets a revision", async () => {
    const second = candidate({ proposalId: OTHER, operationId: OTHER, blockId: SECOND_BLOCK });
    const dom = open([candidate({ text: "Base new" }), second]);
    await userEvent.hover(dom.querySelector(".proposal-change-mark")!);
    const shown = () => dom.querySelectorAll(".proposal-change-pair").length;
    await expect.poll(shown).toBeGreaterThan(0);
    const before = shown();
    projectBlockProposals(editors[0]!, [candidate({ text: "Base new", expectedHeads: [ID, R2] }), { ...second, revisionId: R2 }]);
    await frames(10);
    expect(shown()).toBe(before);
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

describe("in the full workspace", () => {
  useArrivalWorkspace();
  /** Chapter A with the candidate on its first paragraph, and with no candidate on its second one. */
  async function open(prepare: (fake: Parameters<NonNullable<Parameters<typeof openWorkspace>[0]>>[0]) => void = () => {}) {
    const workspace = await openWorkspace((fake) => {
      fake.texts[CHAPTER] = { ...fake.texts[CHAPTER]!, body: "Base\nSecond", blocks: [
        { manuscript_block_id: BLOCK, text: "Base" }, { manuscript_block_id: SECOND_BLOCK, text: "Second" }] };
      fake.acceptEdits = true;
      suggestBlockEdit(fake, { base_authoritative_revision_id: CONDITION, condition_refs: [CONDITION],
        source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } });
      prepare(fake);
    });
    await expect.poll(() => document.querySelector("button[data-proposal-copy]")?.checkVisibility()).toBe(true);
    const second = workspace.editor().querySelectorAll(":scope > p")[1]!;
    workspace.editor().focus();
    getSelection()!.collapse(second.firstChild!, 3);
    document.dispatchEvent(new Event("selectionchange"));
    await frames(1);
    return { workspace, second };
  }
  const copied = () => expect.poll(() => document.querySelector("[data-proposal-decision]")?.textContent).toContain("已复制候选文字。");
  const copy = () => applyTrustedInput({ operation: "pointer_down", selector: "button[data-proposal-copy]" });

  it("pastes at the caret after 复制 with the mouse", async () => {
    await updateClipboardPermission({ action: "grant" });
    const { workspace } = await open();
    await copy();
    await press.mouse.up();
    await copied();
    await applyTrustedInput({ operation: "paste" });
    expect(workspace.editor().querySelectorAll(":scope > p")[1]!.textContent).toBe(`Sec${TEXT}ond`);
    await expect.poll(() => workspace.server.texts[CHAPTER]!.body).toBe(`Base\nSec${TEXT}ond`);
    await expect.poll(workspace.saveState).toBe("saved");
  });

  // The card of the selected text shows for a selection in a focused editor.
  it("keeps the selection, and shows its card again after 复制 and not after 拒绝", async () => {
    await updateClipboardPermission({ action: "grant" });
    const { workspace } = await open((fake) => {
      fake.routes.set(`POST ${P}/proposals/${PROPOSAL}/rejections`, async (init) => {
        Reflect.deleteProperty(fake.lists, CHAPTER);
        return jsonResponse(await rejectionAnswer(String(init?.body), new Headers(init?.headers).get("idempotency-key") ?? "",
          { partition: { project_scope: { owner_user_id: OWNER, project_id: PROJECT } },
            session: { base_snapshot: { chapter_id: CHAPTER } } }, PROPOSAL));
      });
    });
    const shown = () => ({ card: document.querySelector("[data-selection-card]") !== null, selected: getSelection()!.toString() });
    await userEvent.keyboard("{Shift>}{ArrowRight}{ArrowRight}{/Shift}");
    await expect.poll(shown).toEqual({ card: true, selected: "on" });
    await copy();
    await expect.poll(shown).toEqual({ card: false, selected: "on" });
    await press.mouse.up();
    await copied();
    await expect.poll(shown).toEqual({ card: true, selected: "on" });
    await applyTrustedInput({ operation: "pointer_down", selector: "button[data-proposal-reject]" });
    await press.mouse.up();
    await expect.poll(() => workspace.server.answered.some((name) => name.endsWith("/rejections"))).toBe(true);
    await expect.poll(() => document.querySelector(".block-proposal")).toBeNull();
    expect(shown().card).toBe(false);
  });
});
