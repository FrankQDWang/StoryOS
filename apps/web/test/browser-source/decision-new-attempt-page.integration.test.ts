import { expect, it } from "vitest";

import type { EditorReadyState } from "../../src/editor-types.ts";
import { acceptDisplayedBlockProposal, rejectDisplayedBlockProposal, retryPendingDisplayedAcceptance }
  from "../../src/proposal-decision-flow.ts";
import { acceptCall, accepted, mounted, rejectCall, rejected, REFUSED, refusedByTheFake, server, type Answer }
  from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, type Proposal } from "./proposal-display-harness.ts";

// #2183: after an Acceptance or a Rejection that settled with no effect, the next click is a new attempt.
const DECISIONS = [
  ["Acceptance", "接受", "上次接受请求已被拒绝，候选文字仍保留。", { kind: "applied" }, "applied", accepted],
  ["Rejection", "拒绝", "此次拒绝未生效，请检查当前候选文字。", { kind: "resolved" }, "rejected", rejected],
] as const;

it.each(DECISIONS)("%s: keeps the decision controls after a first click that gets `422 challenge_invalid`, and sends "
  + "a new attempt at the second click", async (_, label, sentence, effect, resolution, planned) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [planned("422"), planned(effect)]);
  const shown: [string, string][][] = [];
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain(label);
      await click(label);
      await expect.poll(() => page(tab.host)).toEqual({ editable: "true", cards: [proposal.proposal_id],
        controls: [[proposal.proposal_id, "接受"], [proposal.proposal_id, "拒绝"]],
        statuses: [[proposal.proposal_id, sentence, []]] });
      await click(label);
      // The answer resolves the Operation on the Server, and the sentence of rule 4 goes.
      await expect.poll(() => transport.state.resolution).toBe(resolution);
      await expect.poll(() => page(tab.host).statuses).toEqual([]);
      const [first, second] = transport.commands;
      expect({ commands: transport.commands.length, challenges: transport.state.challenges,
        key: second?.key !== first?.key, nonce: second?.nonce !== first?.nonce,
        correlation: second?.correlation !== first?.correlation, unexpected: transport.unexpected,
        failures: tab.failures,
        // The editor gets the displayed Block with the candidate text of the selected Operation.
        shown }).toEqual({ commands: 2, challenges: 2, key: true, nonce: true, correlation: true,
        unexpected: [], failures: [], shown: resolution === "applied" ? [[[proposal.manuscript_block_id,
          proposal.operations[0]!.candidate_text]]] : [] });
    }, shown);
  } finally {
    await test.close();
  }
});

it("shows the Server state after a new attempt of an Acceptance that the Server admitted in fact: two sends with no "
  + "answer, a retry with `422 challenge_invalid`, then a click refused with `operation_not_pending`", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal,
    [accepted("lost"), accepted("lost"), accepted("422"),
      accepted({ kind: "refused", reason: "operation_not_pending", applies: true })]);
  try {
    const call = acceptCall(test.workspace, proposal, transport.fetchImpl);
    await expect(acceptDisplayedBlockProposal(call)).rejects.toThrow();
    await expect(retryPendingDisplayedAcceptance(call)).rejects.toMatchObject({ status: 422 });
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("接受");
      // The first send was admitted in fact: the new command has no second effect, and the Server state has the
      // Operation as applied.
      await click("接受");
      // The candidate goes at the click (ADR 0123), so the test waits for the read after the refusal, and for the
      // editor that accepts input after the page handled the answer of that read (issue 2313).
      await expect.poll(() => ({ cards: page(tab.host).cards, editable: page(tab.host).editable,
        read: transport.events.includes("command refused")
          && transport.events.slice(transport.events.indexOf("command refused") + 1).includes("read applied") }))
        .toEqual({ cards: [], editable: "true", read: true });
      const refused = transport.events.indexOf("command refused");
      expect({ editable: page(tab.host).editable,
        commands: transport.events.filter((event) => event.startsWith("command")),
        readAfterRefusal: transport.events.slice(refused + 1).includes("read applied"),
        unexpected: transport.unexpected, failures: tab.failures })
        .toEqual({ editable: "true", commands: ["command lost", "command lost", "command 422", "command refused"],
          readAfterRefusal: true, unexpected: [], failures: [] });
    });
  } finally {
    await test.close();
  }
});

