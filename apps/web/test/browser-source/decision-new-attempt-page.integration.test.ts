import { act } from "react";
import { expect, it } from "vitest";

import acceptanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/accept-proposal.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { acceptDisplayedBlockProposal, rejectDisplayedBlockProposal, retryPendingDisplayedAcceptance }
  from "../../src/proposal-decision-flow.ts";
import { acceptanceAnswer, rejectionAnswer } from "./decision-answer-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";
import { jsonResponse, withOpenProposalList } from "./scenario.ts";

// #2183: after an Acceptance or a Rejection that settled with no effect, the next click is a new attempt.
const PROBLEMS = { "422": [422, "challenge_invalid"], "401": [401, "authentication_required"],
  "403 site": [403, "request_site_refused"] } as const;
const problem = (answer: keyof typeof PROBLEMS) => new Response(JSON.stringify({ schema_id: "storyos.problem.v1",
  code: PROBLEMS[answer][1], message: `The ${PROBLEMS[answer][1]} problem.` }), { status: PROBLEMS[answer][0] });

/**
 * One answer of the Server to a decision command: `lost` is a fetch that rejects with a `TypeError`, a key of
 * `PROBLEMS` is that typed problem, and an effect is a settled answer with that effect. `applies` marks a refusal of a
 * command whose decision an earlier attempt applied in fact: the Server state has the Operation as applied.
 */
type Answer = "lost" | keyof typeof PROBLEMS | { kind: string; reason?: string; applies?: true };
type Route = "acceptances" | "rejections";
/** One planned command: the route that it must have, and the answer of the Server. */
type Planned = [Route, Answer];
const accepted = (answer: Answer): Planned => ["acceptances", answer];
const rejected = (answer: Answer): Planned => ["rejections", answer];

/**
 * The applied effect of the Server for the selected Operation: the candidate text replaces the text of its Block
 * (crates/storyos-adapter-postgres/src/accept_proposal_facts.rs:90-110, split_accepted_candidate in
 * crates/storyos-core/src/accept_proposal.rs:285-305), and the body of one paragraph Block is its text
 * (crates/storyos-adapter-postgres/src/manuscript_block.rs:9-18).
 */
function appliedEffect(workspace: EditorReadyState, proposal: Proposal) {
  const operation = proposal.operations[0]!;
  const blocks = workspace.openedProjection.blocks;
  if (blocks.length !== 1 || blocks[0]!.block_kind !== "paragraph" || operation.candidate_text.includes("\n")
    || blocks[0]!.manuscript_block_id !== operation.manuscript_block_id) {
    throw new Error("The fake applies one candidate line to one paragraph Block only");
  }
  return { ...acceptanceFixture.effect, authoritative_revision: {
    revision_id: acceptanceFixture.effect.authoritative_revision.revision_id, body: operation.candidate_text,
    blocks: [{ ...blocks[0]!, text: operation.candidate_text }] } };
}

/**
 * As the Server: the open Proposal list of the Chapter, the read of the Proposal, and the Challenge and the decision
 * commands of the Proposal. Each other method or path goes to `unexpected`, and the fetch refuses a call with a `this`,
 * as a native `fetch` does. Each Challenge request gets a nonce of its own key. The commands take the answers of
 * `answers` in turn, each only on its route; a command on another route, or with no planned answer, goes to
 * `unexpected`. After an applied or resolved decision, the read gives the Operation as applied or rejected with
 * its reservation resolved and the Proposal closure unchanged
 * (crates/storyos-adapter-postgres/src/accept_proposal.rs:289-291, reject_proposal_operations.rs:238-240; the Proposal
 * fields come from its first Operation, get_proposal.rs:23-26), and the list no longer has the Proposal. `events` has
 * each command answer and each read in order.
 */
