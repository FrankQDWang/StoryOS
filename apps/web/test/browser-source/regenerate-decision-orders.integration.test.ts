import { act } from "react";
import { expect, it } from "vitest";
import "../support/short-poll.ts";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { createChapterHistories } from "../../src/chapter-edit-history.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { addDraftReferences, clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { accepted, rejected, server, withdrawn, type FakeOptions, type Planned } from "./decision-page-fake.ts";
import { SECOND_BLOCK, candidateFor, decisionControlsReady, openBlocksWorkspace, page, renderTab, withActEnvironment,
  type Proposal } from "./proposal-display-harness.ts";
import { ADMITTED, CLICKED, SHOWN, WAITING, fakeRecord } from "./replaced-record-fake.ts";
import { BLOCK } from "./scenario.ts";

// #2425: the orders of a decision on a candidate and a 重新生成 of the same turn. A 重新生成 that the author presses
// while a decision waits waits for the end of the decision call (the page test of the wait is in
// `assistant-run-proposal-reports.integration.test.ts`). Until its request goes, it hides no candidate
// (`WAITING`): the hold of the replaced answer starts when the request goes (`CLICKED`). The request record is a fake
// with the facts that the record of the panel has at each step.

const FIRST = proposalFixture.proposal.operations[0]!.operation_id;
const SECOND = "018f0000-0000-7001-8000-000000242501";
const REFUSED = { kind: "refused", reason: "not_eligible" };

/** A Proposal with one Operation on each Block, which the author decides one at a time. */
const twoOperations = (workspace: EditorReadyState): Proposal => {
  const base = candidateFor(workspace);
  const [first] = base.operations;
  return { ...base, bundle_policy: "none", operations: [{ ...first!, manuscript_block_id: BLOCK },
    { ...first!, operation_id: SECOND, manuscript_block_id: SECOND_BLOCK, candidate_text: "Second." }] } as Proposal;
};

type Order = { histories: ReturnType<typeof createChapterHistories>; fake: ReturnType<typeof server>; record: ReturnType<typeof fakeRecord>; run: string;
  /** Each reference of the message draft: the Operation of a candidate reference, or the kind of another one. */
  kept: () => string[];
  card: (operation?: string) => Element | null;
  click: (control: "accept" | "reject", operation?: string) => Promise<void>;
  /** The retry control of the status line of the Proposal, or undefined when it does not show. */
  retry: () => HTMLButtonElement | undefined;
  /** Renders the display with the next refresh key: it reads the open list of the Chapter again. */
  refresh: () => Promise<void>;
  /** Each answer of a read that the display reports. */
  answers: () => string[];
  /** The number of reads of the Proposal. */
  reads: () => number };

/**
 * Runs `steps` with the display of a Proposal whose candidates the message draft refers to, one reference for each
 * Operation, and the fake of `decision-page-fake.ts` with the planned decisions `planned`.
 */
