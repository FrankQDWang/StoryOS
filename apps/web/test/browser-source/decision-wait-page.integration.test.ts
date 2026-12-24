import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";

import type { TimerHandle } from "../../src/challenge-admission-wait.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { decisionLockName } from "../../src/proposal-decision-flow.ts";
import { accepted, rejected, server, withdrawn, type Answer, type ChallengeAnswer, type Planned }
  from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, stored, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";

// #2188: the page of a decision whose Command Challenge gets a 429. The display gives its own timers to the wait of
// each call, so each test sees each timer of the wait and fires it.

const WAIT = "操作有些频繁，稍等片刻会自动继续。";
/** The `Retry-After` of each 429 here. No other timer of the page has this delay. */
const SECONDS = 37;
const CONDITION = "018f0000-0000-7001-8000-000000218801";

/**
 * A Proposal with the condition `proposal_recovery_conflict`: its card has the Withdrawal control. The validation of
 * such a Proposal is `conflicted` (crates/storyos-adapter-postgres/migrations/0001_release_1_baseline.sql:4924-4927,
 * crates/storyos-adapter-postgres/src/get_proposal.rs:22).
 */
const REF: string = "proposal_recovery_conflict_ref";
const recoveryConflict = (workspace: EditorReadyState) => ({ ...candidateFor(workspace), validation: "conflicted",
  condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } }) as Proposal;

type Page = ReturnType<typeof page>;
type Decision = { name: string; control: string; retry: string; plan: (answer: Answer) => Planned;
  settled: Answer; proposal: (workspace: EditorReadyState) => Proposal; stored: string;
  /** The page before the click, after a command 503, and after a new load of the stored record with no nonce. */
  before: (id: string) => Page; unconfirmed: (id: string) => Page; reloaded: (id: string) => Page;
  /** The card controls that stay during the wait: the copy is not a decision. */
  kept: string[];
  /** A first call takes the candidate away at the click (ADR 0123): each decision of this file. */
  away?: true;
  /** The status at the click of a first call, before the wait, when it is not empty: an Accept shows its sentence. */
  atClick?: (id: string) => unknown;
  /** A retry of the status line also takes the candidate away at the click: an Accept (ADR 0123, #2296). */
  retryAway?: true;
  /**
   * The calls of `onAccepted` and `onDecisionEnd`, and the stored records, after the end of a decision that settled,
   * and after the end of a decision whose command got a 503. Accept and Reject send the command one time after a 503,
   * and two times only when the first send gets no answer.
   */
  ends: { settled: End; "503": End };
  /** The stored record after a command that got no answer. */
  noAnswer: string };
type End = { calls: string[]; stored: string[] };
/** The page of a decision whose result is not confirmed: the status with its retry button. */
const retryPage = (id: string, editable: string, controls: string[], status: string, retry: string): Page => ({
  editable, cards: [id], controls: controls.map((label) => [id, label]), statuses: [[id, `${status}${retry}`, [retry]]] });
