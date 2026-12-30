import { expect } from "vitest";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { createChapterHistories } from "../../src/chapter-edit-history.ts";
import type { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { accepted, rejected, server, withdrawn, type Planned } from "./decision-page-fake.ts";
import { frames } from "./frames.ts";
import { SECOND_BLOCK, THIRD_BLOCK, candidateFor, decisionControlsReady, openBlocksWorkspace, page, renderTab, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";
import { BLOCK } from "./scenario.ts";

// The cards of the tests of issue 2541, with real presses on their buttons.
type Writing = ReturnType<typeof createEditorSessionWritingController>;
export const ID = proposalFixture.proposal.proposal_id;
export const OTHER = "018f0000-0000-7001-8000-0000002541a1";
export const OTHER_OPERATION = "018f0000-0000-7001-8000-0000002541c1";
export const [R2, R3] = ["018f0000-0000-7001-8000-0000002541b2", "018f0000-0000-7001-8000-0000002541b3"];
export const CONDITION = "018f0000-0000-7001-8000-0000002541b4";
export const REF: string = "proposal_recovery_conflict_ref";
export const TEXT = proposalFixture.proposal.operations[0]!.candidate_text;
export const CHANGED = "候选文字已变化。请检查当前版本。";
export const ROUTE = { accept: "acceptances", reject: "rejections", withdraw: "withdrawals", copy: "" } as const;
export type Control = keyof typeof ROUTE;

export type Bundle = "atomic" | "independent";
export const PARTS = [ID, "018f0000-0000-7001-8000-0000002541d1", "018f0000-0000-7001-8000-0000002541d2"] as const;
/** The part of the main Proposal on the paragraph `at`. */
export const part = (operation: Proposal["operations"][number], at: 0 | 1 | 2) => ({ ...operation, operation_id: PARTS[at],
  manuscript_block_id: [BLOCK, SECOND_BLOCK, THIRD_BLOCK][at]!, ...at === 0 ? {} : { candidate_text: `Part ${at}.` } });

/**
 * The paragraphs Base, Second, and Third. Base and Second have a candidate each: of two Proposals, or with `bundle` of
 * one Proposal with two parts. 撤回 and 复制 show at a recovery conflict.
 */
export async function withCards(control: Control, check: (view: View) => Promise<void>, bundle?: Bundle,
  options: { answers?: Planned[]; holdDecisions?: true; refuseEdits?: true; noConflict?: true; otherConflict?: boolean;
    revisions?: string[]; onAccepted?: () => Promise<void> } = {}) {
  const test = await openBlocksWorkspace(3);
  const base = candidateFor(test.workspace);
  const conflict = { base_authoritative_revision_id: CONDITION, condition_refs: [CONDITION],
    source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } };
  const main = { ...base, ...(control === "withdraw" || control === "copy") && !options.noConflict ? conflict : {},
    ...bundle === undefined ? {} : { bundle_policy: bundle, operations: [part(base.operations[0]!, 0),
      part(base.operations[0]!, 1)] },
  } as Proposal;
  const other = { ...base, ...options.otherConflict === true ? conflict : {}, proposal_id: OTHER, revision_id: "018f0000-0000-7001-8000-0000002541b0",
    manuscript_block_id: SECOND_BLOCK, operations: base.operations.map((item) => ({ ...item,
      operation_id: OTHER_OPERATION, manuscript_block_id: SECOND_BLOCK })) } as Proposal;
  const fake = server(test.workspace, main, options.answers ?? [control === "accept" ? accepted({ kind: "applied" })
    : control === "withdraw" ? withdrawn({ kind: "resolved" }) : rejected({ kind: "resolved" })],
  bundle === undefined ? [other] : [],
  { holdAnswers: true, holdEdits: true, revisions: options.revisions ?? [R2], ...options.holdDecisions ? { holdDecisions: true } : {},
    ...options.refuseEdits ? { refuseEdits: true } : {} });
  // The Proposal Revision of each decision command.
  const decided: string[] = [];
  // The Operations that each 接受 and 拒绝 selected.
  const selected: string[][] = [];
  const send = fake.fetchImpl;
  const fetchImpl: typeof fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    if (/\/(acceptances|rejections|withdrawals)$/.test(url)) {
      const body = String(init?.body);
      decided.push(/"proposal_revision_id":"([^"]+)"/.exec(body)?.[1] ?? "no revision");
      const ids = /"selected_(?:pending_)?operation_ids":(\[[^\]]*\])/.exec(body)?.[1];
      if (ids !== undefined) selected.push(JSON.parse(ids) as string[]);
    }
    return send(input, init);
  };
  const props = { refreshKey: 0, reportedAt: new Map<string, number>() };
  // Each end of a read of the list or of the Proposals in the display.
  const ends: string[] = [];
  const list: { heads: readonly string[] | undefined } = { heads: undefined };
  let writing: Writing;
  const histories = createChapterHistories(() => ({ confirmed: undefined, entries: [] }));
  const history = histories.of(test.workspace.session.base_snapshot.chapter_id).edits;
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, (bundle === undefined ? [main, other] : [main]).map((item) => ({ proposalId: item.proposal_id,
      runId: item.source.run_id, decisionId: item.source.decision_id })), fetchImpl, options.onAccepted, (made) => {
      writing = made;
      return { history, histories, get refreshKey() { return props.refreshKey; }, get reportedAt() { return props.reportedAt; },
        onSuggestionReads: (read: string, state: "reads" | "answered" | "failed") => { if (state !== "reads") ends.push(read); },
        startSuggestionRead: () => (heads: readonly string[] | undefined) => { list.heads = heads; } };
    });
    try {
      const view = viewOf(tab, fake, control, decided, writing, async (id) => {
        props.reportedAt = new Map([[id, props.refreshKey += 1]]);
        await tab.rerender();
      }, other, ends, list, selected);
      await decisionControlsReady(view.card);
      if (bundle === undefined) await decisionControlsReady(() => view.card(OTHER));
      await check(view);
      expect({ unexpected: fake.unexpected, failures: tab.failures.map(String) }).toEqual({ unexpected: [],
        failures: options.refuseEdits ? ["Error: Author Edit requires attention"] : [] });
    } finally {
      await tab.unmount(); fake.release(); fake.releaseEdits(); fake.releaseAnswers(); fake.releaseList(); fake.releaseProposalRead();
      await test.close();
    }
  });
}
export type View = ReturnType<typeof viewOf>;