async function withOrder(two: boolean, planned: Planned[], options: FakeOptions,
  steps: (order: Order) => Promise<void>) {
  const test = await openBlocksWorkspace();
  const proposal = two ? twoOperations(test.workspace) : candidateFor(test.workspace);
  const run = proposal.source.run_id;
  const scope = test.workspace.partition.project_scope;
  const chapterId = test.workspace.session.base_snapshot.chapter_id;
  const fake = server(test.workspace, proposal, planned, [], [], options);
  const record = fakeRecord(SHOWN(run));
  clearDraftReferences(scope, draftEntries(scope).map(({ key }) => key));
  addDraftReferences(scope, proposal.operations.map((operation, index) => ({ moved: false,
    candidate: { blockId: operation.manuscript_block_id },
    label: { chapter: "第 1 章", part: { kind: "paragraphs", first: index + 1, last: index + 1 }, candidate: true },
    reference: { kind: "proposal_candidate_text", chapter_id: chapterId, proposal_id: proposal.proposal_id,
      operation_id: operation.operation_id, revision_id: proposal.revision_id,
      coordinate_profile: "storyos.editor.utf16-code-unit.v1", start_offset: 0, end_offset: 3 } })));
  const answers: string[] = [];
  const view = { refreshKey: 0 };
  const histories = createChapterHistories();
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [{ proposalId: proposal.proposal_id, runId: run,
      decisionId: proposal.source.decision_id }], fake.fetchImpl, undefined, { requestRecord: record.source, histories,
      get refreshKey() { return view.refreshKey; },
      onSuggestionReads: (part: string, failed: boolean) => { answers.push(`${part} ${failed ? "failed" : "read"}`); },
      // As the app does (stage1-view.tsx), the editor tracks the references of the message draft.
      referenceSource: { scope, chapterId,
        revisionId: test.workspace.session.base_snapshot.authoritative_head_revision_id, saved: false } });
    const card = (operation = FIRST) => tab.host.querySelector(
      `.block-proposal[data-proposal-id="${proposal.proposal_id}"][data-proposal-operation-id="${operation}"]`);
    try {
      await decisionControlsReady(card);
      await steps({ histories, fake, record, run, card, answers: () => answers,
        kept: () => draftEntries(scope).map(({ reference }) => reference.kind === "proposal_candidate_text"
          ? reference.operation_id : reference.kind),
        click: async (control, operation = FIRST) => {
          const button = card(operation)?.querySelector<HTMLButtonElement>(`button[data-proposal-${control}]`);
          if (button == null) throw new Error(`No ${control} control: ${JSON.stringify(page(tab.host))}`);
          await act(async () => { button.click(); });
        },
        retry: () => [...tab.host.querySelectorAll<HTMLButtonElement>("[data-proposal-decision] button")]
          .find((button) => button.textContent?.startsWith("重试") === true),
        refresh: async () => { view.refreshKey += 1; await tab.rerender(); },
        reads: () => fake.requests.filter((request) => request === `GET /api/v1/projects/${scope.project_id}/proposals/`
          + proposal.proposal_id).length });
      expect({ failures: tab.failures, unexpected: fake.unexpected }).toEqual({ failures: [], unexpected: [] });
    } finally {
      fake.release(); fake.releaseAnswers();
      clearDraftReferences(scope, draftEntries(scope).map(({ key }) => key));
      await tab.unmount(); await test.close();
    }
  });
}

/** Waits until the display read the Proposal after the answer `kind` of a decision command. */
const readAfterCommand = async (fake: Order["fake"], kind: string) => {
  await expect.poll(() => {
    const command = fake.events.lastIndexOf(`command ${kind}`);
    return command >= 0 && fake.events.slice(command + 1).some((event) => event.startsWith("read"));
  }).toBe(true);
};

/** Waits until the display has an answer of a read that started after the answer number `from`. */
const readAfter = async (order: Order, from: number) => {
  await expect.poll(() => order.answers().length).toBeGreaterThan(from);
};

it("shows the candidates of the replaced answer while a 重新生成 waits, and reads nothing when the wait ends with no "
  + "send", async () => {
  await withOrder(false, [], {}, async ({ record, run, card, kept, reads }) => {
    const before = reads();
    await record.set(WAITING(run));
    // A failed save ends the wait: the record shows the earlier version again, with no send.
    const during = { card: card() !== null, kept: kept() };
    await record.set(SHOWN(run));
    await new Promise((resolve) => { setTimeout(resolve, 100); });
    expect({ during, card: card() !== null, kept: kept(), reads: reads() - before })
      .toEqual({ during: { card: true, kept: [FIRST] }, card: true, kept: [FIRST], reads: 0 });
  });
});

// Order 1 of #2425: the Server applied the Accept and its answer is not back. A read during the wait of the 重新生成
// shows the Proposal resolved, and the reference still moves to the Chapter text at the answer.
it("moves the reference of an Accept to the Chapter text after a read that shows it applied while a 重新生成 waits",
  async () => {
    await withOrder(false, [accepted({ kind: "applied" })], { holdAnswers: true }, async (order) => {
      const { fake, record, run, kept, click, refresh, answers } = order;
      await click("accept");
      await expect.poll(fake.heldAnswers).toBe(1);
      await record.set(WAITING(run));
      const from = answers().length;
      await refresh();
      await readAfter(order, from);
      const during = kept();
      fake.releaseAnswers();
      await expect.poll(kept).toEqual(["chapter_text"]);
      // The call ended, so the request of the 重新生成 goes. It closes nothing, and the reference stays.
      await record.set(CLICKED(run));
      const admitted = answers().length;
      await record.set(ADMITTED(run));
      await readAfter(order, admitted);
      expect({ during, now: kept() }).toEqual({ during: [FIRST], now: ["chapter_text"] });
    });
  });

