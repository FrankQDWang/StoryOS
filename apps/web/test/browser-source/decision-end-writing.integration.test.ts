import { expect, it } from "vitest";

import { parsePreAdmissionAcceptanceProblem, readFlight, writeFlight } from "../../src/acceptance-journal.ts";
import { rebuildPendingProjection } from "../../src/editor-session.ts";
import { createEditorSessionWritingController } from "../../src/editor-session-writing.ts";
import { decide, historyId } from "./journal-decision-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";

// Issue 2562: the writing controller gets the end of a decision. `decision-orders` has the orders of the page.

/** A controller whose Editor Session has a stored 拒绝 with no known result, and the settlement of that 拒绝. */
async function openDecision(shown: "shown" | "not shown") {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  await decide(workspace, 1, historyId(0, 1), "unsettled", true);
  const flight = (await readFlight(workspace.database, `rejection:${workspace.partition.journal_partition_id}:${
    historyId(0, 1)}:${historyId(1, 1)}:${historyId(2, 1)}`))!;
  const openedProjection = shown === "shown" ? await rebuildPendingProjection(workspace) : workspace.openedProjection;
  const failures: unknown[] = [];
  const writing = createEditorSessionWritingController({ workspace: { ...workspace, openedProjection },
    baseUrl: location.origin, fetchImpl: () => Promise.reject(new Error("No request")),
    onFailure: (error) => { failures.push(error); } });
  const problem = parsePreAdmissionAcceptanceProblem(422, JSON.stringify({ schema_id: "storyos.problem.v1",
    code: "challenge_invalid", message: "The Rejection challenge is invalid." }))!;
  return { writing, failures, state: () => writing.snapshot().projection.save_state,
    settle: () => writeFlight(workspace.database, flight, { kind: "pre_admission_problem", problem }),
    close: async () => { writing.close(); await test.close(); } };
}

it("shows the saved state after the end of a decision", async () => {
  const test = await openDecision("shown");
  try {
    expect(test.state()).toBe("needs_attention");
    await test.settle();
    test.writing.decisionEnded();
    // A save, a decision, or a command after the end comes after the read.
    await test.writing.whenIdle();
    expect(test.state()).toBe("saved");
  } finally {
    await test.close();
  }
});

it("keeps the state while the decision has no known result", async () => {
  const test = await openDecision("shown");
  try {
    test.writing.decisionEnded();
    await test.writing.whenIdle();
    expect([test.state(), test.failures]).toEqual(["needs_attention", []]);
  } finally {
    await test.close();
  }
});

it("reads the Journal again when a decision ends during the read", async () => {
  const test = await openDecision("not shown");
  try {
    const read = test.writing.refresh();
    const settled = test.settle();
    test.writing.decisionEnded();
    expect((await read).save_state).toBe("saved");
    await settled;
  } finally {
    await test.close();
  }
});

it("keeps 需要处理 of a failed editor at the end of a decision", async () => {
  const test = await openDecision("shown");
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