const DECISIONS: Decision[] = [
  { name: "Acceptance", control: "接受", retry: "重试接受", plan: accepted, settled: { kind: "applied" }, away: true,
    atClick: (id) => [[id, "已接受，正文已更新。", []]], retryAway: true, proposal: candidateFor, stored: "flight frozen", kept: [], noAnswer: "flight delivery_unknown nonce",
    ends: { settled: { calls: ["onAccepted true", "onDecisionEnd"], stored: [] },
      "503": { calls: ["onAccepted false", "onDecisionEnd"], stored: ["flight delivery_unknown nonce"] } },
    before: (id) => ({ editable: "true", cards: [id], controls: [[id, "接受"], [id, "拒绝"]], statuses: [] }),
    unconfirmed: (id) => retryPage(id, "false", ["重试接受"], "接受结果暂不可确认。请刷新检查，或重试同一操作。", "重试接受"),
    reloaded: (id) => retryPage(id, "false", ["重试接受"], "接受结果尚未确认。请重试同一操作。", "重试接受") },
  { name: "Rejection", control: "拒绝", retry: "重试拒绝", plan: rejected, settled: { kind: "resolved" }, away: true,
    proposal: candidateFor, stored: "flight frozen", kept: [], noAnswer: "flight delivery_unknown nonce",
    ends: { settled: { calls: ["onDecisionEnd"], stored: [] },
      "503": { calls: ["onAccepted false", "onDecisionEnd"], stored: ["flight delivery_unknown nonce"] } },
    before: (id) => ({ editable: "true", cards: [id], controls: [[id, "接受"], [id, "拒绝"]], statuses: [] }),
    unconfirmed: (id) => retryPage(id, "false", ["重试拒绝"], "拒绝结果尚未确认。请重试同一操作。", "重试拒绝"),
    reloaded: (id) => retryPage(id, "false", ["重试拒绝"], "拒绝结果尚未确认。请重试同一操作。", "重试拒绝") },
  { name: "Withdrawal", control: "撤回", retry: "重试撤回", plan: withdrawn, settled: { kind: "resolved" }, away: true,
    proposal: recoveryConflict, stored: "withdrawal unresolved", kept: ["复制"], noAnswer: "withdrawal unresolved nonce",
    ends: { settled: { calls: ["onAccepted false", "onDecisionEnd"], stored: ["withdrawal settled nonce"] },
      "503": { calls: ["onDecisionEnd"], stored: ["withdrawal unresolved nonce"] } },
    before: (id) => ({ editable: "true", cards: [id], controls: [[id, "拒绝"], [id, "撤回"], [id, "复制"]],
      statuses: [[id, "候选文字的恢复材料冲突，正文保持不变。", []]] }),
    unconfirmed: (id) => retryPage(id, "true", ["拒绝", "复制"], "撤回结果尚未确认。请重试同一操作。", "重试撤回"),
    reloaded: (id) => retryPage(id, "true", ["拒绝", "复制"], "撤回结果尚未确认。请重试同一操作。", "重试撤回") },
];
/** The page after a decision that settled: the card goes, and the editor is editable. */
const SETTLED: Page = { editable: "true", cards: [], controls: [], statuses: [] };
/**
 * The page during the wait of a decision: `retry` is the retry button of the status during the wait of a retry. A first
 * call of a reject or a withdrawal took its candidate away at the click, and a retry keeps it.
 */
const waitPage = (decision: Decision, id: string, retry?: string): Page => retry === undefined && decision.away
  ? { editable: "false", cards: [], controls: [], statuses: [[id, WAIT, []]] }
  : retry === undefined ? { editable: "false", cards: [id], controls: decision.kept.map((label) => [id, label]),
    statuses: [[id, WAIT, []]] }
  // The card of the retry keeps its 拒绝, disabled (#2604).
  : { editable: "false", cards: [id], controls: [...decision.name === "Withdrawal" ? [[id, "拒绝", "disabled"]] : [],
    ...decision.kept.map((label) => [id, label])],
    statuses: [[id, `${WAIT}${retry}`, [retry]]] };

/** Timers that keep each callback until `fire`, and record each delay, each handle, and each cleared handle. */
function heldTimers() {
  const delays: number[] = [];
  const handles: TimerHandle[] = [];
  const cleared: TimerHandle[] = [];
  const callbacks: (() => void)[] = [];
  return { delays, handles, cleared,
    fire: () => { for (const callback of callbacks.splice(0)) callback(); },
    setTimeoutImpl: (callback: () => void, timeout: number): TimerHandle => {
      delays.push(timeout);
      callbacks.push(callback);
      handles.push(1000 + handles.length);
      return handles.at(-1)!;
    },
    clearTimeoutImpl: (timer: TimerHandle) => { cleared.push(timer); } };
}

/** The global timers with the delay of the wait: a wait that does not use the timers of the display. */
const globalWaits = vi.spyOn(globalThis, "setTimeout");
afterEach(() => { globalWaits.mockClear(); });
const globalWaitCount = () => globalWaits.mock.calls.filter(([, timeout]) => timeout === SECONDS * 1000).length;