// Order 2 of #2425: the Server refuses the Accept first, then admits the 重新生成, which closes the Proposal.
it("removes the reference of a candidate that a 重新生成 closed after the refusal of an Accept that it waited for",
  async () => {
    await withOrder(false, [accepted(REFUSED)], { holdDecisions: true }, async ({ fake, record, run, kept, card,
      click }) => {
      await click("accept");
      await expect.poll(fake.held).toBe(1);
      await record.set(WAITING(run));
      fake.release();
      await readAfterCommand(fake, "refused");
      await expect.poll(() => ({ card: card() !== null, kept: kept() })).toEqual({ card: true, kept: [FIRST] });
      await record.set(CLICKED(run));
      await expect.poll(() => card()).toBeNull();
      fake.supersede();
      await record.set(ADMITTED(run));
      await expect.poll(kept).toEqual([]);
    });
  });

// A retry of an Accept whose answer was lost, with a 重新生成 that waits for it. The Server refuses the retry, then
// admits the 重新生成: the references of both Operations go. On `main` the references end the same, but the candidate
// of the other Operation is away from the press of 重新生成. Order 3 of #2425, where the retry comes after the request
// of the 重新生成, is the test of the disabled retry below.
it("removes the references of both Operations that a 重新生成 closed after a refused retry of an Accept with no answer",
  async () => {
    await withOrder(true, [accepted("lost"), accepted("lost"), accepted(REFUSED)], { holdAnswers: true },
      async ({ fake, record, run, kept, card, click, retry }) => {
        await click("accept");
        await expect.poll(() => retry()?.disabled).toBe(false);
        await act(async () => { retry()!.click(); });
        await expect.poll(fake.heldAnswers).toBe(1);
        await record.set(WAITING(run));
        fake.releaseAnswers();
        await readAfterCommand(fake, "refused");
        await expect.poll(() => ({ card: card(SECOND) !== null, kept: kept() }))
          .toEqual({ card: true, kept: [FIRST, SECOND] });
        await record.set(CLICKED(run));
        await expect.poll(() => card(SECOND)).toBeNull();
        fake.supersede();
        await record.set(ADMITTED(run));
        await expect.poll(kept).toEqual([]);
      });
  });

// Order 3 of #2425 with the retry of the card: it takes the candidate of its Operation away at the click. The retry
// of one Operation waits, the author presses 重新生成, the Server refuses the retry and then admits the 重新生成: the
// references of both Operations go.
it("removes the references of both Operations that a 重新生成 closed after a refused card retry of an Accept",
  async () => {
    await withOrder(true, [accepted("lost"), accepted("lost"), accepted(REFUSED)], { holdAnswers: true },
      async ({ fake, record, run, kept, card, click }) => {
        await click("accept");
        const cardRetry = () => [...card()?.querySelectorAll<HTMLButtonElement>("button") ?? []]
          .find((button) => button.textContent === "重试接受");
        await expect.poll(() => cardRetry()?.disabled).toBe(false);
        await act(async () => { cardRetry()!.click(); });
        await expect.poll(fake.heldAnswers).toBe(1);
        await expect.poll(() => ({ first: card() !== null, second: card(SECOND) !== null }))
          .toEqual({ first: false, second: true });
        await record.set(WAITING(run));
        fake.releaseAnswers();
        await readAfterCommand(fake, "refused");
        await expect.poll(() => ({ first: card() !== null, second: card(SECOND) !== null, kept: kept() }))
          .toEqual({ first: true, second: true, kept: [FIRST, SECOND] });
        await record.set(CLICKED(run));
        await expect.poll(() => [card(), card(SECOND)]).toEqual([null, null]);
        fake.supersede();
        await record.set(ADMITTED(run));
        await expect.poll(kept).toEqual([]);
      });
  });

// Order 4 of #2425: a retry of a Rejection whose answer was lost, with a 重新生成 that waits for it. The retry
// resolves, and the Server refuses the 重新生成: the other candidate shows again with its reference, and the reference of
// the rejected candidate goes.
it("removes the reference of the rejected candidate after a resolved retry of a Rejection and a refused 重新生成",
  async () => {
    await withOrder(true, [rejected("lost"), rejected("lost"), rejected({ kind: "resolved" })], { holdAnswers: true },
      async ({ fake, record, run, kept, card, click, retry }) => {
        await click("reject");
        await expect.poll(() => retry()?.disabled).toBe(false);
        await act(async () => { retry()!.click(); });
        await expect.poll(fake.heldAnswers).toBe(1);
        await record.set(WAITING(run));
        fake.releaseAnswers();
        await expect.poll(kept).toEqual([SECOND]);
        await record.set(CLICKED(run));
        await expect.poll(() => card(SECOND)).toBeNull();
        await record.set(SHOWN(run));
        await expect.poll(() => card(SECOND)).not.toBeNull();
        expect(kept()).toEqual([SECOND]);
      });
  });

