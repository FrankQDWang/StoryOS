import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { act } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import acceptanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/accept-proposal.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { FirstLine } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { TimerHandle } from "../../src/challenge-admission-wait.ts";
import type { EditorSessionWritingController } from "../../src/editor-session-writing.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { WAIT_MESSAGE } from "../../src/proposal-decision-status.tsx";
import { addDraftReferences, clearDraftReferences, draftEntries, removeDraftReference }
  from "../../src/selection-reference-draft.ts";
import { applyTrustedInput, updateClipboardPermission } from "../support/browser-command-client.ts";
import { accepted, rejected, server, withdrawn, type Answer, type ChallengeAnswer, type FakeOptions, type Planned }
  from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { SECOND_BLOCK, candidateFor, decisionControlsReady, openBlocksWorkspace, page, renderTab, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";
import { BLOCK } from "./scenario.ts";

// A reject, a withdrawal, and an accept of a Proposal show at the click (ADR 0123, #2295, #2296): the candidate goes
// before the answer.

type Route = "rejections" | "withdrawals" | "acceptances";
type Fake = ReturnType<typeof server>;
const ID = proposalFixture.proposal.proposal_id;
const FIRST_OPERATION = proposalFixture.proposal.operations[0]!.operation_id;
const REVISED = "018f0000-0000-7001-8000-000000229501";
const CONDITION = "018f0000-0000-7001-8000-000000229502";
const SECOND_OPERATION = "018f0000-0000-7001-8000-000000229503";
const ELSEWHERE = "018f0000-0000-7001-8000-000000229504";
const STALE = { kind: "refused", reason: "stale_proposal_revision" };
const RECOVERY = "候选文字的恢复材料冲突，正文保持不变。";
const REJECT_REFUSED = "此次拒绝未生效，请检查当前候选文字。";
const ACCEPTED = "已接受，正文已更新。";
const CANDIDATE = proposalFixture.proposal.operations[0]!.candidate_text;

/** A Proposal that the author can withdraw: its condition is a recovery conflict. */
const REF: string = "proposal_recovery_conflict_ref";
const withdrawable = (proposal: Proposal) => ({ ...proposal, base_authoritative_revision_id: CONDITION,
  condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } }) as Proposal;

/** A Proposal with one Operation on each Block of a workspace with two Blocks. */
const twoOperations = (workspace: EditorReadyState, bundle: "atomic" | "independent") => {
  const base = candidateFor(workspace);
  const [first] = base.operations;
  return { ...base, bundle_policy: bundle, operations: [{ ...first!, manuscript_block_id: BLOCK },
    { ...first!, operation_id: SECOND_OPERATION, manuscript_block_id: SECOND_BLOCK, candidate_text: "Second." }],
  } as Proposal;
};

/** The display of `proposal`, with each page that it showed, and a click on a control of one of its cards. */
async function shown(workspace: EditorReadyState, proposal: Proposal, fake: Fake,
  props: Parameters<typeof renderTab>[4] = {}, onAccepted: Parameters<typeof renderTab>[3] = async () => {}) {
  const tab = await renderTab(workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id }], fake.fetchImpl, onAccepted, props);
  const pages: string[] = [];
  const observer = new MutationObserver(() => {
    const now = JSON.stringify(page(tab.host));
    if (pages.at(-1) !== now) pages.push(now);
  });
  observer.observe(tab.host, { subtree: true, childList: true, attributes: true, characterData: true });
  const card = (operation = FIRST_OPERATION) => tab.host.querySelector<HTMLElement>(
    `.block-proposal[data-proposal-id="${proposal.proposal_id}"][data-proposal-operation-id="${operation}"]`);
  const click = async (control: "reject" | "withdraw" | "accept", operation = FIRST_OPERATION) => {
    const button = card(operation)?.querySelector<HTMLButtonElement>(`button[data-proposal-${control}]`);
    if (button === null || button === undefined) {
      throw new Error(`No ${control} control: ${JSON.stringify(page(tab.host))}`);
    }
    await act(async () => { button.click(); });
  };
  await decisionControlsReady(card);
  return { tab, card, click, pages: () => pages.map((item) => JSON.parse(item) as ReturnType<typeof page>),
    operations: () => [...tab.host.querySelectorAll(".block-proposal[data-proposal-operation-id]")]
      .map((item) => item.getAttribute("data-proposal-operation-id")),
    async unmount() { observer.disconnect(); await tab.unmount(); } };
}
type View = Awaited<ReturnType<typeof shown>>;

/** Waits until the page has read the Proposal after the last command of `route`. */
async function ended(fake: Fake, route: Route) {
  await expect.poll(() => {
    const sent = fake.requests.flatMap((request, index) => request.endsWith(`/${route}`) ? [index] : []);
    return sent.length > 0 && fake.requests.slice(sent.at(-1)! + 1)
      .some((request) => request.startsWith("GET") && request.endsWith(`/proposals/${ID}`));
  }).toBe(true);
}

/** The number of decision commands that the fake answered. */
const answered = (fake: Fake) => fake.events.filter((event) => event.startsWith("command")).length;

/** Each page from the click to now that shows a card or a status. */
const shownFromClick = (view: View, atClick: number) => [...view.pages().slice(atClick), page(view.tab.host)]
  .map(({ cards, statuses }) => ({ cards, statuses }))
  .filter((item) => item.cards.length > 0 || item.statuses.length > 0);

/** Types `text` at the end of the candidate of `operation`, and waits until the Author Edit of the text is held. */
async function typeInCandidate(view: View, fake: Fake, operation: string, text: string) {
  const node = view.card(operation)!.querySelector(".block-proposal-text")!;
  view.tab.host.querySelector<HTMLElement>("[data-manuscript-editor]")!.focus();
  window.getSelection()!.setBaseAndExtent(node.firstChild!, node.textContent!.length, node.firstChild!,
    node.textContent!.length);
  document.dispatchEvent(new Event("selectionchange"));
  await applyTrustedInput({ operation: "insert_text", text });
  await expect.poll(fake.heldEdits).toBe(1);
}

/**
 * Runs `check` with the display of a new workspace and the fake of `decision-page-fake.ts`, whose decision Challenges
 * wait until `release`. Each test ends with no request that the fake does not serve.
 */