/** The status line of the Proposal, and whether each of its buttons is disabled. */
const statusButtons = (host: HTMLElement, proposal: Proposal) => [...host.querySelectorAll<HTMLButtonElement>(
  `[data-proposal-decision="${proposal.proposal_id}"] button`)].map((button) => [button.textContent, button.disabled]);

/**
 * The mounted display of `proposal` with `timers` as its Challenge timers. `calls` gets each call of `onAccepted` and
 * of `onDecisionEnd`. `check` can unmount the display before its end.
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
 * delay of the 429. A wait with other timers, or no wait, fails here at once. `atClick` is the status that the click
 * shows before the wait: a first call shows no status while its candidate is away.
 */
async function waitsWithTheTimersOfTheDisplay(host: HTMLElement, timers: ReturnType<typeof heldTimers>,
  before: unknown, atClick: unknown = before) {
  await expect.poll(() => timers.delays.length + globalWaitCount()
    + ([before, atClick].some((shown) => JSON.stringify(page(host).statuses) === JSON.stringify(shown)) ? 0 : 1))
    .toBeGreaterThan(0);
  expect({ timers: timers.delays, global: globalWaitCount() }).toEqual({ timers: [SECONDS * 1000], global: 0 });
}

const card = (proposal: Proposal) => `.block-proposal[data-proposal-id="${proposal.proposal_id}"]`;
const status = (proposal: Proposal) => `[data-proposal-decision="${proposal.proposal_id}"]`;

/**
 * One click on the decision control of a new workspace, with one command answer. With `wait`, the first Challenge
 * request gets a 429. It expects the page before the click, during the wait, and after the end of the decision
 * (`onDecisionEnd`).
 */
async function click(decision: Decision, answer: Answer, wait: boolean, after: (id: string) => Page) {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = decision.proposal(workspace);
  const id = proposal.proposal_id;
  const challenges: ChallengeAnswer[] = wait ? [`429 ${SECONDS}`, "ok"] : ["ok"];
  const transport = server(workspace, proposal, [decision.plan(answer)], [], challenges);
  const timers = heldTimers();
  const calls: string[] = [];
  try {
    await display(workspace, proposal, transport.fetchImpl, timers, calls, async (tab, click) => {
      await expect.poll(() => page(tab.host)).toEqual(decision.before(id));
      const before = page(tab.host).statuses;
      await click(card(proposal), decision.control);
      if (wait) {
        await waitsWithTheTimersOfTheDisplay(tab.host, timers, before, decision.atClick?.(id) ?? []);
        await expect.poll(() => page(tab.host)).toEqual(waitPage(decision, id));
        expect({ challenges: transport.challengeKeys.length, commands: transport.commands.length, calls })
          .toEqual({ challenges: 1, commands: 0, calls: [] });
        await act(async () => { timers.fire(); });
      }
      await expect.poll(() => calls).toContain("onDecisionEnd");
      await expect.poll(() => page(tab.host)).toEqual(after(id));
      expect(tab.failures).toEqual([]);
    });
    return { challenges: transport.challengeKeys.length, keys: new Set(transport.challengeKeys).size,
      commands: transport.commands.length, timers: timers.delays, unexpected: transport.unexpected, calls,
      stored: await stored(workspace) };
  } finally {
    await test.close();
  }
}

it.each(DECISIONS.flatMap((decision) => (["settled", "503"] as const).map((outcome) => ({ ...decision, outcome }))))(
  "$name: a 429 of the Command Challenge shows the wait with no decision control and a read-only editor, and after "
  + "the wait the command answer $outcome shows the page of the same click with no 429", async (decision) => {
  const answer = decision.outcome === "settled" ? decision.settled : "503";
  const after = decision.outcome === "settled" ? () => SETTLED : decision.unconfirmed;
  const end = decision.ends[decision.outcome];
  expect({ noWait: await click(decision, answer, false, after), wait: await click(decision, answer, true, after) })
    .toEqual({ noWait: { challenges: 1, keys: 1, commands: 1, timers: [], unexpected: [], ...end },
      wait: { challenges: 2, keys: 1, commands: 1, timers: [SECONDS * 1000], unexpected: [], ...end } });
});