// Orders 3 and 4 of #2425 where the request of a 重新生成 goes first and hides the Proposal: on `main` a retry of the
// status line then runs beside it, and the end of the retry ends the hold that the 重新生成 needs. The retry waits for
// the read of the outcome of the 重新生成.
it.each([
  { name: "an Accept", control: "accept" as const, planned: [accepted("lost"), accepted("lost")] },
  { name: "a Rejection", control: "reject" as const, planned: [rejected("lost"), rejected("lost")] },
])("disables the retry of $name with no answer while a 重新生成 hides its Proposal", async ({ control, planned }) => {
  await withOrder(false, planned, {}, async ({ record, run, click, retry, answers }) => {
    await click(control);
    await expect.poll(() => retry()?.disabled).toBe(false);
    await record.set(CLICKED(run));
    await expect.poll(() => retry()?.disabled).toBe(true);
    // The Server refuses the 重新生成. The retry opens again with the read of the outcome.
    const from = answers().length;
    await record.set(SHOWN(run));
    await expect.poll(() => answers().length).toBeGreaterThan(from);
    await expect.poll(() => retry()?.disabled).toBe(false);
  });
});

// The page counts the decision calls that wait for their answer, and a send waits for them (#2425). A call reports its
// start at the click and its end only at the end of the call: also after the end of the display, and when the end of
// the display cancels its wait on a 429 answer of the Command Challenge.
// A Proposal that the author can withdraw: its condition is a recovery conflict.
const CONDITION = "018f0000-0000-7001-8000-000000242502";
const withdrawable = (proposal: Proposal) => ({ ...proposal, base_authoritative_revision_id: CONDITION,
  condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict",
    ["proposal_recovery_conflict_ref" as string]: CONDITION } }) as Proposal;
it.each([
  { name: "accept after the unmount", control: "accept", challenges: [] as "429 1"[], held: 1,
    planned: accepted(REFUSED) },
  { name: "accept at a cancelled 429", control: "accept", challenges: ["429 1" as const], held: 0,
    planned: accepted(REFUSED) },
  { name: "reject at a cancelled 429", control: "reject", challenges: ["429 1" as const], held: 0,
    planned: rejected(REFUSED) },
  { name: "withdraw at a cancelled 429", control: "withdraw", challenges: ["429 1" as const], held: 0,
    planned: withdrawn({ kind: "resolved" }) },
  // A retry asks a Challenge only when its stored command has none: the first Challenge has no answer.
  { name: "重试接受 at a cancelled 429", control: "accept", challenges: ["lost", "429 1"] as const, held: 0,
    planned: accepted(REFUSED), retried: true },
  { name: "重试拒绝 at a cancelled 429", control: "reject", challenges: ["lost", "429 1"] as const, held: 0,
    planned: rejected(REFUSED), retried: true },
  { name: "重试撤回 at a cancelled 429", control: "withdraw", challenges: ["lost", "429 1"] as const, held: 0,
    planned: withdrawn({ kind: "resolved" }), retried: true },
] as { name: string; control: "accept" | "reject" | "withdraw"; challenges: ("429 1" | "lost")[]; held: number;
  planned: Planned; retried?: true }[])("ends the decision call only at the end of the call: $name", async ({ control,
  challenges, held, planned, retried }) => {
  const test = await openBlocksWorkspace();
  const proposal = control === "withdraw" ? withdrawable(candidateFor(test.workspace)) : candidateFor(test.workspace);
  const fake = server(test.workspace, proposal, [planned], [], [...challenges], { holdDecisions: true });
  let calls = 0;
  const decisionCall = () => {
    calls += 1;
    let open = true;
    return () => {
      if (open) calls -= 1;
      open = false;
    };
  };
  // The timers of the wait on a 429 never fire: only the cancel ends the wait.
  const challengeTimers = { setTimeoutImpl: () => 0, clearTimeoutImpl: () => {} };
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
      decisionId: proposal.source.decision_id }], fake.fetchImpl, undefined, { decisionCall, challengeTimers });
    let mounted = true;
    try {
      const button = () => tab.host.querySelector<HTMLButtonElement>(`button[data-proposal-${control}]`);
      await expect.poll(() => button()?.disabled).toBe(false);
      await act(async () => { button()!.click(); });
      if (retried === true) {
        const retry = () => [...tab.host.querySelectorAll<HTMLButtonElement>("[data-proposal-decision] button")]
          .find((item) => item.textContent?.startsWith("重试") === true);
        await expect.poll(() => ({ calls, disabled: retry()?.disabled })).toEqual({ calls: 0, disabled: false });
        await act(async () => { retry()!.click(); });
      }
      await expect.poll(() => ({ challenges: fake.challengeKeys.length, held: fake.held() }))
        .toEqual({ challenges: retried === true ? 2 : 1, held });
      await expect.poll(() => calls).toBe(1);
      mounted = false;
      await tab.unmount();
      // The cancel of a 429 wait ends the call. A call that waits for its Challenge goes on: the short wait proves that
      // its end does not come.
      if (held === 0) await expect.poll(() => calls).toBe(0);
      else await new Promise((resolve) => { setTimeout(resolve, 50); });
      const unmounted = calls;
      fake.release();
      await expect.poll(() => calls).toBe(0);
      expect({ unmounted, unexpected: fake.unexpected }).toEqual({ unmounted: held, unexpected: [] });
    } finally {
      fake.release();
      if (mounted) await tab.unmount();
      await test.close();
    }
  });
});