async function withDisplay(proposal: (workspace: EditorReadyState) => Proposal, answers: Planned[],
  check: (view: View, fake: Fake, workspace: EditorReadyState) => Promise<void>,
  options: { two?: true; firstLines?: FirstLine[]; challenges?: ChallengeAnswer[]; fake?: FakeOptions;
    props?: Parameters<typeof renderTab>[4]; references?: true; onAccepted?: Parameters<typeof renderTab>[3];
    others?: (workspace: EditorReadyState) => Proposal[] } = {}) {
  const test = options.two ? await openBlocksWorkspace(2, undefined, options.firstLines)
    : await openJournalAppendTestWorkspace();
  const shownProposal = proposal(test.workspace);
  const fake = server(test.workspace, shownProposal, answers, options.others?.(test.workspace) ?? [],
    options.challenges ?? [],
    { holdDecisions: true, ...options.fake });
  await withActEnvironment(async () => {
    // As the app does (stage1-view.tsx), the editor tracks the references of the message draft.
    const references = { referenceSource: { scope: test.workspace.partition.project_scope,
      chapterId: test.workspace.session.base_snapshot.chapter_id,
      revisionId: test.workspace.session.base_snapshot.authoritative_head_revision_id, saved: false } };
    // A getter of `props` stays a getter, so each render reads its value.
    const view = await shown(test.workspace, shownProposal, fake, options.references
      ? Object.defineProperties({}, { ...Object.getOwnPropertyDescriptors(options.props ?? {}),
        ...Object.getOwnPropertyDescriptors(references) })
      : options.props ?? {}, options.onAccepted);
    try {
      await check(view, fake, test.workspace);
      expect({ unexpected: fake.unexpected, failures: view.tab.failures }).toEqual({ unexpected: [], failures: [] });
    } finally {
      // A held Challenge keeps the decision lock of the Proposal, which a later test of this file needs.
      await view.unmount(); fake.releaseEdits(); fake.release(); fake.releaseAnswers(); await test.close();
    }
  });
}