it("sends one new command at a click on an Acceptance that settled with the effect `refused`", async () => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal,
    [accepted({ kind: "refused", reason: "stale_proposal_revision" }),
      accepted({ kind: "refused", reason: "stale_proposal_revision" })]);
  try {
    await acceptDisplayedBlockProposal(acceptCall(test.workspace, proposal, transport.fetchImpl));
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("接受");
      await click("接受");
      await expect.poll(() => transport.commands.length).toBe(2);
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toEqual(["接受", "拒绝"]);
      expect({ commands: transport.commands.length, challenges: transport.state.challenges,
        key: transport.commands[1]?.key !== transport.commands[0]?.key, unexpected: transport.unexpected,
        failures: tab.failures }).toEqual({ commands: 2, challenges: 2, key: true, unexpected: [], failures: [] });
    });
  } finally {
    await test.close();
  }
});

it.each(["401", "403 site"] as const)("keeps the decision controls of an Acceptance whose first click gets the typed "
  + "problem %s, and shows the Chinese sentence (rule 3)", async (answer) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [accepted(answer)]);
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("接受");
      await click("接受");
      await expect.poll(() => page(tab.host)).toEqual({ editable: "true", cards: [proposal.proposal_id],
        controls: [[proposal.proposal_id, "接受"], [proposal.proposal_id, "拒绝"]],
        statuses: [[proposal.proposal_id, "上次接受请求已被拒绝，候选文字仍保留。", []]] });
      expect({ commands: transport.commands.length, unexpected: transport.unexpected, failures: tab.failures })
        .toEqual({ commands: 1, unexpected: [], failures: [] });
    });
  } finally {
    await test.close();
  }
});

// Rule 4 for the two kinds on one Proposal: each sentence of rule 4 shows only while its record is the latest decision
// record of the Proposal. The pairs whose later decision resolves the Operation are reader tests in
// acceptance-journal.integration.test.ts: after it, the complete list no longer has the Proposal, and the page shows no
// status for it, with or without this rule.
const ACCEPT = { kind: "Acceptance" } as const;
const REJECT = { kind: "Rejection" } as const;
type Decision = (typeof ACCEPT | typeof REJECT) & { answer: Answer };
const TWO_KINDS: [string, Decision, Decision, string[]][] = [
  ["a Rejection with 422, then an Acceptance with 422", { ...REJECT, answer: "422" }, { ...ACCEPT, answer: "422" },
    ["上次接受请求已被拒绝，候选文字仍保留。"]],
  ["an Acceptance with 422, then a Rejection with 422", { ...ACCEPT, answer: "422" }, { ...REJECT, answer: "422" },
    ["此次拒绝未生效，请检查当前候选文字。"]],
  // The sentence of rule 4 for the latest record goes before the result of an earlier settled answer of the other kind.
  ["a conflicted Rejection, then an Acceptance with 422",
    { ...REJECT, answer: { kind: "conflicted", reason: "changed_head" } }, { ...ACCEPT, answer: "422" },
    ["上次接受请求已被拒绝，候选文字仍保留。"]],
  ["a refused Rejection, then an Acceptance with 422",
    { ...REJECT, answer: { kind: "refused", reason: "operation_not_pending" } }, { ...ACCEPT, answer: "422" },
    ["上次接受请求已被拒绝，候选文字仍保留。"]],
  ["a refused Acceptance, then a Rejection with 422",
    { ...ACCEPT, answer: { kind: "refused", reason: "stale_proposal_revision" } }, { ...REJECT, answer: "422" },
    ["此次拒绝未生效，请检查当前候选文字。"]],
];

it.each(TWO_KINDS)("shows the status of the latest decision for %s", async (_, earlier, later, statuses) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [earlier, later].map((decision) =>
    (decision.kind === "Acceptance" ? accepted : rejected)(decision.answer)));
  try {
    for (const decision of [earlier, later]) {
      const sent = decision.kind === "Acceptance"
        ? acceptDisplayedBlockProposal(acceptCall(test.workspace, proposal, transport.fetchImpl))
        : rejectDisplayedBlockProposal(rejectCall(test.workspace, proposal, transport.fetchImpl));
      await sent.catch(() => undefined);
    }
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab) => {
      // The editor takes input after the Journal check, which also gives the decision results.
      await expect.poll(() => page(tab.host).editable).toBe("true");
      await expect.poll(() => page(tab.host).statuses.map(([, text]) => text)).toEqual(statuses);
      expect({ commands: transport.commands.length, unexpected: transport.unexpected, failures: tab.failures })
        .toEqual({ commands: 2, unexpected: [], failures: [] });
    });
  } finally {
    await test.close();
  }
});

it.each(REFUSED)("the fake refuses each request that the Server or a native `fetch` refuses: %s",
  (name, native, call) => refusedByTheFake(name, native, call));