// #2577: an Author Undo gives no card of a replaced answer back, so ⌘Z of its Acceptance waits for the Server. The
// Server closes no Reversal Proposal, so its card shows at the press (#2563).
it.each([["admitted", ADMITTED], ["not sent", SHOWN]] as const)("keeps no card for ⌘Z when a 重新生成 is %s", async (result, next) => {
  await withOrder(false, [], {}, async ({ histories, record, run }) => {
    const { decisions } = histories.of("018f0000-0000-7001-8000-000000257701");
    const change = (sourceRunId: string, reversal = false) => ({ cards: [{ reversal, proposalId: "", operationId: "",
      revisionId: "", blockId: "", sourceRunId, sourceDecisionId: "", text: "", eligible: true, expectedHeads: [] }] });
    decisions.set("1", change(run)).set("2", change("018f0000-0000-7001-8000-000000257702"))
      .set("3", change(run, true));
    await record.set(CLICKED(run));
    await record.set(next(run));
    expect([...decisions.keys()]).toEqual(result === "admitted" ? ["2", "3"] : ["1", "2", "3"]);
  });
});

it.each([["a Reversal Proposal", true], ["a Block edit", false]] as const)(
  "with ⌘Z after a 重新生成, shows the card of %s of the replaced answer: %s", async (_name, reversal) => {
  const test = await openBlocksWorkspace();
  const proposal = candidateFor(test.workspace);
  const run = proposal.source.run_id;
  const fake = server(test.workspace, proposal, [], [], [], {});
  const card = { reversal, proposalId: "018f0000-0000-7001-8000-000000256371", operationId: SECOND,
    revisionId: "018f0000-0000-7001-8000-000000256372", blockId: SECOND_BLOCK, sourceRunId: run, sourceDecisionId: "",
    text: "Second.", eligible: true, expectedHeads: [] };
  await withActEnvironment(async () => {
    const tab = await renderTab(test.workspace, [], fake.fetchImpl, undefined, (writing) => {
      let [from, shown] = [writing.snapshot(), { ...writing.snapshot(), undone: { cards: [card], text: false, answered: false } }];
      return { requestRecord: fakeRecord(CLICKED(run)).source, writing: { ...writing, snapshot: () => {
        if (writing.snapshot() !== from) [from, shown] = [writing.snapshot(), { ...shown, ...writing.snapshot(), undone: shown.undone }];
        return shown;
      } } };
    });
    try {
      // The candidate of the replaced answer goes, so the display has the reads and the 重新生成.
      await expect.poll(() => fake.requests.some((request) => request.endsWith(proposal.proposal_id))).toBe(true);
      await expect.poll(() => page(tab.host).cards).toEqual(reversal ? [card.proposalId] : []);
    } finally {
      await tab.unmount(); await test.close();
    }
  });
});
