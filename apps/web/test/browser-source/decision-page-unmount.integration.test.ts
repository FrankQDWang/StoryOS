import { act } from "react";
import { expect, it } from "vitest";

import type { EditorReadyState } from "../../src/editor-types.ts";
import { decisionLockName } from "../../src/proposal-decision-flow.ts";
import { accepted, rejected, server, withdrawn, type Answer, type FakeOptions, type Planned }
  from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, stored, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";

// The end of the display during a decision (#2188). The command of the decision goes also after it, and its answer
// settles the stored record.

const CONDITION = "018f0000-0000-7001-8000-000000218801";
/**
 * A Proposal with the condition `proposal_recovery_conflict`: its card has the Withdrawal control. The validation of
 * such a Proposal is `conflicted` (crates/storyos-adapter-postgres/migrations/0001_release_1_baseline.sql:4924-4927,
 * crates/storyos-adapter-postgres/src/get_proposal.rs:22).
 */
const REF: string = "proposal_recovery_conflict_ref";
const recoveryConflict = (workspace: EditorReadyState) => ({ ...candidateFor(workspace), validation: "conflicted",
  condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } }) as Proposal;

type Decision = { name: string; control: string; retry: string; plan: (answer: Answer) => Planned; settled: Answer;
  proposal: (workspace: EditorReadyState) => Proposal;
  /** The stored records after a decision that settled, and after a command that got no answer. */
  after: { settled: string[]; noAnswer: string[] };
  /** The calls of the display after a command that got no answer. */
  calls: string[];
  /** The number of times that the flow sends a command that gets no answer. */
  sends: number };
const DECISIONS: Decision[] = [
  { name: "Acceptance", control: "接受", retry: "重试接受", plan: accepted, settled: { kind: "applied" },
    proposal: candidateFor, after: { settled: [], noAnswer: ["flight delivery_unknown"] },
    calls: ["onAccepted false", "onDecisionEnd"], sends: 2 },
  { name: "Rejection", control: "拒绝", retry: "重试拒绝", plan: rejected, settled: { kind: "resolved" },
    proposal: candidateFor, after: { settled: [], noAnswer: ["flight delivery_unknown"] },
    calls: ["onAccepted false", "onDecisionEnd"], sends: 2 },
  { name: "Withdrawal", control: "撤回", retry: "重试撤回", plan: withdrawn, settled: { kind: "resolved" },
    proposal: recoveryConflict, after: { settled: ["withdrawal settled"], noAnswer: ["withdrawal unresolved"] },
    calls: ["onDecisionEnd"], sends: 1 },
];

/** The mounted display of the Proposal of `decision`. `calls` gets each call of `onAccepted` and of `onDecisionEnd`. */
async function withDisplay(decision: Decision, answers: Answer[], options: FakeOptions, check: (view: {
  transport: ReturnType<typeof server>; workspace: EditorReadyState; proposal: Proposal; calls: string[];
  click: (label: string) => Promise<void>; retry: () => HTMLButtonElement | undefined; host: HTMLElement;
  /** From now, the flush of the editor waits until `release`. */
  hold: () => { flushes: () => number; release: () => void };
  unmount: () => Promise<void>; reload: () => Promise<string[]> }) => Promise<void>) {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = decision.proposal(workspace);
  const transport = server(workspace, proposal, answers.map(decision.plan), [], options);
  const calls: string[] = [];
  const flush = { count: 0, held: undefined as Promise<void> | undefined };
  const render = () => renderTab(workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
    decisionId: proposal.source.decision_id }], transport.fetchImpl,
  async (settled) => { calls.push(`onAccepted ${settled}`); }, (writing) => ({
    onDecisionEnd: () => { calls.push("onDecisionEnd"); },
    writing: { ...writing, flush: async () => {
      flush.count += 1;
      const flushed = writing.flush();
      await flush.held;
      return flushed;
    } } }));
  try {
    await withActEnvironment(async () => {
      const tab = await render();
      let mounted = true;
      const buttons = (host: HTMLElement) => [...host.querySelectorAll<HTMLButtonElement>("button")];
      try {
        await expect.poll(() => page(tab.host).controls.map(([, label]) => label)).toContain(decision.control);
        await check({ transport, workspace, proposal, calls, host: tab.host,
          click: async (label) => {
            // The retry is in the card and in the status line. The one of the status line comes last.
            const control = buttons(tab.host).filter((button) => button.textContent === label).at(-1);
            if (control === undefined) throw new Error(`No control ${label}: ${JSON.stringify(page(tab.host))}`);
            await act(async () => { control.click(); });
          },
          retry: () => buttons(tab.host).filter((button) => button.textContent === decision.retry).at(-1),
          hold: () => {
            let release!: () => void;
            flush.held = new Promise<void>((resolve) => { release = resolve; });
            return { flushes: () => flush.count, release };
          },
          unmount: async () => { mounted = false; await tab.unmount(); },
          reload: async () => {
            const next = await render();
            try {
              await expect.poll(() => next.host.querySelector("[data-manuscript-editor]")).not.toBeNull();
              await expect.poll(() => transport.events.at(-1)?.startsWith("read")).toBe(true);
              return buttons(next.host).map((button) => button.textContent ?? "").filter((label) => label.startsWith("重试"));
            } finally {
              await next.unmount();
            }
          } });
      } finally {
        if (mounted) await tab.unmount();
      }
    });
    expect(transport.unexpected).toEqual([]);
  } finally {
    await test.close();
  }
}

