import { expect, it } from "vitest";

import {
  acceptanceJournalProposals, acceptanceSessionBlocked, knownProblemDisplayedAcceptance, readAcceptanceJournal,
  rejectionJournalState, settledDisplayedAcceptance,
} from "../../src/acceptance-journal.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { decide, historyId } from "./journal-decision-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { requestResult } from "./scenario.ts";

it("reads the same decisions and recovery lists from a large retained history", async () => {
  const test = await openJournalAppendTestWorkspace();
  try {
    const { workspace } = test;
    const proposalIds = new Set<string>();
    const unresolvedIds = new Set<string>();
    const outcomes = ["settled", "refused", "problem", "unsettled"] as const;
    for (let index = 0; index < 240; index++) {
      const proposalId = historyId(0, index - (index % 6 === 5 ? 5 : 0));
      if (index % 6 === 4) {
        await decide(workspace, index, proposalId, "problem", true);
        continue;
      }
      const outcome = index % 6 === 5 ? (index % 12 === 5 ? "unsettled" : "refused")
        : outcomes[index % 6]!;
      await decide(workspace, index, proposalId, outcome);
      proposalIds.add(proposalId);
      if (outcome === "unsettled") unresolvedIds.add(proposalId);
    }
    const expected = { proposalIds: [...proposalIds].sort(), unresolvedIds: [...unresolvedIds].sort() };
    const partitionId = workspace.partition.journal_partition_id;
    const stored = async () => {
      const transaction = workspace.database.transaction(["intents", "submission_groups"]);
      return { records: await requestResult(transaction.objectStore("intents").index("partition")
        .getAll(partitionId)), groups: await requestResult(transaction
        .objectStore("submission_groups").index("partition").getAll(partitionId)) };
    };
    const history = await stored();
    expect(history.records.map((record) => record.explicit_command_record_id))
      .toEqual(Array.from({ length: 240 }, (_, index) => historyId(4, index)));
    expect(history.groups.map((group) => group.ordered_coverage[0].intent_record_ref))
      .toEqual(Array.from({ length: 240 }, (_, index) => historyId(4, 239 - index)));
    expect(await readAcceptanceJournal(workspace)).toEqual(history);
    expect(await acceptanceJournalProposals(workspace)).toEqual(expected);

    const group = history.groups[17] as Record<string, unknown>;
    const corrupt = workspace.database.transaction("submission_groups", "readwrite");
    await requestResult(corrupt.objectStore("submission_groups").put({ ...group,
      ordered_coverage: [{ ...(group.ordered_coverage as object[])[0],
        intent_record_ref: historyId(4, 240) }] }));
    await expect(readAcceptanceJournal(workspace)).rejects.toThrow(/Acceptance Journal is corrupt/);
    await expect(acceptanceJournalProposals(workspace))
      .rejects.toThrow(/Acceptance Journal is corrupt/);
    const restore = workspace.database.transaction("submission_groups", "readwrite");
    await requestResult(restore.objectStore("submission_groups").put(group));
    expect(await acceptanceJournalProposals(workspace)).toEqual(expected);
  } finally {
    await test.close();
  }
}, 120000);

