import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { TimerHandle } from "../../src/challenge-admission-wait.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { requestResult } from "../../src/indexed-db-request.ts";
import { accepted, rejected, server, withdrawn, type Answer, type Planned } from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";

// #2188: the page of a decision whose Command Challenge gets a 429. The display gives its own timers to the wait of
// each call, so each test sees each timer of the wait and fires it.

const WAIT = "操作有些频繁，稍等片刻会自动继续。";
/** The `Retry-After` of each 429 here. No other timer of the page has this delay. */
const SECONDS = 37;
const CONDITION = "018f0000-0000-7001-8000-000000218801";

/** A Proposal with the condition `proposal_recovery_conflict`: its card has the Withdrawal control. */
const REF: string = "proposal_recovery_conflict_ref";
const recoveryConflict = (workspace: EditorReadyState) => ({ ...candidateFor(workspace), condition_refs: [CONDITION],
  source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } }) as Proposal;

type Decision = { name: string; control: string; retry: string; plan: (answer: Answer) => Planned;
  settled: Answer; unconfirmed: string; reloaded: string; proposal: (workspace: EditorReadyState) => Proposal;
  stored: string; kept: string[] };
const DECISIONS: Decision[] = [
  { name: "Acceptance", control: "✓ 接受", retry: "重试接受", plan: accepted, settled: { kind: "applied" },
    unconfirmed: "接受结果暂不可确认。请刷新检查，或重试同一操作。", reloaded: "接受结果尚未确认。请重试同一操作。",
    proposal: candidateFor, stored: "flight frozen", kept: [] },
  { name: "Rejection", control: "× 拒绝", retry: "重试拒绝", plan: rejected, settled: { kind: "resolved" },
    unconfirmed: "拒绝结果尚未确认。请重试同一操作。", reloaded: "拒绝结果尚未确认。请重试同一操作。",
    proposal: candidateFor, stored: "flight frozen", kept: [] },
  { name: "Withdrawal", control: "撤回", retry: "重试撤回", plan: withdrawn, settled: { kind: "resolved" },
    unconfirmed: "撤回结果尚未确认。请重试同一操作。", reloaded: "撤回结果尚未确认。请重试同一操作。",
    // The copy is not a decision: it stays during the wait.
    proposal: recoveryConflict, stored: "withdrawal unresolved", kept: ["复制"] },
];

/** Timers that keep each callback until `fire`, and record each delay and each cleared timer. */
function heldTimers() {
  const delays: number[] = [];
  const cleared: TimerHandle[] = [];
  const callbacks: (() => void)[] = [];
  return { delays, cleared,
    fire: () => { for (const callback of callbacks.splice(0)) callback(); },
    setTimeoutImpl: (callback: () => void, timeout: number): TimerHandle => {
      delays.push(timeout);
      callbacks.push(callback);
      return delays.length;
    },
    clearTimeoutImpl: (timer: TimerHandle) => { cleared.push(timer); } };
}

/** The global timers with the delay of the wait: a wait that does not use the timers of the display. */
const globalWaits = vi.spyOn(globalThis, "setTimeout");
afterEach(() => { globalWaits.mockClear(); });
const globalWaitCount = () => globalWaits.mock.calls.filter(([, timeout]) => timeout === SECONDS * 1000).length;

/** The stored decision records: each flight of the Journal and each Withdrawal record. */
async function stored(workspace: EditorReadyState): Promise<string[]> {
  const rows = await requestResult(workspace.database.transaction("metadata", "readonly").objectStore("metadata")
    .getAll()) as { key?: unknown; journal_submission_group_id?: unknown; settlement?: string; nonce?: string }[];
  const flight = (row: (typeof rows)[number]) => typeof row.journal_submission_group_id === "string";
  return rows.filter((row) => flight(row) || (typeof row.key === "string" && row.key.startsWith("withdraw:")))
    .map((row) => `${flight(row) ? "flight" : "withdrawal"} ${row.settlement}${row.nonce === undefined ? "" : " nonce"}`);
}