it.each(DECISIONS.filter((decision) => decision.name !== "Withdrawal"))("$name: an unmount during the flush of the "
  + "editor sends the command, whose answer settles the record, and the next load shows no retry", async (decision) => {
  await withDisplay(decision, [decision.settled], {}, async ({ transport, workspace, proposal, click, hold, unmount,
    reload }) => {
    const flush = hold();
    await click(decision.control);
    await expect.poll(flush.flushes).toBe(1);
    await unmount();
    const during = transport.commands.length;
    flush.release();
    await expect.poll(() => transport.commands.length).toBe(1);
    // The flow holds the decision lock until it ends.
    await navigator.locks.request(decisionLockName(workspace, proposal.proposal_id), async () => {});
    expect({ during, commands: transport.commands.length, stored: await stored(workspace), retries: await reload() })
      .toEqual({ during: 0, commands: 1, stored: decision.after.settled, retries: [] });
  });
});

it.each(DECISIONS)("$name: an unmount while the command is open, and a command with no answer, keep the record and "
  + "end the decision", async (decision) => {
  await withDisplay(decision, Array<Answer>(decision.sends).fill("lost"), { holdDecisions: true },
    async ({ transport, workspace, proposal, calls, click, unmount }) => {
      await click(decision.control);
      await expect.poll(transport.held).toBe(1);
      await unmount();
      const during = [...calls];
      transport.release();
      await expect.poll(() => calls).toContain("onDecisionEnd");
      await navigator.locks.request(decisionLockName(workspace, proposal.proposal_id), async () => {});
      expect({ during, calls, commands: transport.commands.length, keys: transport.keys.length,
        stored: await stored(workspace) }).toEqual({ during: [], calls: decision.calls, commands: decision.sends, keys: 1,
        stored: decision.after.noAnswer });
    });
});

// The catch of a retry does not read the value that the command threw: a revoked `Proxy` throws at each read. The catch
// of a Reject retry calls no `onAccepted` (block-proposal-display.tsx, `retryRejection`).
it.each(DECISIONS.filter((decision) => decision.name !== "Withdrawal"))(
  "$name, retry: a command that throws a revoked Proxy gives the page and the calls of a command with no answer",
  async (decision) => {
  const run = async (last: Answer) => {
    let result: unknown;
    // A catch that reads a revoked Proxy throws, and its call ends with a rejection that nothing handles.
    const rejections: string[] = [];
    const onRejection = (event: PromiseRejectionEvent) => { rejections.push(event.type); };
    window.addEventListener("unhandledrejection", onRejection);
    try {
      await withDisplay(decision, ["lost", "lost", "lost", last], {}, async ({ transport, workspace, calls, click, retry,
        host }) => {
        await click(decision.control);
        await expect.poll(() => retry()?.disabled).toBe(false);
        calls.length = 0;
        await click(decision.retry);
        await expect.poll(() => calls).toContain("onDecisionEnd");
        await expect.poll(() => retry()?.disabled).toBe(false);
        // The event of an unhandled rejection comes after the tasks of the call.
        await new Promise((resolve) => { setTimeout(resolve, 0); });
        result = { page: page(host), calls: [...calls], keys: transport.keys.length, commands: transport.commands.length,
          stored: await stored(workspace) };
      });
      return { ...result as { calls: string[]; keys: number; commands: number; stored: string[] }, rejections };
    } finally {
      window.removeEventListener("unhandledrejection", onRejection);
    }
  };
  const revoked = await run("revoked");
  expect(revoked).toEqual(await run("lost"));
  expect({ calls: revoked.calls, keys: revoked.keys, commands: revoked.commands, stored: revoked.stored,
    rejections: revoked.rejections }).toEqual({
    calls: decision.name === "Acceptance" ? ["onAccepted false", "onDecisionEnd"] : ["onDecisionEnd"], keys: 1,
    commands: 4, stored: decision.after.noAnswer, rejections: [] });
});
