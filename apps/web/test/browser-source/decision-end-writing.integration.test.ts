import { expect, it } from "vitest";

import { parsePreAdmissionAcceptanceProblem, readFlight, writeFlight } from "../../src/acceptance-journal.ts";
import { pageWriting } from "./page-writing.ts";
import { decide, historyId } from "./journal-decision-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";

// Issue 2562: the writing controller gets the end of a decision. `decision-orders` has the orders of the page.

/** A controller whose Editor Session has a stored 拒绝 with no known result, and the settlement of that 拒绝. */
async function openDecision() {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  await decide(workspace, 1, historyId(0, 1), "unsettled", true);
  const flight = (await readFlight(workspace.database, `rejection:${workspace.partition.journal_partition_id}:${
    historyId(0, 1)}:${historyId(1, 1)}:${historyId(2, 1)}`))!;
  const failures: unknown[] = [];
  const writing = pageWriting({ workspace: { ...workspace, openDecision: true },
    baseUrl: location.origin, fetchImpl: () => Promise.reject(new Error("No request")),
    onFailure: (error) => { failures.push(error); } });
  const problem = parsePreAdmissionAcceptanceProblem(422, JSON.stringify({ schema_id: "storyos.problem.v1",
    code: "challenge_invalid", message: "The Rejection challenge is invalid." }))!;
  return { writing, failures, state: () => writing.snapshot().projection.save_state,
    settle: () => writeFlight(workspace.database, flight, { kind: "pre_admission_problem", problem }),
    close: async () => { writing.close(); await test.close(); } };
}

it("shows the saved state after the end of a decision", async () => {
  const test = await openDecision();
  try {
    expect(test.state()).toBe("needs_attention");
    await test.settle();
    test.writing.decisionEnded();
    await expect.poll(test.state).toBe("saved");
  } finally {
    await test.close();
  }
});

it("keeps the state while the decision has no known result", async () => {
  const test = await openDecision();
  try {
    test.writing.decisionEnded();
    await test.writing.whenIdle();
    expect([test.state(), test.failures]).toEqual(["needs_attention", []]);
  } finally {
    await test.close();
  }
});

it("keeps 需要处理 of a failed editor at the end of a decision", async () => {
  const test = await openDecision();
  try {
    test.writing.fail(new Error("The editor failed"));
    await test.settle();
    test.writing.decisionEnded();
    await test.writing.whenIdle();
    expect([test.state(), test.failures.length]).toEqual(["needs_attention", 1]);
  } finally {
    await test.close();
  }
});