/** The status line of the Proposal, and whether each of its buttons is disabled. */
const statusButtons = (host: HTMLElement, proposal: Proposal) => [...host.querySelectorAll<HTMLButtonElement>(
  `[data-proposal-decision="${proposal.proposal_id}"] button`)].map((button) => [button.textContent, button.disabled]);

/**
 * The mounted display of `proposal` with `timers` as its Challenge timers. `calls` gets each call of `onAccepted` and
 * of `onDecisionEnd`.
 * `check` can unmount the display before its end.
 */
async function display(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch,
  timers: ReturnType<typeof heldTimers>, calls: string[], check: (tab: Awaited<ReturnType<typeof renderTab>>,
    click: (selector: string, label: string) => Promise<void>, unmount: () => Promise<void>) => Promise<void>) {
  await withActEnvironment(async () => {
    const tab = await renderTab(workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
      decisionId: proposal.source.decision_id }], fetchImpl, async (settled) => { calls.push(`onAccepted ${settled}`); },
    { challengeTimers: timers, onDecisionEnd: () => { calls.push("onDecisionEnd"); } });
    let mounted = true;
    const click = async (selector: string, label: string) => {
      const control = [...tab.host.querySelectorAll<HTMLButtonElement>(`${selector} button`)]
        .find((button) => button.textContent === label);
      if (control === undefined) throw new Error(`No control ${label}: ${JSON.stringify(page(tab.host))}`);
      await act(async () => { control.click(); });
    };
    try {
      await check(tab, click, async () => { mounted = false; await tab.unmount(); });
    } finally {
      if (mounted) await tab.unmount();
    }
  });
}

/**
 * Waits until the decision waits or ends, and expects that it waits with the timers of the display: one timer of the
 * delay of the 429. A wait with other timers, or no wait, fails here at once.
 */
async function waitsWithTheTimersOfTheDisplay(host: HTMLElement, timers: ReturnType<typeof heldTimers>,
  before: unknown) {
  await expect.poll(() => timers.delays.length + globalWaitCount()
    + (JSON.stringify(page(host).statuses) === JSON.stringify(before) ? 0 : 1)).toBeGreaterThan(0);
  expect({ timers: timers.delays, global: globalWaitCount() }).toEqual({ timers: [SECONDS * 1000], global: 0 });
}

const card = (proposal: Proposal) => `.block-proposal[data-proposal-id="${proposal.proposal_id}"]`;
const status = (proposal: Proposal) => `[data-proposal-decision="${proposal.proposal_id}"]`;

it.each(DECISIONS.flatMap((decision) => (["settled", "503"] as const).map((outcome) => ({ ...decision, outcome }))))(
  "$name: a 429 of the Command Challenge shows the wait with no card controls and a read-only editor, and after the "
  + "wait the command answer $outcome shows as with no wait", async (decision) => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = decision.proposal(workspace);
  const transport = server(workspace, proposal, [decision.plan(decision.outcome === "settled" ? decision.settled : "503")],
    [], [`429 ${SECONDS}`, "ok"]);
  const timers = heldTimers();
  const calls: string[] = [];
  try {
    await display(workspace, proposal, transport.fetchImpl, timers, calls, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain(decision.control);
      const before = page(tab.host).statuses;
      await click(card(proposal), decision.control);
      await waitsWithTheTimersOfTheDisplay(tab.host, timers, before);
      await expect.poll(() => page(tab.host)).toEqual({ editable: "false", cards: [proposal.proposal_id],
        controls: decision.kept.map((label) => [proposal.proposal_id, label]),
        statuses: [[proposal.proposal_id, WAIT, []]] });
      expect({ challenges: transport.challengeKeys.length, commands: transport.commands.length, calls })
        .toEqual({ challenges: 1, commands: 0, calls: [] });
      await act(async () => { timers.fire(); });
      await expect.poll(() => transport.commands.length).toBe(1);
      if (decision.outcome === "settled") {
        await expect.poll(() => page(tab.host)).toEqual({ editable: "true", cards: [], controls: [], statuses: [] });
      } else {
        await expect.poll(() => statusButtons(tab.host, proposal)).toEqual([[decision.retry, false]]);
        expect(page(tab.host).statuses).toEqual([[proposal.proposal_id, `${decision.unconfirmed}${decision.retry}`,
          [decision.retry]]]);
      }
      expect(tab.failures).toEqual([]);
    });
    expect({ challenges: transport.challengeKeys.length, keys: new Set(transport.challengeKeys).size,
      commands: transport.commands.length, timers: timers.delays, unexpected: transport.unexpected })
      .toEqual({ challenges: 2, keys: 1, commands: 1, timers: [SECONDS * 1000], unexpected: [] });
  } finally {
    await test.close();
  }
});