it.each(DECISIONS)("$name: an unmount during the wait of a first call or of a retry clears the timer of the wait, "
  + "sends nothing more, keeps the stored record with no nonce, and ends no decision; the next load shows the retry, "
  + "which waits again with the same key", async (decision) => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = decision.proposal(workspace);
  const id = proposal.proposal_id;
  const transport = server(workspace, proposal, [decision.plan(decision.settled)], [],
    [`429 ${SECONDS}`, `429 ${SECONDS}`, `429 ${SECONDS}`, "ok"]);
  const calls: string[] = [];
  /** Clicks `label` in `selector`, waits, and unmounts. Then it waits for the end of the call. */
  const unmountDuringTheWait = async (selector: string, label: string, page_: (id: string) => Page,
    atClick?: unknown) => {
    const timers = heldTimers();
    let requests = 0;
    await display(workspace, proposal, transport.fetchImpl, timers, calls, async (tab, click, unmount) => {
      await expect.poll(() => page(tab.host)).toEqual(page_(id));
      const before = page(tab.host).statuses;
      await click(selector, label);
      await waitsWithTheTimersOfTheDisplay(tab.host, timers, before, atClick ?? before);
      requests = transport.requests.length;
      await unmount();
    });
    // The call holds the decision lock until it ends. The lock goes to this request in a later task, after the
    // handler of the call ended.
    await navigator.locks.request(decisionLockName(workspace, id), async () => {});
    return { cleared: timers.cleared, handles: timers.handles, requests: transport.requests.slice(requests),
      challenges: transport.challengeKeys.length, commands: transport.commands.length, stored: await stored(workspace),
      calls: [...calls] };
  };
  try {
    expect(await unmountDuringTheWait(card(proposal), decision.control, decision.before, decision.atClick?.(id) ?? []))
      .toEqual({
      cleared: [1000], handles: [1000], requests: [], challenges: 1, commands: 0, stored: [decision.stored], calls: [] });
    expect(await unmountDuringTheWait(status(proposal), decision.retry, decision.reloaded,
      decision.retryAway ? decision.atClick?.(id) : undefined)).toEqual({
      cleared: [1000], handles: [1000], requests: [], challenges: 2, commands: 0, stored: [decision.stored], calls: [] });
    const last = heldTimers();
    await display(workspace, proposal, transport.fetchImpl, last, calls, async (tab, click) => {
      await expect.poll(() => page(tab.host)).toEqual(decision.reloaded(id));
      const before = page(tab.host).statuses;
      await click(status(proposal), decision.retry);
      await waitsWithTheTimersOfTheDisplay(tab.host, last, before,
        decision.retryAway ? decision.atClick?.(id) : undefined);
      await expect.poll(() => statusButtons(tab.host, proposal))
        .toEqual(decision.retryAway ? [] : [[decision.retry, true]]);
      await expect.poll(() => page(tab.host))
        .toEqual(waitPage(decision, id, decision.retryAway ? undefined : decision.retry));
      await act(async () => { last.fire(); });
      await expect.poll(() => calls).toContain("onDecisionEnd");
      await expect.poll(() => page(tab.host)).toEqual(SETTLED);
      expect(tab.failures).toEqual([]);
    });
    expect({ challenges: transport.challengeKeys.length, keys: new Set(transport.challengeKeys).size,
      commands: transport.commands.length, timers: last.delays, unexpected: transport.unexpected, calls,
      stored: await stored(workspace) })
      .toEqual({ challenges: 4, keys: 1, commands: 1, timers: [SECONDS * 1000], unexpected: [],
        ...decision.ends.settled });
  } finally {
    await test.close();
  }
});

/** The command answers of a click whose command has no answer: the flows of Accept and Reject send it two times. */
const noAnswer = (decision: Decision, last: Answer) => decision.name === "Withdrawal" ? [decision.plan(last)]
  : [decision.plan("lost"), decision.plan(last)];

