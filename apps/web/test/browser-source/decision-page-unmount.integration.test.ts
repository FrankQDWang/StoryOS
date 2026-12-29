import { act } from "react";
import { expect, it } from "vitest";

import type { EditorReadyState } from "../../src/editor-types.ts";
import { accepted, rejected, server, withdrawn, type Answer, type FakeOptions, type Planned }
  from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";

// The end of the display during a decision (#2188). The command of the decision goes also after it.

const CONDITION = "018f0000-0000-7001-8000-000000218801";
const REF: string = "proposal_recovery_conflict_ref";
/** A Proposal with the condition `proposal_recovery_conflict`: its card has the Withdrawal control. */
const recoveryConflict = (workspace: EditorReadyState) => ({ ...candidateFor(workspace), validation: "conflicted",
  condition_refs: [CONDITION], source_condition: { kind: "proposal_recovery_conflict", [REF]: CONDITION } }) as Proposal;

type Decision = { control: string; plan: (answer: Answer) => Planned; settled: Answer;
  proposal: (workspace: EditorReadyState) => Proposal };
const DECISIONS: Decision[] = [
  { control: "接受", plan: accepted, settled: { kind: "applied" }, proposal: candidateFor },
  { control: "拒绝", plan: rejected, settled: { kind: "resolved" }, proposal: candidateFor },
  { control: "撤回", plan: withdrawn, settled: { kind: "resolved" }, proposal: recoveryConflict },
];

/** The mounted display of the Proposal of `decision`. `calls` gets each call of `onAccepted` and of `onDecisionEnd`. */
async function withDisplay(decision: Decision, answers: Answer[], options: FakeOptions, check: (view: {
  transport: ReturnType<typeof server>; calls: string[]; click: () => Promise<void>;
  /** From now, the flush of the editor waits until `release`. */
  hold: () => { flushes: () => number; release: () => void }; unmount: () => Promise<void> }) => Promise<void>) {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const proposal = decision.proposal(workspace);
  const transport = server(workspace, proposal, answers.map(decision.plan), [], options);
  const calls: string[] = [];
  const flush = { count: 0, held: undefined as Promise<void> | undefined };
  try {
    await withActEnvironment(async () => {
      const tab = await renderTab(workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
        decisionId: proposal.source.decision_id }], transport.fetchImpl,
      async (settled) => { calls.push(`onAccepted ${settled}`); }, (writing) => ({
        onDecisionEnd: () => { calls.push("onDecisionEnd"); },
        writing: { ...writing, flush: async () => {
          flush.count += 1;
          const flushed = writing.flush();
          await flush.held;
          return flushed;
        } } }));
      let mounted = true;
      const unmount = async () => { mounted = false; await tab.unmount(); };
      try {
        await expect.poll(() => page(tab.host).controls.map(([, label]) => label)).toContain(decision.control);
        await check({ transport, calls, unmount,
          click: async () => {
            const control = [...tab.host.querySelectorAll("button")].find((button) => button.textContent === decision.control)!;
            await act(async () => { control.click(); });
          },
          hold: () => {
            let release!: () => void;
            flush.held = new Promise<void>((resolve) => { release = resolve; });
            return { flushes: () => flush.count, release };
          } });
      } finally {
        if (mounted) await unmount();
      }
    });
    expect(transport.unexpected).toEqual([]);
  } finally {
    await test.close();
  }
}

it.each(DECISIONS)("sends $control after an unmount during the save before it", async (decision) => {
  await withDisplay(decision, [decision.settled], {}, async ({ transport, calls, click, hold, unmount }) => {
    const flush = hold();
    await click();
    await expect.poll(flush.flushes).toBe(1);
    await unmount();
    const during = transport.commands.length;
    flush.release();
    await expect.poll(() => calls).toContain("onDecisionEnd");
    expect([during, transport.commands.length]).toEqual([0, 1]);
  });
});

it.each(DECISIONS)("ends $control with no answer after an unmount while its command is open", async (decision) => {
  await withDisplay(decision, ["lost", "lost", "lost"], { holdDecisions: true },
    async ({ transport, calls, click, unmount }) => {
      await click();
      await expect.poll(transport.held).toBe(1);
      await unmount();
      const during = [...calls];
      transport.release();
      await expect.poll(() => calls).toContain("onDecisionEnd");
      expect({ during, calls, commands: transport.commands.length, keys: transport.keys.length })
        .toEqual({ during: [], calls: ["onAccepted false", "onDecisionEnd"], commands: 3, keys: 1 });
    });
});