// #2183 rule 5: with two records of one decision, the record with the highest sequence decides what each reader of the
// page gives. An earlier record changes the result only when its group is `unsettled`, and an `unsettled` group is
// never the earlier record: its flight stops a new flight (acceptance-journal.ts:607-610).
type Outcome = Parameters<typeof decide>[3];
const DECIDED = historyId(0, 1);
const READERS: [string, boolean, (workspace: EditorReadyState) => Promise<unknown>, [Outcome, Outcome, unknown][]][] = [
  ["settledDisplayedAcceptance", false,
    async (workspace) => (await settledDisplayedAcceptance(workspace, DECIDED))?.kind ?? "none", [
      ["settled", "problem", "none"], ["problem", "settled", "settled"],
      ["refused", "problem", "none"], ["problem", "refused", "refused"]]],
  ["knownProblemDisplayedAcceptance", false, async (workspace) => {
    const problem = await knownProblemDisplayedAcceptance(workspace, DECIDED);
    return problem?.code ?? "none";
    // #2186: the stored form `known_problem` of b277a50e is not a problem, and the page shows the retry for it.
  }, [["settled", "problem", "command_not_applied"], ["problem", "settled", "none"],
    ["problem", "known problem", "none"], ["settled", "problem of an earlier release", "challenge_invalid"]]],
  ["acceptanceSessionBlocked", false, (workspace) => acceptanceSessionBlocked(workspace, DECIDED), [
    ["session problem", "settled", false], ["settled", "session problem", true],
    ["session problem", "problem", false], ["problem", "session problem", true]]],
  ["acceptanceJournalProposals", false,
    async (workspace) => (await acceptanceJournalProposals(workspace)).unresolvedIds.includes(DECIDED), [
      ["settled", "problem", false], ["problem", "settled", false], ["problem", "unsettled", true]]],
  ["rejectionJournalState", true, async (workspace) => {
    const state = await rejectionJournalState(workspace);
    return { pending: state.pendingIds.includes(DECIDED), result: state.settledResults[DECIDED] ?? "none" };
  }, [["settled", "problem", { pending: false, result: "pre_admission_problem" }],
    ["problem", "settled", { pending: false, result: "resolved" }],
    ["refused", "problem", { pending: false, result: "pre_admission_problem" }],
    ["problem", "refused", { pending: false, result: "refused" }],
    ["conflicted", "problem", { pending: false, result: "pre_admission_problem" }],
    ["problem", "conflicted", { pending: false, result: "conflicted" }],
    ["settled", "unsettled", { pending: true, result: "none" }]]],
];

it.each(READERS)("gives the result of the latest of two records of one decision in %s", async (_, rejection, read,
  pairs) => {
  const results: unknown[] = [];
  for (const [earlier, later] of pairs) {
    const test = await openJournalAppendTestWorkspace();
    try {
      await decide(test.workspace, 0, DECIDED, earlier, rejection, 0);
      await decide(test.workspace, 1, DECIDED, later, rejection, 0);
      results.push(await read(test.workspace));
    } finally {
      await test.close();
    }
  }
  expect(results).toEqual(pairs.map(([, , expected]) => expected));
});

it("hides the problem of one kind of decision after a later record of the other kind on the Proposal (#2183)",
  async () => {
    // Each pair: the earlier record, the later record, and what the two readers give.
    type Decision = "Acceptance" | "Rejection";
    const pairs: [Outcome, Decision, Outcome, Decision, { acceptance: string; rejection: string }][] = [
      ["problem", "Acceptance", "problem", "Rejection", { acceptance: "none", rejection: "pre_admission_problem" }],
      ["problem", "Rejection", "problem", "Acceptance", { acceptance: "command_not_applied", rejection: "none" }],
      ["problem", "Acceptance", "settled", "Rejection", { acceptance: "none", rejection: "resolved" }],
      ["problem", "Rejection", "applied", "Acceptance", { acceptance: "none", rejection: "none" }],
    ];
    const results: unknown[] = [];
    for (const [earlier, earlierKind, later, laterKind] of pairs) {
      const test = await openJournalAppendTestWorkspace();
      try {
        await decide(test.workspace, 0, DECIDED, earlier, earlierKind === "Rejection", 0);
        await decide(test.workspace, 1, DECIDED, later, laterKind === "Rejection", 0);
        const problem = await knownProblemDisplayedAcceptance(test.workspace, DECIDED);
        results.push({ acceptance: problem?.code ?? "none",
          rejection: (await rejectionJournalState(test.workspace)).settledResults[DECIDED] ?? "none" });
      } finally {
        await test.close();
      }
    }
    expect(results).toEqual(pairs.map(([, , , , expected]) => expected));
  });