// Rule 4: an unmount before the Challenge request starts (during the flush of the editor) ends the call the same way
// when the flow comes to the Challenge request: it sends nothing.
it.each(DECISIONS.filter((decision) => decision.name !== "Withdrawal"))("$name: an unmount during the flush of the "
  + "editor sends no Challenge request, keeps the flight frozen with no nonce, and ends no decision; the next load "
  + "shows the retry", async (decision) => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = decision.proposal(workspace);
  const id = proposal.proposal_id;
  const transport = server(workspace, proposal, [decision.plan(decision.settled)]);
  const calls: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let flushes = 0;
  let requests = 0;
  const timers = heldTimers();
  try {
    await withActEnvironment(async () => {
      // The flush of the editor ends only after `release`.
      const tab = await renderTab(workspace, [{ proposalId: id, runId: proposal.source.run_id,
        decisionId: proposal.source.decision_id }], transport.fetchImpl,
      async (settled) => { calls.push(`onAccepted ${settled}`); }, (writing) => ({
        challengeTimers: timers, onDecisionEnd: () => { calls.push("onDecisionEnd"); },
        writing: { ...writing, flush: async () => {
          flushes += 1;
          const flushed = writing.flush();
          await held;
          return flushed;
        } } }));
      await expect.poll(() => page(tab.host)).toEqual(decision.before(id));
      const control = [...tab.host.querySelectorAll<HTMLButtonElement>(`${card(proposal)} button`)]
        .find((button) => button.textContent === decision.control);
      await act(async () => { control?.click(); });
      await expect.poll(() => flushes).toBe(1);
      requests = transport.requests.length;
      await tab.unmount();
    });
    release();
    // The flow writes the flight before the Challenge request, and holds the decision lock until it ends.
    await expect.poll(() => stored(workspace)).toEqual([decision.stored]);
    await navigator.locks.request(decisionLockName(workspace, id), async () => {});
    expect({ requests: transport.requests.slice(requests), challenges: transport.challengeKeys.length,
      commands: transport.commands.length, stored: await stored(workspace), calls, timers: timers.delays })
      .toEqual({ requests: [], challenges: 0, commands: 0, stored: [decision.stored], calls: [], timers: [] });
    await display(workspace, proposal, transport.fetchImpl, heldTimers(), calls, async (tab) => {
      await expect.poll(() => page(tab.host)).toEqual(decision.reloaded(id));
    });
    expect(transport.unexpected).toEqual([]);
  } finally {
    await test.close();
  }
});