function viewOf(tab: Awaited<ReturnType<typeof renderTab>>, fake: ReturnType<typeof server>, control: Control,
  decided: string[], writing: Writing,
  report: (id: string) => Promise<void>, other: Proposal, ends: string[],
  list: { readonly heads: readonly string[] | undefined }, selected: string[][]) {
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
    await tab.rerender();
  };
  return { tab, dom, fake, card, button, decided, selected, report, listed,
    /** The number of decisions that did not end. */
    running: tab.decisions,
    /** What a structural command, for example a switch of the Chapter, gets now. */
    quiet: async () => (await writing.runAfterQuiesce(async () => undefined)).kind,
    /** The display has an answer of the list. */
    listAnswered: () => ends.includes("list"),
    /** The decision that the click started ended, and the page has its result. */
    async ended() { await expect.poll(tab.decisions).toBe(0); if (tab.host.isConnected) await tab.rerender(); },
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
    /** Types at the start of the text of the card of `operationId`. */
    async typeIn(operationId: string, text: string) {
      place(tab.host.querySelector(`[data-proposal-operation-id="${operationId}"] .block-proposal-text`)!.firstChild!, 0);
      await frames(1);
      await applyTrustedInput({ operation: "insert_text", text });
    },
    /** The end of the third paragraph, which has no candidate. */
    caretInThird: () => {
      const node = [...dom.querySelectorAll(":scope > p")].at(-1)!.firstChild!;
      place(node, node.textContent!.length);
      return frames(1);
    },
    async typeInThird(text: string) {
      await this.caretInThird();
      await applyTrustedInput({ operation: "insert_text", text });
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
    /** A Run makes the next Revision of the other candidate while a decision on it waits, and the display has the two reads. */
    async reviseAway(text: string) {
      ends.splice(0);
      Object.assign(other, { revision_id: R3, operations: other.operations.map((item) => ({ ...item, candidate_text: text })) });
      await report(OTHER);
      await expect.poll(() => [...new Set(ends)].sort()).toEqual(["list", "proposals"]);
      await tab.rerender();
    },
    /**
     * A Run makes the next Revision of the candidate. The display has the new head of the list, and its read of the
     * Proposal waits.
     */
    async listAhead(next: string | ((proposal: Proposal) => object) = TEXT) {
      fake.holdProposalRead();
      if (typeof next === "string") fake.revise(R2, next);
      else fake.change((proposal) => ({ ...proposal, revision_id: R2, ...next(proposal) }) as Proposal);
      await report(ID);
      await expect.poll(() => list.heads).toContain(`${ID}@${R2}`);
      expect(fake.heldProposalReads()).toBe(1);
    },
    /** The display reads the list and the Proposal again, and has the two answers. */
    async readAgain() {
      fake.releaseProposalRead();
      ends.splice(0);
      await report(ID);
      await expect.poll(() => ends).toEqual(expect.arrayContaining(["list", "proposals"]));
      await tab.rerender();
    },
    /** Another source closed the Proposal, and the display has the list without it. */
    async closed() {
      fake.supersede();
      await report(ID);
      await expect.poll(() => list.heads?.some((head) => head.startsWith(ID))).toBe(false);
    },
    /** Another source opens a Proposal of the paragraph `block`, and the display has the list with it. */
    async opened(block: string) {
      const proposal = { ...other, proposal_id: "018f0000-0000-7001-8000-0000002541e1",
        revision_id: "018f0000-0000-7001-8000-0000002541e2", manuscript_block_id: block,
        operations: other.operations.map((item) => ({ ...item, operation_id: "018f0000-0000-7001-8000-0000002541e3",
          manuscript_block_id: block, candidate_text: "New." })) };
      fake.open(proposal);
      ends.splice(0);
      await report(proposal.proposal_id);
      await expect.poll(() => ends).toContain("list");
      await tab.rerender();
      return proposal.proposal_id;
    },
    /** The end of each read and of each request of the writing controller. */
    async settled() { await listed(); await writing.flush(); await writing.whenIdle(); } };
}

export const press = { mouse: { down: (control: Control) => applyTrustedInput({ operation: "pointer_down",
  selector: `[data-proposal-id="${ID}"] button[data-proposal-${control}]` }),
up: () => applyTrustedInput({ operation: "pointer_up" }) },
Space: { down: async (control: Control) => {
  document.querySelector<HTMLButtonElement>(`[data-proposal-id="${ID}"] button[data-proposal-${control}]`)!.focus();
  await applyTrustedInput({ operation: "space_down" });
}, up: () => applyTrustedInput({ operation: "space_up" }) } };
export type By = keyof typeof press;
export const BY: By[] = ["mouse", "Space"];