it.each([
  { route: "rejections" as const, control: "reject" as const },
  { route: "withdrawals" as const, control: "withdraw" as const },
])("takes the candidate of a Proposal with a condition away at the click of $control, over the reads during the "
  + "wait and the pages after the resolved answer", async ({ route, control }) => {
  let refreshKey = 0;
  await withDisplay((workspace) => withdrawable(candidateFor(workspace)),
    [route === "rejections" ? rejected({ kind: "resolved" }) : withdrawn({ kind: "resolved" })],
    async (view, fake, workspace) => {
      await view.click(control);
      const atClick = view.pages().length;
      await expect.poll(fake.held).toBe(1);
      // A list read answers during the wait with the Proposal of the click.
      const list = `/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
      const from = fake.requests.length;
      refreshKey = 1;
      await view.tab.rerender();
      await expect.poll(() => fake.requests.slice(from).filter((request) => request.startsWith("GET")
        && request.endsWith(list)).length).toBe(1);
      // The page during the wait, also when no change of the page records it.
      expect(shownFromClick(view, atClick)).toEqual([]);
      fake.release();
      await ended(fake, route);
      // `正在同步正文。` comes only from a read after the settlement, which shows no pending Operation: it is the
      // status of `main` while the acceptance check runs.
      expect(shownFromClick(view, atClick).filter((item) => item.cards.length > 0
        || item.statuses.some(([, text]) => text !== "正在同步正文。"))).toEqual([]);
    }, { props: { get refreshKey() { return refreshKey; } } });
});

// Each end that is not resolved: the candidate shows again with the page of that end. A Withdrawal that did not change
// the Proposal shows its sentence after the sentence of the condition (#2295, decision of the coordinator).
const unconfirmed = (route: Route) => route === "rejections"
  ? { controls: [[ID, "重试拒绝"]], editable: "false",
    statuses: [[ID, "拒绝结果尚未确认。请重试同一操作。重试拒绝", ["重试拒绝"]]] }
  : { controls: [[ID, "拒绝"], [ID, "复制"]], statuses: [[ID, "撤回结果尚未确认。请重试同一操作。重试撤回", ["重试撤回"]]] };
const condition = (sentence: string) => ({ statuses: [[ID, `${RECOVERY}${sentence}`, []]] });
it.each([
  { route: "rejections" as const, name: "conflicted", answers: [{ kind: "conflicted", reason: "changed_head" }],
    after: { statuses: [[ID, "正文已变化，拒绝结果请检查。", []]] } },
  { route: "rejections" as const, name: "refused", answers: [{ kind: "refused", reason: "not_eligible" }],
    after: { statuses: [[ID, REJECT_REFUSED, []]] } },
  { route: "rejections" as const, name: "a 503", answers: ["503"], after: unconfirmed("rejections") },
  { route: "rejections" as const, name: "no answer", answers: ["lost", "lost"], after: unconfirmed("rejections") },
  { route: "withdrawals" as const, name: "conflicted", answers: [{ kind: "conflicted", reason: "changed_head" }],
    after: condition("正文已变化，撤回未完成。") },
  { route: "withdrawals" as const, name: "no effect", answers: [{ kind: "no_effect", reason: "closure_not_open" }],
    after: condition("此次撤回没有改变候选文字。") },
  { route: "withdrawals" as const, name: "refused", answers: [{ kind: "refused", reason: "wrong_admission" }],
    after: condition("撤回未生效，请检查当前候选文字。") },
  { route: "withdrawals" as const, name: "a 503", answers: ["503"], after: unconfirmed("withdrawals") },
  { route: "withdrawals" as const, name: "no answer", answers: ["lost"], after: unconfirmed("withdrawals") },
] as { route: Route; name: string; answers: Answer[]; after: object }[])(
  "shows the candidate of a $route again at the end $name, with the sentence of that end", async ({ route, answers,
    after }) => {
  await withDisplay((workspace) => route === "withdrawals" ? withdrawable(candidateFor(workspace))
    : candidateFor(workspace), answers.map((answer): Planned => [route, answer]), async (view, fake) => {
    const before = page(view.tab.host);
    await view.click(route === "rejections" ? "reject" : "withdraw");
    await expect.poll(fake.held).toBe(1);
    expect(page(view.tab.host)).toMatchObject({ cards: [], statuses: [] });
    fake.release();
    await expect.poll(() => ({ commands: answered(fake), page: page(view.tab.host) }))
      .toEqual({ commands: answers.length, page: { ...before, ...after } });
  });
});

it.each(["reject", "accept"] as const)("shows the candidate on each page from a click of %s that an incomplete input "
  + "refuses", async (control) => {
  await withDisplay(candidateFor, [], async (view, fake) => {
    const atClick = view.pages().length;
    await view.click(control);
    await expect.poll(() => page(view.tab.host).statuses).toEqual([[ID, "请先完成当前输入。", []]]);
    const pages = [...view.pages().slice(atClick), page(view.tab.host)];
    expect({ cards: pages.map((item) => item.cards), posts: fake.requests.filter((item) => item.startsWith("POST")) })
      .toEqual({ cards: pages.map(() => [ID]), posts: [] });
  }, { props: (writing) => ({ writing: { ...writing, hasIncompleteInput: () => true } }) });
});

it.each(["reject", "accept"] as const)("shows the candidate again with the refusal of a %s before its unsaved "
  + "candidate text is saved", async (control) => {
  // After the click, the save gives a projection with input that is not settled.
  let unsaved = false;
  let saved!: () => void;
  const save = new Promise<void>((resolve) => { saved = resolve; });
  await withDisplay(candidateFor, [], async (view, fake) => {
    const before = page(view.tab.host);
    unsaved = true;
    const earlier = blockTexts(view);
    await view.click(control);
    expect(acceptPage(view)).toMatchObject({ cards: [], statuses: control === "accept" ? [[ID, ACCEPTED, []]] : [],
      texts: control === "accept" ? [CANDIDATE] : earlier });
    await act(async () => { saved(); });
    await expect.poll(() => page(view.tab.host).statuses.length).toBe(1);
    expect(blockTexts(view)).toEqual(earlier);
    // The text is saved after the refusal, so the controls are available again.
    unsaved = false;
    await view.tab.rerender();
    await expect.poll(() => page(view.tab.host).editable).toBe("true");
    expect({ page: page(view.tab.host), posts: fake.requests.filter((request) => request.startsWith("POST")) })
      .toEqual({ page: { ...before, statuses: [[ID, "请先保存候选文字。", []]] }, posts: [] });
  }, { props: (writing) => {
    let base: ReturnType<typeof writing.snapshot> | undefined;
    let given: ReturnType<typeof writing.snapshot> | undefined;
    return { writing: { ...writing,
      flush: () => unsaved ? save : writing.flush(),
      snapshot: () => {
        const now = writing.snapshot();
        if (!unsaved) return now;
        if (now !== base) {
          base = now;
          given = { ...now, projection: { ...now.projection, unsettled_intent_count: 1 } };
        }
        return given!;
      } } };
  } });
});

it("keeps the candidate away while the save before a reject makes a new Proposal Revision, and shows it with the "
  + "refusal of the stale Revision", async () => {
  await withDisplay(candidateFor, [rejected(STALE)], async (view, fake) => {
    await typeInCandidate(view, fake, FIRST_OPERATION, "!");
    await view.click("reject");
    const atClick = view.pages().length;
    fake.releaseEdits();
    await expect.poll(fake.held).toBe(1);
    await expect.poll(() => fake.requests.filter((request) => request.startsWith("GET")
      && request.endsWith(`/proposals/${ID}`)).length).toBeGreaterThan(1);
    // Each page from the click to now: the candidate of each Revision is away, and the status tells nothing.
    expect(shownFromClick(view, atClick)).toEqual([]);
    fake.release();
    await ended(fake, "rejections");
    // The status shows before the controls and the input of the next checks (issue 2313).
    await expect.poll(() => ({ page: page(view.tab.host),
      text: view.card()?.querySelector(".block-proposal-text")?.textContent,
      revision: view.card()?.getAttribute("data-proposal-revision-id") }))
      .toEqual({ page: { cards: [ID], controls: [[ID, "接受"], [ID, "拒绝"]], editable: "true",
        statuses: [[ID, REJECT_REFUSED, []]] }, text: `${proposalFixture.proposal.candidate_text}!`, revision: REVISED });
  }, { fake: { holdEdits: true, revisions: [REVISED] } });
});

// A Proposal Revision is of the whole Proposal: the save of the text of one Operation makes the next Revision of each.
it.each([
  { name: "an atomic reject of both Operations", bundle: "atomic" as const, operation: FIRST_OPERATION, away: [] },
  { name: "a reject of the other Operation", bundle: "independent" as const, operation: SECOND_OPERATION,
    away: [FIRST_OPERATION] },
])("keeps each candidate of $name away while the save of the first Operation makes a new Revision", async ({
  bundle, operation, away }) => {
  await withDisplay((workspace) => twoOperations(workspace, bundle), [rejected(STALE)], async (view, fake) => {
    await typeInCandidate(view, fake, FIRST_OPERATION, "!");
    await view.click("reject", operation);
    const shownOperations = [view.operations()];
    const record = new MutationObserver(() => { shownOperations.push(view.operations()); });
    record.observe(view.tab.host, { subtree: true, childList: true, attributes: true });
    fake.releaseEdits();
    await expect.poll(fake.held).toBe(1);
    await expect.poll(() => fake.requests.filter((request) => request.startsWith("GET")
      && request.endsWith(`/proposals/${ID}`)).length).toBeGreaterThan(1);
    record.disconnect();
    expect([...new Set([...shownOperations, view.operations()].map((item) => item.join(" ")))])
      .toEqual([away.join(" ")]);
    fake.release();
    await ended(fake, "rejections");
  }, { two: true, fake: { holdEdits: true, revisions: [REVISED] } });
});

it("shows a later Proposal Revision of another source during the wait of a reject", async () => {
  let refreshKey = 0;
  await withDisplay(candidateFor, [rejected(STALE)], async (view, fake) => {
    await view.click("reject");
    await expect.poll(fake.held).toBe(1);
    fake.revise(ELSEWHERE, "Changed elsewhere.");
    refreshKey = 1;
    await view.tab.rerender();
    await expect.poll(() => view.card()?.getAttribute("data-proposal-revision-id")).toBe(ELSEWHERE);
    fake.release();
    await expect.poll(() => page(view.tab.host).statuses).toEqual([[ID, REJECT_REFUSED, []]]);
  }, { props: { get refreshKey() { return refreshKey; } } });
});

it("keeps the other Operation of the Proposal and its status while the reject of one Operation waits", async () => {
  await withDisplay((workspace) => withdrawable(twoOperations(workspace, "independent")),
    [rejected({ kind: "resolved" })], async (view, fake) => {
      await expect.poll(view.operations).toEqual([FIRST_OPERATION, SECOND_OPERATION]);
      const before = page(view.tab.host);
      await view.click("reject");
      await expect.poll(fake.held).toBe(1);
      // During a decision, a card shows no decision control, as on `main`.
      expect({ operations: view.operations(), controls: page(view.tab.host).controls,
        statuses: page(view.tab.host).statuses })
        .toEqual({ operations: [SECOND_OPERATION], controls: [[ID, "复制"]], statuses: before.statuses });
      fake.release();
      await ended(fake, "rejections");
      // After the resolved answer, the other Operation shows with the status of the Proposal, as before the click.
      await expect.poll(() => ({ operations: view.operations(), statuses: page(view.tab.host).statuses }))
        .toEqual({ operations: [SECOND_OPERATION], statuses: before.statuses });
    }, { two: true });
});

// A later decision on the Proposal ends the empty status of a resolved click.
it.each([
  { name: "a reject with no answer", control: "reject" as const, later: [rejected("lost"), rejected("lost")],
    statuses: [[ID, "拒绝结果尚未确认。请重试同一操作。重试拒绝", ["重试拒绝"]]] },
  { name: "an Accept with no answer", control: "accept" as const, later: [accepted("lost"), accepted("lost")],
    statuses: [[ID, "接受结果暂不可确认。请刷新检查，或重试同一操作。重试接受", ["重试接受"]]] },
  { name: "an applied Accept with no answer", control: "accept" as const,
    later: [accepted({ kind: "lost", applies: true }), accepted({ kind: "lost", applies: true })],
    statuses: [[ID, "正文已变化；此次接受结果尚未确认。请重试同一操作。重试接受", ["重试接受"]]] },
] as { name: string; control: "reject" | "accept"; later: Planned[]; statuses: unknown[] }[])(
  "shows the page of main for $name of the other Operation after a resolved reject", async ({
  control, later, statuses }) => {
  await withDisplay((workspace) => twoOperations(workspace, "independent"),
    [rejected({ kind: "resolved" }), ...later], async (view, fake) => {
      await view.click("reject");
      await expect.poll(fake.held).toBe(1);
      fake.release();
      await ended(fake, "rejections");
      await expect.poll(view.operations).toEqual([SECOND_OPERATION]);
      // The controls of the other Operation show after the checks that follow the resolved reject (issue 2313).
      await expect.poll(() => view.card(SECOND_OPERATION)?.querySelector(`button[data-proposal-${control}]`) ?? null)
        .not.toBeNull();
      await view.click(control, SECOND_OPERATION);
      await expect.poll(fake.held).toBe(1);
      fake.release();
      await expect.poll(() => ({ statuses: page(view.tab.host).statuses, editable: page(view.tab.host).editable }))
        .toEqual({ statuses, editable: "false" });
    }, { two: true });
});

/** Timers that keep each callback until `fire`. */
function heldTimers() {
  const callbacks: (() => void)[] = [];
  return { fire: () => { for (const callback of callbacks.splice(0)) callback(); },
    setTimeoutImpl: (callback: () => void): TimerHandle => { callbacks.push(callback); return callbacks.length; },
    clearTimeoutImpl: () => {} };
}

it("shows only the sentence of the wait while the candidate of a reject is away after a copy and a 429", async () => {
  await updateClipboardPermission({ action: "grant" });
  const timers = heldTimers();
  await withDisplay((workspace) => withdrawable(candidateFor(workspace)), [rejected({ kind: "resolved" })],
    async (view, fake) => {
      // A trusted click gives the page the focus that a write to the clipboard needs.
      await userEvent.click(view.card()!.querySelector<HTMLButtonElement>("button[data-proposal-copy]")!);
      await expect.poll(() => page(view.tab.host).statuses).toEqual([[ID, `${RECOVERY}已复制候选文字。`, []]]);
      await view.click("reject");
      await expect.poll(() => page(view.tab.host)).toMatchObject({ cards: [], statuses: [[ID, WAIT_MESSAGE, []]] });
      await act(async () => { timers.fire(); });
      await expect.poll(fake.held).toBe(1);
      fake.release();
      await ended(fake, "rejections");
      // The read after the command ends the status of the checks a render later (issue 2313).
      await expect.poll(() => page(view.tab.host)).toMatchObject({ cards: [], statuses: [] });
    }, { challenges: ["429 1"], props: { challengeTimers: timers } });
});

// A candidate reference of the message draft stays while the candidate is away, and at the end it is the reference of
// `main`. These tests also pass with the product code of `main`, where the candidate stays during the wait.
const referenceOf = (workspace: EditorReadyState, revisionId = proposalFixture.proposal.revision_id) => ({
  kind: "proposal_candidate_text" as const, chapter_id: workspace.session.base_snapshot.chapter_id, proposal_id: ID,
  operation_id: FIRST_OPERATION, revision_id: revisionId,
  coordinate_profile: "storyos.editor.utf16-code-unit.v1" as const, start_offset: 0, end_offset: 3 });
/** Adds one candidate reference to the draft of the Project. Each test of this file has the same Project. */
const addReference = (workspace: EditorReadyState) => {
  const scope = workspace.partition.project_scope;
  clearDraftReferences(scope, draftEntries(scope).map((entry) => entry.key));
  return addDraftReferences(scope, [{ reference: referenceOf(workspace), candidate: { blockId: BLOCK }, moved: false,
    label: { chapter: "Chapter A", part: { kind: "paragraphs", first: 1, last: 1 }, candidate: true } }])![0]!;
};
const references = (workspace: EditorReadyState) => draftEntries(workspace.partition.project_scope)
  .map((entry) => entry.reference);

it.each([
  { name: "a 503", answers: ["503"] as Answer[], removed: false, kept: true, cards: [ID] },
  { name: "a resolved answer", answers: [{ kind: "resolved" }] as Answer[], removed: false, kept: false, cards: [] },
  { name: "a 503 after the author removed it", answers: ["503"] as Answer[], removed: true, kept: false, cards: [ID] },
])("keeps the candidate reference of the message draft during the wait of a reject, and ends it as main at $name",
  async ({ answers, removed, kept, cards }) => {
    await withDisplay(candidateFor, answers.map((answer) => rejected(answer)), async (view, fake, workspace) => {
      const key = addReference(workspace);
      await view.click("reject");
      await expect.poll(fake.held).toBe(1);
      expect(references(workspace)).toEqual([referenceOf(workspace)]);
      if (removed) removeDraftReference(workspace.partition.project_scope, key);
      fake.release();
      await expect.poll(() => ({ commands: answered(fake), cards: page(view.tab.host).cards }))
        .toEqual({ commands: 1, cards });
      expect(references(workspace)).toEqual(kept ? [referenceOf(workspace)] : []);
    }, { references: true });
  });

it("gives the candidate reference of the message draft the Proposal Revision of the save before a reject", async () => {
  await withDisplay(candidateFor, [rejected(STALE)], async (view, fake, workspace) => {
    addReference(workspace);
    await typeInCandidate(view, fake, FIRST_OPERATION, "!");
    await view.click("reject");
    fake.releaseEdits();
    await expect.poll(fake.held).toBe(1);
    // During the wait the reference stays. On `main` it can already have the next Revision there.
    expect(references(workspace).map((item) => item.kind === "proposal_candidate_text"
      && [item.proposal_id, item.operation_id])).toEqual([[ID, FIRST_OPERATION]]);
    // The reads of the reopen after the refusal wait. The candidate shows again first, with its new Revision, and
    // the draft has that Revision on the first page that shows it.
    let atReturn: unknown;
    const record = new MutationObserver(() => {
      if (atReturn === undefined && view.card()?.getAttribute("data-proposal-revision-id") === REVISED) {
        atReturn = references(workspace);
      }
    });
    record.observe(view.tab.host, { subtree: true, childList: true, attributes: true, characterData: true });
    fake.holdReads();
    fake.release();
    await expect.poll(() => ({ revision: view.card()?.getAttribute("data-proposal-revision-id"),
      reads: fake.heldReads() > 0 })).toEqual({ revision: REVISED, reads: true });
    record.disconnect();
    expect({ atReturn, now: references(workspace) })
      .toEqual({ atReturn: [referenceOf(workspace, REVISED)], now: [referenceOf(workspace, REVISED)] });
    fake.releaseReads();
    await ended(fake, "rejections");
    await expect.poll(() => page(view.tab.host).statuses).toEqual([[ID, REJECT_REFUSED, []]]);
    expect(references(workspace)).toEqual([referenceOf(workspace, REVISED)]);
  }, { fake: { holdEdits: true, revisions: [REVISED] }, references: true });
});

// The reference has the range 0 to 3. A text of 2 characters is shorter than the end of the reference (#2303).
it.each([
  { name: "other text", text: "Changed elsewhere." },
  { name: "a shorter text", text: "Ab" },
])("removes the candidate reference of the message draft when its candidate comes back with $name", async ({ text }) => {
  let refreshKey = 0;
  await withDisplay(candidateFor, [rejected(STALE)], async (view, fake, workspace) => {
    addReference(workspace);
    await view.click("reject");
    await expect.poll(fake.held).toBe(1);
    fake.revise(ELSEWHERE, text);
    refreshKey = 1;
    await view.tab.rerender();
    // The candidate of the other source shows during the wait, with no reference to its text.
    await expect.poll(() => view.card()?.getAttribute("data-proposal-revision-id")).toBe(ELSEWHERE);
    expect(references(workspace)).toEqual([]);
    fake.release();
    await expect.poll(() => ({ revision: view.card()?.getAttribute("data-proposal-revision-id"),
      statuses: page(view.tab.host).statuses })).toEqual({ revision: ELSEWHERE, statuses: [[ID, REJECT_REFUSED, []]] });
    expect(references(workspace)).toEqual([]);
  }, { props: { get refreshKey() { return refreshKey; } }, references: true });
});

it("keeps the candidate reference of the message draft during the wait of a withdrawal, and removes it at the "
  + "resolved answer", async () => {
  await withDisplay((workspace) => withdrawable(candidateFor(workspace)), [withdrawn({ kind: "resolved" })],
    async (view, fake, workspace) => {
      addReference(workspace);
      await view.click("withdraw");
      await expect.poll(fake.held).toBe(1);
      expect({ cards: page(view.tab.host).cards, references: references(workspace) })
        .toEqual({ cards: [], references: [referenceOf(workspace)] });
      fake.release();
      await ended(fake, "withdrawals");
      expect(references(workspace)).toEqual([]);
    }, { references: true });
});

// The requests of a click do not change (ADR 0123 rule 3). This test passes also with the product code of `main`.
it.each(["rejections", "withdrawals"] as const)("sends the requests of main for a resolved %s", async (route) => {
  await withDisplay((workspace) => route === "withdrawals" ? withdrawable(candidateFor(workspace))
    : candidateFor(workspace), [[route, { kind: "resolved" }]], async (view, fake, workspace) => {
    const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
    const from = fake.requests.length;
    await view.click(route === "rejections" ? "reject" : "withdraw");
    await expect.poll(fake.held).toBe(1);
    fake.release();
    await ended(fake, route);
    await expect.poll(() => fake.requests.slice(from)).toEqual([`POST ${project}/anti-forgery-challenges`,
      `POST ${project}/proposals/${ID}/${route}`,
      `GET ${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`,
      `GET ${project}/proposals/${ID}`]);
  });
});

// An Accept shows the accepted form at the click (ADR 0123, #2296): the candidate text as text of the Chapter, or no
// Block for a removal, with no card. The editor takes no input, as on `main`, until the end.
/** The text that the page shows for each Block. */
const blockTexts = (view: View) => [...view.tab.host.querySelectorAll<HTMLElement>(
  "[data-manuscript-editor] > :not(.block-proposal)")].filter((node) => node.getClientRects().length > 0)
  .map((node) => node.innerText);
/** The page and the shown Block texts. */
const acceptPage = (view: View) => ({ ...page(view.tab.host), texts: blockTexts(view) });
const removal = (workspace: EditorReadyState) => {
  const base = candidateFor(workspace);
  return { ...base, operations: base.operations.map((operation) => ({ ...operation, operation_kind: "removal",
    candidate_text: "", explanation: "Not needed." })) } as Proposal;
};
/** The path of `main` for a result that is not confirmed: the candidate with the retry control. */
const ACCEPT_UNCONFIRMED = { controls: [[ID, "重试接受"]], editable: "false",
  statuses: [[ID, "接受结果暂不可确认。请刷新检查，或重试同一操作。重试接受", ["重试接受"]]] };
const authorEdits = (fake: Fake) => fake.requests.filter((request) => request.endsWith("/author-edits"));
/** The text of each Block of the document of the editor: the saved text under a held form. */
const savedTexts = (view: View) => {
  const doc = view.tab.host.querySelector<TiptapEditorHTMLElement>("[data-manuscript-editor]")?.editor?.state.doc;
  if (doc === undefined) throw new Error("The editor has no document.");
  return Array.from({ length: doc.childCount }, (_, index) => doc.child(index))
    .filter((node) => node.type.name !== "blockProposal").map((node) => node.textContent);
};
type Writing = EditorSessionWritingController;
/** Sends each held Author Edit at once, and waits until the writing controller has no request. */
const settledWriting = async (writing: Writing) => {
  await act(async () => { await writing.flush(); await writing.whenIdle(); });
};
/** Records each change of the text of the first shown Block from now. */
const firstTexts = (view: View) => {
  const shown = [blockTexts(view)[0]];
  const record = new MutationObserver(() => {
    const now = blockTexts(view)[0];
    if (shown.at(-1) !== now) shown.push(now);
  });
  record.observe(view.tab.host, { subtree: true, childList: true, attributes: true, characterData: true });
  return { stop: () => { record.disconnect(); return shown; } };
};
const RELOAD = "接受结果已记录。请刷新查看当前正文。";
/** A reopen that waits until `release`, as the reads of the reopen of the app do. The tab installs after it. */
const heldReopen = () => {
  let release!: () => void;
  let calls = 0;
  const reopened = new Promise<void>((resolve) => { release = resolve; });
  return { calls: () => calls, release: () => { act(() => { release(); }); },
    onAccepted: async (settled: boolean) => {
      if (!settled) return;
      calls += 1;
      await reopened;
    } };
};
// ADR 0123 rule 4: the sentence of an answer that did not accept, after the candidate comes back.
const CONFLICTED = "正文已变化，候选文字尚未接受。";
const INVALID = "候选文字的验证已失效，请检查当前结果。";
const failedReopen = async (settled: boolean) => { if (settled) throw new Error("The reopen failed."); };

it.each([
  { name: "conflicted", answers: [accepted({ kind: "conflicted" })], after: { statuses: [[ID, CONFLICTED, []]] } },
  { name: "invalid", answers: [accepted({ kind: "invalid" })], after: { statuses: [[ID, INVALID, []]] } },
  { name: "refused", answers: [accepted(STALE)],
    after: { statuses: [[ID, "此次接受已被拒绝，候选文字仍保留。", []]] } },
  { name: "a 503", answers: [accepted("503")], after: ACCEPT_UNCONFIRMED },
  { name: "no answer", answers: [accepted("lost"), accepted("lost")], after: ACCEPT_UNCONFIRMED },
] as { name: string; answers: Planned[]; after: object }[])(
  "shows the accepted text at the click of Accept, and the candidate again at the end $name", async ({ answers,
    after }) => {
  await withDisplay(candidateFor, answers, async (view, fake) => {
    const before = acceptPage(view);
    await view.click("accept");
    await expect.poll(fake.held).toBe(1);
    expect(acceptPage(view)).toEqual({ ...before, cards: [], controls: [], editable: "false",
      statuses: [[ID, ACCEPTED, []]], texts: [CANDIDATE, "Second"] });
    fake.release();
    await expect.poll(() => ({ commands: answered(fake), page: acceptPage(view) }))
      .toEqual({ commands: answers.length, page: { ...before, ...after } });
  }, { two: true });
});

it.each([
  { name: "a removal", proposal: removal, held: ["Second"] },
  { name: "an atomic group", proposal: (workspace: EditorReadyState) => twoOperations(workspace, "atomic"),
    held: [CANDIDATE, "Second."] },
] as { name: string; proposal: (workspace: EditorReadyState) => Proposal; held: string[] }[])(
  "shows the accepted form of $name at the click, and the candidates again at the end", async ({ proposal, held }) => {
  await withDisplay(proposal, [accepted({ kind: "conflicted" })], async (view, fake) => {
    const before = acceptPage(view);
    await view.click("accept");
    await expect.poll(fake.held).toBe(1);
    expect(acceptPage(view)).toMatchObject({ cards: [], statuses: [[ID, ACCEPTED, []]], texts: held });
    fake.release();
    await expect.poll(() => acceptPage(view)).toEqual({ ...before, statuses: [[ID, CONFLICTED, []]] });
  }, { two: true });
});

it("keeps the accepted text of an applied Operation of an independent group on each page until the install",
  async () => {
    const reopen = heldReopen();
    await withDisplay((workspace) => twoOperations(workspace, "independent"), [accepted({ kind: "applied" })],
      async (view, fake) => {
        await view.click("accept");
        await expect.poll(fake.held).toBe(1);
        // The other Operation keeps its card, with no control during the wait, as on `main`.
        expect(acceptPage(view)).toMatchObject({ cards: [ID], controls: [], statuses: [[ID, ACCEPTED, []]],
          texts: [CANDIDATE, "Second"] });
        const shown = firstTexts(view);
        fake.release();
        await expect.poll(reopen.calls).toBe(1);
        expect(acceptPage(view)).toMatchObject({ editable: "false", texts: [CANDIDATE, "Second"] });
        reopen.release();
        // The install shows the Revision of the answer. The fake resolves each Operation of an applied Proposal.
        await expect.poll(() => ({ form: view.tab.host.querySelector("[data-accepted-text]"), page: acceptPage(view) }))
          .toMatchObject({ form: null, page: { editable: "true", texts: [CANDIDATE, "Second"] } });
        expect(shown.stop()).toEqual([CANDIDATE]);
      }, { two: true, onAccepted: reopen.onAccepted });
  });

/** A second open Proposal of the second Block. */
const OTHER_PROPOSAL = "018f0000-0000-7001-8000-000000229505";
const otherProposal = (workspace: EditorReadyState) => {
  const base = candidateFor(workspace);
  return [{ ...base, proposal_id: OTHER_PROPOSAL, manuscript_block_id: SECOND_BLOCK,
    operations: base.operations.map((operation) => ({ ...operation, operation_id: OTHER_PROPOSAL,
      manuscript_block_id: SECOND_BLOCK, candidate_text: "Other." })) } as Proposal];
};

it("takes no input and starts no other decision after an applied Accept whose reopen fails", async () => {
  let writing: Writing | undefined;
  await withDisplay(candidateFor, [accepted({ kind: "applied" })],
    async (view, fake) => {
      await expect.poll(() => page(view.tab.host).controls).toContainEqual([OTHER_PROPOSAL, "接受"]);
      await view.click("accept");
      await expect.poll(fake.held).toBe(1);
      fake.release();
      await ended(fake, "acceptances");
      await expect.poll(() => page(view.tab.host).statuses).toEqual([[ID, RELOAD, []]]);
      const before = { page: acceptPage(view), saved: savedTexts(view) };
      // A Backspace at the start of the next Block would make it flush, and a second one would join it to the held
      // Block (ADR 0126).
      const editor = view.tab.host.querySelector<HTMLElement>("[data-manuscript-editor]")!;
      const next = editor.querySelectorAll(":scope > p")[1]!;
      await act(async () => { editor.focus(); getSelection()!.collapse(next.firstChild, 0); });
      await userEvent.keyboard("{Backspace}{Backspace}X");
      await settledWriting(writing!);
      // The card of the other Proposal has no decision control while the Block is held.
      expect({ page: acceptPage(view), saved: savedTexts(view), edits: authorEdits(fake) }).toEqual({ ...before,
        edits: [] });
      expect(before.page).toMatchObject({ editable: "false", cards: [OTHER_PROPOSAL], controls: [],
        texts: [CANDIDATE, "Second"] });
    }, { two: true, onAccepted: failedReopen, props: (shown) => { writing = shown; return {}; },
      others: otherProposal });
});

it.each([
  { name: "the card", place: "card", answer: { kind: "applied" } },
  { name: "the status line", place: "status", answer: { kind: "applied" } },
  { name: "the status line with a 503", place: "status", answer: "503" },
] as { name: string; place: "card" | "status"; answer: Answer }[])("shows the accepted text at the click of the retry "
  + "of $name, and keeps it until the install or the failure", async ({ place, answer }) => {
  const reopen = heldReopen();
  await withDisplay(candidateFor, [accepted("lost"), accepted("lost"), accepted(answer)],
    async (view, fake) => {
      await view.click("accept");
      await expect.poll(fake.held).toBe(1);
      fake.release();
      await expect.poll(() => acceptPage(view)).toMatchObject({ ...ACCEPT_UNCONFIRMED, texts: ["Base", "Second"] });
      const shown = firstTexts(view);
      // The retry sends the stored command with no Challenge to hold, so the test holds its answer (issue 2313).
      fake.holdNextAnswer();
      if (place === "card") await view.click("accept");
      else {
        await act(async () => {
          view.tab.host.querySelector<HTMLButtonElement>(`[data-proposal-decision="${ID}"] button`)!.click();
        });
      }
      // A retry sends the stored command with no new Challenge.
      expect(acceptPage(view)).toMatchObject({ cards: [], controls: [], editable: "false",
        statuses: [[ID, ACCEPTED, []]], texts: [CANDIDATE, "Second"] });
      await expect.poll(fake.heldAnswers).toBe(1);
      fake.releaseAnswers();
      if (answer === "503") {
        await expect.poll(() => acceptPage(view)).toMatchObject({ cards: [ID], controls: [[ID, "重试接受"]],
          statuses: [[ID, "接受结果暂不可确认。请重试同一操作。重试接受", ["重试接受"]]], texts: ["Base", "Second"] });
        expect(shown.stop()).toEqual(["Base", CANDIDATE, "Base"]);
        return;
      }
      await expect.poll(reopen.calls).toBe(1);
      expect(acceptPage(view)).toMatchObject({ editable: "false", texts: [CANDIDATE, "Second"] });
      reopen.release();
      await expect.poll(() => ({ form: view.tab.host.querySelector("[data-accepted-text]"), page: acceptPage(view) }))
        .toMatchObject({ form: null, page: { editable: "true", cards: [], texts: [CANDIDATE, "Second"] } });
      expect(shown.stop()).toEqual(["Base", CANDIDATE]);
    }, { two: true, onAccepted: reopen.onAccepted });
});

// ADR 0123 rule 4: the retry of the status line also shows the sentence of an answer that did not accept. As the
// sentence of a refused click, it ends at the next click on a control of the Proposal.
it.each([
  { name: "conflicted", kind: "conflicted", sentence: CONFLICTED },
  { name: "invalid", kind: "invalid", sentence: INVALID },
] as const)("shows the sentence of a $name answer to the retry of the status line until the next click",
  async ({ kind, sentence }) => {
    await withDisplay(candidateFor, [accepted("lost"), accepted("lost"), accepted({ kind }), accepted({ kind })],
      async (view, fake) => {
        const before = acceptPage(view);
        await view.click("accept");
        await expect.poll(fake.held).toBe(1);
        fake.release();
        await expect.poll(() => acceptPage(view)).toMatchObject(ACCEPT_UNCONFIRMED);
        // The retry sends the stored command with no Challenge to hold, so the test holds its answer (issue 2313).
        fake.holdNextAnswer();
        await act(async () => {
          view.tab.host.querySelector<HTMLButtonElement>(`[data-proposal-decision="${ID}"] button`)!.click();
        });
        expect(acceptPage(view)).toMatchObject({ cards: [], texts: [CANDIDATE, "Second"] });
        await expect.poll(fake.heldAnswers).toBe(1);
        fake.releaseAnswers();
        await expect.poll(() => acceptPage(view)).toEqual({ ...before, statuses: [[ID, sentence, []]] });
        await view.click("accept");
        expect(acceptPage(view)).toMatchObject({ statuses: [[ID, ACCEPTED, []]] });
        await expect.poll(fake.held).toBe(1);
        fake.release();
        await expect.poll(() => acceptPage(view)).toEqual({ ...before, statuses: [[ID, sentence, []]] });
      }, { two: true });
  });

// ADR 0123: the stored command of an independent group has one Operation, but the status line cannot read it, so its
// retry shows the page of `main` at the click. The other Block never shows its candidate as accepted.
it("shows the page of the click of main at the retry of the status line of an independent group", async () => {
  const reopen = heldReopen();
  await withDisplay((workspace) => twoOperations(workspace, "independent"),
    [accepted("lost"), accepted("lost"), accepted({ kind: "applied" })], async (view, fake) => {
      await view.click("accept");
      await expect.poll(fake.held).toBe(1);
      fake.release();
      await expect.poll(() => page(view.tab.host).statuses.map(([, , buttons]) => buttons)).toEqual([["重试接受"]]);
      // The cards, their controls, and the input show in effects after the status line (issue 2313).
      await expect.poll(() => acceptPage(view)).toEqual({ ...ACCEPT_UNCONFIRMED, cards: [ID, ID],
        controls: [[ID, "重试接受"], [ID, "重试接受"]], texts: ["Base", "Second"] });
      const before = acceptPage(view);
      const second = [blockTexts(view)[1]];
      const record = new MutationObserver(() => {
        const now = blockTexts(view)[1];
        if (second.at(-1) !== now) second.push(now);
      });
      record.observe(view.tab.host, { subtree: true, childList: true, attributes: true, characterData: true });
      // The retry sends the stored command with no Challenge to hold, so the test holds its answer (issue 2313).
      fake.holdNextAnswer();
      await act(async () => {
        view.tab.host.querySelector<HTMLButtonElement>(`[data-proposal-decision="${ID}"] button`)!.click();
      });
      const atRetry = acceptPage(view);
      await expect.poll(fake.heldAnswers).toBe(1);
      fake.releaseAnswers();
      await expect.poll(reopen.calls).toBe(1);
      reopen.release();
      await expect.poll(() => acceptPage(view)).toMatchObject({ editable: "true", texts: [CANDIDATE, "Second"] });
      record.disconnect();
      expect({ atRetry, held: view.tab.host.querySelector("[data-accepted-text]"), second, commands: answered(fake) })
        .toEqual({ atRetry: { ...before, controls: [] }, held: null, second: ["Second"], commands: 3 });
    }, { two: true, onAccepted: reopen.onAccepted });
});

// The stored command of an atomic group has each Operation, so the retry of its status line shows the accepted form.
// The fake gives a `conflicted` answer, so the candidates come back with the sentence at the end.
it("shows the accepted form at the retry of the status line of an atomic group", async () => {
  await withDisplay((workspace) => twoOperations(workspace, "atomic"),
    [accepted("lost"), accepted("lost"), accepted({ kind: "conflicted" })], async (view, fake) => {
      const before = acceptPage(view);
      await view.click("accept");
      await expect.poll(fake.held).toBe(1);
      fake.release();
      await expect.poll(() => page(view.tab.host).statuses.map(([, , buttons]) => buttons)).toEqual([["重试接受"]]);
      // The retry sends the stored command with no Challenge to hold, so the test holds its answer (issue 2313).
      fake.holdNextAnswer();
      await act(async () => {
        view.tab.host.querySelector<HTMLButtonElement>(`[data-proposal-decision="${ID}"] button`)!.click();
      });
      expect(acceptPage(view)).toMatchObject({ cards: [], controls: [], editable: "false",
        texts: [CANDIDATE, "Second."] });
      await expect.poll(fake.heldAnswers).toBe(1);
      fake.releaseAnswers();
      await expect.poll(() => acceptPage(view)).toEqual({ ...before, statuses: [[ID, CONFLICTED, []]] });
      expect(answered(fake)).toBe(3);
    }, { two: true });
});

// After an Acceptance with no answer that the Server applied, the page can show the Revision of the Acceptance with the
// retry. The retry then gets an applied answer with the Revision that the display shows.
it("ends the accepted form of an applied Accept whose answer has the Revision that the display shows", async () => {
  await withDisplay(candidateFor, [accepted({ kind: "applied" })], async (view, fake) => {
    await view.click("accept");
    await expect.poll(fake.held).toBe(1);
    expect(acceptPage(view)).toMatchObject({ editable: "false", texts: [CANDIDATE, "Second"] });
    fake.release();
    await expect.poll(() => ({ form: view.tab.host.querySelector("[data-accepted-text]"), page: acceptPage(view) }))
      .toMatchObject({ form: null, page: { editable: "true", texts: [CANDIDATE, "Second"] } });
  }, { two: true, props: { authoritativeRevisionId: acceptanceFixture.effect.authoritative_revision.revision_id } });
});

it("keeps the first line of the accepted Block at the click and after the install", async () => {
  await withDisplay(candidateFor, [accepted({ kind: "applied" })], async (view, fake) => {
    // The text that each Block shows, and the first line of the Block.
    const firstLines = () => blockTexts(view).map((text, index) => [text, view.tab.host
      .querySelectorAll("[data-manuscript-editor] > p")[index]?.getAttribute("data-first-line")]);
    await view.click("accept");
    await expect.poll(fake.held).toBe(1);
    const atClick = firstLines();
    fake.release();
    await expect.poll(() => view.tab.host.querySelector("[data-accepted-text]")).toBeNull();
    expect({ atClick, installed: firstLines() }).toEqual({ atClick: [[CANDIDATE, "flush"], ["Second", "indented"]],
      installed: [[CANDIDATE, "flush"], ["Second", "indented"]] });
  }, { two: true, firstLines: ["flush", "indented"],
    props: { authoritativeRevisionId: acceptanceFixture.effect.authoritative_revision.revision_id } });
});

it("ends the accepted form of an applied Accept when the display shows another Revision", async () => {
  let installed: { authoritativeRevisionId: string; blocks: readonly unknown[] } | undefined;
  await withDisplay(candidateFor, [accepted({ kind: "applied" })], async (view, fake, workspace) => {
    await view.click("accept");
    await expect.poll(fake.held).toBe(1);
    fake.release();
    await ended(fake, "acceptances");
    expect(view.tab.host.querySelector("[data-accepted-text]")).not.toBeNull();
    installed = { authoritativeRevisionId: "018f0000-0000-7001-8000-000000229605",
      blocks: workspace.openedProjection.blocks.map((block, index) => index === 0 ? { ...block, text: CANDIDATE }
        : block) };
    await view.tab.rerender();
    await expect.poll(() => ({ form: view.tab.host.querySelector("[data-accepted-text]"), texts: blockTexts(view) }))
      .toEqual({ form: null, texts: [CANDIDATE, "Second"] });
  }, { two: true, props: (writing) => Object.defineProperties({}, {
    authoritativeRevisionId: { enumerable: true,
      get: () => installed?.authoritativeRevisionId ?? writing.snapshot().projection.authoritative_revision_id },
    blocks: { enumerable: true, get: () => installed?.blocks ?? writing.snapshot().projection.blocks } }) });
});