// Rule 4: the display reads the mark of the flow and not the value that the call threw. A command that throws a revoked
// `Proxy` takes the catch of today of an Accept retry and of a Reject retry, as a command whose `fetch` throws a
// `TypeError`. The other four catches read the thrown value on 903656bb, and this ticket does not change them.
it.each(DECISIONS.filter((decision) => decision.name !== "Withdrawal"))(
  "$name, retry: a command that throws a revoked Proxy gives the page and the calls of a command with no answer",
  async (decision) => {
  const run = async (last: Answer) => {
    const test = await openJournalAppendTestWorkspace();
    const { workspace } = test;
    const proposal = decision.proposal(workspace);
    const id = proposal.proposal_id;
    // The retry follows a first call whose Challenge request had no answer.
    const transport = server(workspace, proposal, noAnswer(decision, last), [], ["lost", "ok"]);
    const calls: string[] = [];
    let shown: Page | undefined;
    // A catch that reads a revoked Proxy throws, and its call ends with a rejection that nothing handles.
    const rejections: string[] = [];
    const onRejection = (event: PromiseRejectionEvent) => { rejections.push(event.type); };
    window.addEventListener("unhandledrejection", onRejection);
    const timers = heldTimers();
    try {
      await display(workspace, proposal, transport.fetchImpl, timers, calls, async (tab, click) => {
        await expect.poll(() => page(tab.host)).toEqual(decision.before(id));
        await click(card(proposal), decision.control);
        await expect.poll(() => statusButtons(tab.host, proposal)).toEqual([[decision.retry, false]]);
        calls.length = 0;
        await click(status(proposal), decision.retry);
        await expect.poll(() => calls).toContain("onDecisionEnd");
        await expect.poll(() => statusButtons(tab.host, proposal)).toEqual([[decision.retry, false]]);
        await expect.poll(() => page(tab.host).controls).toEqual([[id, decision.retry]]);
        shown = page(tab.host);
        expect(tab.failures).toEqual([]);
      });
      // The event of an unhandled rejection comes after the tasks of the call.
      await new Promise((resolve) => { setTimeout(resolve, 0); });
      return { page: shown, calls, challenges: transport.challengeKeys.length, keys: new Set(transport.challengeKeys).size,
        commands: transport.commands.length, timers: timers.delays, stored: await stored(workspace),
        unexpected: transport.unexpected, rejections };
    } finally {
      window.removeEventListener("unhandledrejection", onRejection);
      await test.close();
    }
  };
  const revoked = await run("revoked");
  const lost = await run("lost");
  expect({ revoked: [revoked.unexpected, revoked.rejections], lost: [lost.unexpected, lost.rejections] })
    .toEqual({ revoked: [[], []], lost: [[], []] });
  expect(revoked).toEqual(lost);
  expect({ calls: revoked.calls, challenges: revoked.challenges, keys: revoked.keys, commands: revoked.commands,
    timers: revoked.timers, stored: revoked.stored }).toEqual({
    // The catch of a Reject retry calls no `onAccepted` (block-proposal-display.tsx, `retryRejection`).
    calls: decision.name === "Acceptance" ? ["onAccepted false", "onDecisionEnd"] : ["onDecisionEnd"], challenges: 2,
    keys: 1, commands: 2, timers: [], stored: [decision.noAnswer] });
});

// Rule 4: the mark is true only for a call that ended by the cancel. A call that the unmount found with an open
// Challenge request, whose Challenge then got a good answer and whose command then got no answer, takes the catch of
// today.
it.each(DECISIONS)("$name: an unmount while the Challenge request is open, a good answer, and a command with no "
  + "answer take the catch of today", async (decision) => {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = decision.proposal(workspace);
  const id = proposal.proposal_id;
  const transport = server(workspace, proposal, noAnswer(decision, "lost"));
  const calls: string[] = [];
  const send = transport.fetchImpl;
  let unmountNow: (() => Promise<void>) | undefined;
  let unmounted = false;
  // The display unmounts while the Challenge request is open: the request then gets its answer.
  const fetchImpl: typeof fetch = async (input, init) => {
    if (unmountNow !== undefined && String(input instanceof Request ? input.url : input)
      .endsWith("/anti-forgery-challenges")) {
      const unmount = unmountNow;
      unmountNow = undefined;
      await unmount();
      unmounted = true;
    }
    return send(input, init);
  };
  const timers = heldTimers();
  try {
    await display(workspace, proposal, fetchImpl, timers, calls, async (tab, click, unmount) => {
      await expect.poll(() => page(tab.host)).toEqual(decision.before(id));
      unmountNow = unmount;
      await click(card(proposal), decision.control);
      await expect.poll(() => unmounted).toBe(true);
    });
    await expect.poll(() => calls).toContain("onDecisionEnd");
    await navigator.locks.request(decisionLockName(workspace, id), async () => {});
    expect({ calls, challenges: transport.challengeKeys.length, commands: transport.commands.length,
      unexpected: transport.unexpected, timers: timers.delays, stored: await stored(workspace) }).toEqual({
      calls: decision.name === "Withdrawal" ? ["onDecisionEnd"] : ["onAccepted false", "onDecisionEnd"],
      challenges: 1, commands: decision.name === "Withdrawal" ? 1 : 2, unexpected: [], timers: [],
      stored: [decision.noAnswer] });
  } finally {
    await test.close();
  }
});
