import { expect, it } from "vitest";

import {
  acceptanceJournalProposals, readAcceptanceJournal,
} from "../../src/acceptance-journal.ts";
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