/** Waits two timer turns: a call ends after the cancel of its wait. */
const callEnds = async () => { for (const _ of [1, 2]) await new Promise((resolve) => { setTimeout(resolve, 0); }); };

it.each(DECISIONS)("$name: an unmount during the wait of a first call or of a retry clears the timer, sends nothing "
  + "more, keeps the stored record with no nonce, and ends no decision; the next load shows the retry, which waits "
  + "again with the same key", async (decision) => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = decision.proposal(workspace);
  const transport = server(workspace, proposal, [decision.plan(decision.settled)], [],
    [`429 ${SECONDS}`, `429 ${SECONDS}`, `429 ${SECONDS}`, "ok"]);
  const calls: string[] = [];
  /** The state after an unmount during the wait of the call with `timers`. */
  const afterUnmount = async (timers: ReturnType<typeof heldTimers>) => {
    await callEnds();
    return { cleared: timers.cleared.length, challenges: transport.challengeKeys.length,
      commands: transport.commands.length, stored: await stored(workspace), calls };
  };
  const reloaded = (tab: Awaited<ReturnType<typeof renderTab>>) => expect.poll(() => statusButtons(tab.host, proposal))
    .toEqual([[decision.retry, false]]);
  try {
    const first = heldTimers();
    await display(workspace, proposal, transport.fetchImpl, first, calls, async (tab, click, unmount) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain(decision.control);
      const before = page(tab.host).statuses;
      await click(card(proposal), decision.control);
      await waitsWithTheTimersOfTheDisplay(tab.host, first, before);
      await unmount();
    });
    expect(await afterUnmount(first)).toEqual({ cleared: 1, challenges: 1, commands: 0, stored: [decision.stored],
      calls: [] });
    const retry = heldTimers();
    await display(workspace, proposal, transport.fetchImpl, retry, calls, async (tab, click, unmount) => {
      await reloaded(tab);
      const before = page(tab.host).statuses;
      await click(status(proposal), decision.retry);
      await waitsWithTheTimersOfTheDisplay(tab.host, retry, before);
      await unmount();
    });
    expect(await afterUnmount(retry)).toEqual({ cleared: 1, challenges: 2, commands: 0, stored: [decision.stored],
      calls: [] });
    const last = heldTimers();
    await display(workspace, proposal, transport.fetchImpl, last, calls, async (tab, click) => {
      await reloaded(tab);
      const before = page(tab.host).statuses;
      expect(before).toEqual([[proposal.proposal_id, `${decision.reloaded}${decision.retry}`, [decision.retry]]]);
      await click(status(proposal), decision.retry);
      await waitsWithTheTimersOfTheDisplay(tab.host, last, before);
      await expect.poll(() => statusButtons(tab.host, proposal)).toEqual([[decision.retry, true]]);
      expect(page(tab.host)).toEqual({ editable: "false", cards: [proposal.proposal_id],
        controls: decision.kept.map((label) => [proposal.proposal_id, label]),
        statuses: [[proposal.proposal_id, `${WAIT}${decision.retry}`, [decision.retry]]] });
      await act(async () => { last.fire(); });
      await expect.poll(() => page(tab.host).cards).toEqual([]);
      expect(tab.failures).toEqual([]);
    });
    expect({ challenges: transport.challengeKeys.length, keys: new Set(transport.challengeKeys).size,
      commands: transport.commands.length, timers: last.delays, unexpected: transport.unexpected })
      .toEqual({ challenges: 4, keys: 1, commands: 1, timers: [SECONDS * 1000], unexpected: [] });
  } finally {
    await test.close();
  }
});