function server(workspace: EditorReadyState, proposal: Proposal, answers: Planned[]) {
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const listPath = `${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
  const proposalPath = `${project}/proposals/${proposal.proposal_id}`;
  const list = { proposals: [proposal], completeness: "complete" as const };
  const nonces = new Map<string, string>();
  const unexpected: string[] = [];
  const events: string[] = [];
  const revisions: { blocks: { manuscript_block_id: string; text: string }[] }[] = [];
  const commands: { route: string; key: string; nonce: string; correlation: string }[] = [];
  const state: { resolution?: "applied" | "rejected"; challenges: number } = { challenges: 0 };
  const resolve = (resolution: "applied" | "rejected") => { state.resolution = resolution; list.proposals = []; };
  const read = () => state.resolution === undefined ? proposal : { ...proposal,
    operation_resolution: state.resolution, reservation_state: "resolved",
    operations: proposal.operations.map((operation) => ({ ...operation, resolution: state.resolution!,
      reservation_state: "resolved" })) };
  const served = withOpenProposalList(async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = effectiveMethod(input, init);
    if (method === "GET" && path === proposalPath) {
      events.push(`read ${state.resolution ?? "pending"}`);
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: read() });
    }
    if (method === "POST" && path === `${project}/anti-forgery-challenges`) {
      const { idempotency_key: key } = JSON.parse(String(init?.body)) as { idempotency_key: string };
      state.challenges += 1;
      const nonce = nonces.get(key) ?? String.fromCharCode(96 + nonces.size + 1).repeat(64);
      nonces.set(key, nonce);
      return jsonResponse({ nonce, expires_at: "2026-12-09T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    const route = method === "POST" && path === `${proposalPath}/acceptances` ? "acceptances"
      : method === "POST" && path === `${proposalPath}/rejections` ? "rejections" : undefined;
    if (route !== undefined) {
      const headers = new Headers(init?.headers);
      const key = headers.get("idempotency-key") ?? "";
      const body = String(init?.body);
      const input = Object.values(JSON.parse(body) as Record<string, { correlation_id?: string }>)
        .find((value) => typeof value === "object");
      commands.push({ route, key, nonce: headers.get("x-storyos-anti-forgery") ?? "",
        correlation: input?.correlation_id ?? "" });
      const planned = answers[0];
      if (planned?.[0] !== route) {
        unexpected.push(`${method} ${path}`);
        throw new Error(`Unexpected command: ${method} ${path}`);
      }
      if (nonces.get(key) !== headers.get("x-storyos-anti-forgery")) {
        events.push("command 422 wrong nonce");
        return problem("422");
      }
      answers.shift();
      const answer = planned[1];
      events.push(`command ${typeof answer === "string" ? answer : answer.kind}`);
      if (answer === "lost") throw new TypeError("Failed to fetch");
      if (typeof answer === "string") return problem(answer);
      if (answer.kind === "applied" || answer.applies === true) resolve("applied");
      if (answer.kind === "resolved") resolve("rejected");
      const effect = { kind: answer.kind, ...answer.reason === undefined ? {} : { reason: answer.reason } };
      if (answer.kind === "applied") revisions.push(appliedEffect(workspace, proposal).authoritative_revision);
      return jsonResponse(route === "acceptances"
        ? await acceptanceAnswer(body, key, workspace, proposal.proposal_id,
          answer.kind === "applied" ? appliedEffect(workspace, proposal) : effect)
        : await rejectionAnswer(body, key, workspace, proposal.proposal_id,
          answer.kind === "resolved" ? undefined : effect));
    }
    unexpected.push(`${method} ${path}`);
    throw new Error(`Unexpected request: ${method} ${path}`);
  }, workspace, list);
  const fetchImpl = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
    if (this !== undefined) throw new TypeError("Illegal invocation");
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = effectiveMethod(input, init);
    if (path.endsWith("/open-proposals") && !(method === "GET" && path === listPath)) {
      unexpected.push(`${method} ${path}`);
      return Promise.reject(new Error(`Unexpected request: ${path}`));
    }
    return served(input, init);
  };
  return { fetchImpl, unexpected, commands, events, state, revisions };
}

/** The method of a request: the method of `init`, then the method of a `Request`, then `GET`, as `fetch` takes it. */
function effectiveMethod(input: RequestInfo | URL, init?: RequestInit): string {
  return (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
}

/** The mounted display of one Proposal, with a click on one of the controls of its card. */
async function mounted(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch,
  check: (tab: Awaited<ReturnType<typeof renderTab>>, click: (label: string) => Promise<void>) => Promise<void>) {
  await withActEnvironment(async () => {
    const tab = await renderTab(workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
      decisionId: proposal.source.decision_id }], fetchImpl);
    const click = async (label: string) => {
      const control = [...tab.host.querySelectorAll<HTMLButtonElement>(".block-proposal button")]
        .find((button) => button.textContent === label);
      if (control === undefined) throw new Error(`No control ${label}: ${JSON.stringify(page(tab.host))}`);
      await act(async () => { control.click(); });
    };
    try { await check(tab, click); } finally { await tab.unmount(); }
  });
}

const acceptCall = (workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) => ({
  baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace, proposalId: proposal.proposal_id,
  operationId: proposal.operations[0]!.operation_id, proposalRevisionId: proposal.revision_id,
  validationReceiptId: proposalFixture.proposal.validation_receipt.validation_receipt_id,
  authoritativeRevisionId: workspace.session.base_snapshot.authoritative_head_revision_id });

const rejectCall = (workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) => ({
  baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace, proposalId: proposal.proposal_id,
  operationId: proposal.operations[0]!.operation_id, proposalRevisionId: proposal.revision_id,
  targetRevisionId: workspace.session.base_snapshot.authoritative_head_revision_id });

const DECISIONS = [
  ["Acceptance", "✓ 接受", "上次接受请求已被拒绝，候选文字仍保留。", { kind: "applied" }, "applied", accepted],
  ["Rejection", "× 拒绝", "此次拒绝未生效，请检查当前候选文字。", { kind: "resolved" }, "rejected", rejected],
] as const;

it.each(DECISIONS)("%s: keeps the decision controls after a first click that gets `422 challenge_invalid`, and sends "
  + "a new attempt at the second click", async (_, label, sentence, effect, resolution, planned) => {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, [planned("422"), planned(effect)]);
  try {
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain(label);
      await click(label);
      await expect.poll(() => page(tab.host)).toEqual({ editable: "true", cards: [proposal.proposal_id],
        controls: [[proposal.proposal_id, "✓ 接受"], [proposal.proposal_id, "× 拒绝"]],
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
        // An applied Acceptance gives the displayed Block with the candidate text of the selected Operation.
        revisions: transport.revisions.map(({ blocks }) => blocks.map((block) => [block.manuscript_block_id,
          block.text])) }).toEqual({ commands: 2, challenges: 2, key: true, nonce: true, correlation: true,
        unexpected: [], failures: [], revisions: resolution === "applied" ? [[[proposal.manuscript_block_id,
          proposal.operations[0]!.candidate_text]]] : [] });
    });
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
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      // The first send was admitted in fact: the new command has no second effect, and the Server state has the
      // Operation as applied.
      await click("✓ 接受");
      await expect.poll(() => page(tab.host).cards).toEqual([]);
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
      accepted({ kind: "conflicted", reason: "changed_head" })]);
  try {
    await acceptDisplayedBlockProposal(acceptCall(test.workspace, proposal, transport.fetchImpl));
    await mounted(test.workspace, proposal, transport.fetchImpl, async (tab, click) => {
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      await click("✓ 接受");
      await expect.poll(() => transport.commands.length).toBe(2);
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toEqual(["✓ 接受", "× 拒绝"]);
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
      await expect.poll(() => page(tab.host).controls.map(([, text]) => text)).toContain("✓ 接受");
      await click("✓ 接受");
      await expect.poll(() => page(tab.host)).toEqual({ editable: "true", cards: [proposal.proposal_id],
        controls: [[proposal.proposal_id, "✓ 接受"], [proposal.proposal_id, "× 拒绝"]],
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
