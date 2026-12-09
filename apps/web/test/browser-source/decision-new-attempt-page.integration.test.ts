import { act } from "react";
import { expect, it } from "vitest";

import acceptanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/accept-proposal.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { digestAcceptProposal, digestRejectProposalOperations }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, RejectProposalOperationsRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { acceptDisplayedBlockProposal, rejectDisplayedBlockProposal, retryPendingDisplayedAcceptance }
  from "../../src/proposal-decision-flow.ts";
import { acceptanceAnswer, nativeFetch, rejectionAnswer, sendsJson } from "./decision-answer-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";
import { jsonResponse, withOpenProposalList } from "./scenario.ts";

// #2183: after an Acceptance or a Rejection that settled with no effect, the next click is a new attempt.
const PROBLEMS = { "422": [422, "challenge_invalid"], "401": [401, "authentication_required"],
  "403 site": [403, "request_site_refused"] } as const;
/** The words of each decision in the problems of the Server (crates/storyos-server/src/command_admission.rs:511-515). */
const WORDS = { acceptances: "Acceptance", rejections: "Rejection" } as const;
/**
 * The problem body of the Server for `answer` on `route` (crates/storyos-server/src/lib.rs:854-867 and :961-971,
 * crates/storyos-server/src/accept_proposal.rs:173-179, command_admission.rs:511-515).
 */
const problem = (route: "acceptances" | "rejections", answer: keyof typeof PROBLEMS) => new Response(JSON.stringify({
  schema_id: "storyos.problem.v1", code: PROBLEMS[answer][1], message: {
    challenge_invalid: `The ${WORDS[route]} challenge is invalid.`,
    authentication_required: "Authentication is required.",
    request_site_refused: "The request site is not allowed.",
  }[PROBLEMS[answer][1]] }), { status: PROBLEMS[answer][0], headers: { "content-type": "application/json" } });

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
 * The applied effect of the Server for the selected Operation
 * (crates/storyos-adapter-postgres/src/accept_proposal.rs:185): the candidate text replaces the text of its Block
 * (crates/storyos-adapter-postgres/src/accept_proposal_facts.rs:90-110, split_accepted_candidate in
 * crates/storyos-core/src/accept_proposal.rs:285-305), and the body of one paragraph Block is its text
 * (crates/storyos-adapter-postgres/src/manuscript_block.rs:9-18).
 */
function appliedEffect(workspace: EditorReadyState, proposal: Proposal, selected: string[]) {
  const operation = proposal.operations.find((item) => item.operation_id === selected[0]);
  const blocks = workspace.openedProjection.blocks;
  if (operation === undefined || selected.length !== 1
    || blocks.length !== 1 || blocks[0]!.block_kind !== "paragraph" || operation.candidate_text.includes("\n")
    || blocks[0]!.manuscript_block_id !== operation.manuscript_block_id) {
    throw new Error("The fake applies one candidate line to one paragraph Block only");
  }
  return { ...acceptanceFixture.effect, authoritative_revision: {
    revision_id: acceptanceFixture.effect.authoritative_revision.revision_id, body: operation.candidate_text,
    blocks: [{ ...blocks[0]!, text: operation.candidate_text }] } };
}

/** The route and the command schema of each decision (crates/storyos-contracts/src/release1_accept_proposal.rs:9-16,
 * release1_reject_proposal_operations.rs:7-17). */
const COMMANDS = {
  acceptances: { template: "/api/v1/projects/{project_id}/proposals/{proposal_id}/acceptances",
    schema: "storyos.command.accept-proposal.request.v1",
    digest: (body: string) => digestAcceptProposal(JSON.parse(body) as AcceptProposalRequest, crypto) },
  rejections: { template: "/api/v1/projects/{project_id}/proposals/{proposal_id}/rejections",
    schema: "storyos.command.reject-proposal-operations.request.v1",
    digest: (body: string) => digestRejectProposalOperations(JSON.parse(body) as RejectProposalOperationsRequest,
      crypto) },
} as const;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/** A request that the fake does not serve. */
class UnexpectedRequest extends Error {}
/** The planned `lost` answer: the fetch rejects with a `TypeError`, as with no connection. */
class LostConnection extends TypeError {}

/**
 * As the Server, for the one Proposal of the test. Each request that it does not serve, also one whose body it cannot
 * read, goes to `unexpected`. The planned `lost` rejects with a `TypeError` and no record, as a native `fetch` does
 * when the connection fails after the Server got the command.
 */
function server(workspace: EditorReadyState, proposal: Proposal, answers: Planned[]) {
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const listPath = `${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
  const proposalPath = `${project}/proposals/${proposal.proposal_id}`;
  const list = { proposals: [proposal], completeness: "complete" as const };
  const challenges = new Map<string, { nonce: string; route: Route; digest: string }>();
  const unexpected: string[] = [];
  const events: string[] = [];
  const commands: { route: string; key: string; nonce: string; correlation: string }[] = [];
  const state: { resolution?: "applied" | "rejected"; challenges: number } = { challenges: 0 };
  const resolve = (resolution: "applied" | "rejected") => { state.resolution = resolution; list.proposals = []; };
  const read = () => state.resolution === undefined ? proposal : { ...proposal,
    operation_resolution: state.resolution, reservation_state: "resolved",
    operations: proposal.operations.map((operation) => ({ ...operation, resolution: state.resolution!,
      reservation_state: "resolved" })) };
  const listed = withOpenProposalList(() => Promise.reject(new Error("Not the list")), workspace, list);
  const refuse = (request: Request, reason: string): never => {
    unexpected.push(`${request.method} ${request.url} ${reason}`);
    throw new UnexpectedRequest(`Unexpected request: ${request.method} ${request.url} ${reason}`);
  };
  const serve = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const { method } = request;
    if (url.origin !== location.origin || url.search !== "") return refuse(request, "");
    if (method === "GET" && url.pathname === listPath) return listed(request);
    if (method === "GET" && url.pathname === proposalPath) {
      events.push(`read ${state.resolution ?? "pending"}`);
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: read() });
    }
    if (method === "POST" && url.pathname === `${project}/anti-forgery-challenges`) {
      if (!sendsJson(request)) return refuse(request, "content type");
      const body = await request.json() as { method?: string; route_template?: string; command_schema?: string;
        canonical_command_digest?: { value_hex_lowercase?: string }; idempotency_key?: string };
      const route = (Object.keys(COMMANDS) as Route[]).find((name) => COMMANDS[name].template === body.route_template
        && COMMANDS[name].schema === body.command_schema);
      const key = body.idempotency_key ?? "";
      const digest = body.canonical_command_digest?.value_hex_lowercase ?? "";
      if (route === undefined || body.method !== "POST" || !UUID_V7.test(key) || !/^[0-9a-f]{64}$/.test(digest)) {
        return refuse(request, "challenge");
      }
      state.challenges += 1;
      const nonce = challenges.get(key)?.nonce ?? (challenges.size + 1).toString(16).padStart(64, "0");
      challenges.set(key, { nonce, route, digest });
      return jsonResponse({ nonce, expires_at: "2026-12-09T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    const route = method === "POST" && url.pathname === `${proposalPath}/acceptances` ? "acceptances"
      : method === "POST" && url.pathname === `${proposalPath}/rejections` ? "rejections" : undefined;
    if (route === undefined) return refuse(request, "");
    const key = request.headers.get("idempotency-key") ?? "";
    const nonce = request.headers.get("x-storyos-anti-forgery") ?? "";
    const body = await request.text();
    const input = Object.values(JSON.parse(body) as Record<string, { correlation_id?: string;
      selected_operation_ids?: string[]; selected_pending_operation_ids?: string[] }>)
      .find((value) => typeof value === "object");
    const challenge = challenges.get(key);
    const planned = answers[0];
    if (planned?.[0] !== route) return refuse(request, "not the planned route");
    if (challenge?.route !== route || challenge.nonce !== nonce
      || challenge.digest !== (await COMMANDS[route].digest(body)).value_hex_lowercase || !sendsJson(request)) {
      return refuse(request, "not the Challenge of its key");
    }
    // The Server classifies the selection by the Operations of the Proposal (crates/storyos-core/src/
    // accept_proposal.rs:172-222; crates/storyos-adapter-postgres/src/accept_proposal.rs:120-133 and
    // reject_proposal_operations.rs:196-212). A selection of an Operation that is not of the Proposal has no planned
    // answer here.
    const selected = (route === "acceptances" ? input?.selected_operation_ids : input?.selected_pending_operation_ids)
      ?? [];
    if (selected.length === 0 || selected.some((id) => !proposal.operations.some((item) => item.operation_id === id))) {
      return refuse(request, "an Operation that is not of the Proposal");
    }
    commands.push({ route, key, nonce, correlation: input?.correlation_id ?? "" });
    answers.shift();
    const answer = planned[1];
    events.push(`command ${typeof answer === "string" ? answer : answer.kind}`);
    if (answer === "lost") throw new LostConnection("Failed to fetch");
    if (typeof answer === "string") return problem(route, answer);
    if (answer.kind === "applied" || answer.applies === true) resolve("applied");
    if (answer.kind === "resolved") resolve("rejected");
    const effect = { kind: answer.kind, ...answer.reason === undefined ? {} : { reason: answer.reason } };
    return jsonResponse(route === "acceptances"
      ? await acceptanceAnswer(body, key, workspace, proposal.proposal_id,
        answer.kind === "applied" ? appliedEffect(workspace, proposal, selected) : effect)
      : await rejectionAnswer(body, key, workspace, proposal.proposal_id,
        answer.kind === "resolved" ? undefined : effect));
  };
  const handle = async (request: Request): Promise<Response> => {
    try { return await serve(request); } catch (error) {
      if (error instanceof LostConnection || error instanceof UnexpectedRequest) throw error;
      return refuse(request, `unreadable: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const fetchImpl = nativeFetch(handle);
  return { fetchImpl, unexpected, commands, events, state };
}

/**
 * The mounted display of one Proposal, with a click on one of the controls of its card. `shown` gets the Chapter
 * Blocks of each applied Acceptance that the display gives to the editor: the app shows that Revision in the editor
 * (`stage1-view.tsx` `onAccepted`, ADR 0106).
 */
async function mounted(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch,
  check: (tab: Awaited<ReturnType<typeof renderTab>>, click: (label: string) => Promise<void>) => Promise<void>,
  shown: [string, string][][] = []) {
  await withActEnvironment(async () => {
    const tab = await renderTab(workspace, [{ proposalId: proposal.proposal_id, runId: proposal.source.run_id,
      decisionId: proposal.source.decision_id }], fetchImpl, async (_, accepted) => {
      if (accepted?.effect.kind === "applied") {
        shown.push(accepted.effect.authoritative_revision.blocks.map((block) => [block.manuscript_block_id,
          block.text]));
      }
    });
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
  const shown: [string, string][][] = [];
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
      accepted({ kind: "refused", reason: "stale_proposal_revision" })]);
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

// Each row is a request that the Server or a native `fetch` refuses. A native `fetch` refuses the `native` rows before
// delivery: they reject, and the fake does not see them. Each other row rejects and goes to `unexpected` one time. No
// row issues a nonce, uses a planned answer, or changes the Proposal. The last row is a click of the flow: it sends a
// good Challenge, then the command two times, because the flow sends a command again one time after a send with no
// answer.
const REFUSED: [string, true | undefined, (fetchImpl: typeof fetch, urls: Record<string, string>,
  workspace: EditorReadyState, proposal: Proposal) => Promise<unknown>][] = [
  ["a call with another `this`", true, (fetchImpl, urls) => fetchImpl.call({}, urls.list!)],
  ["an aborted signal", true, (fetchImpl, urls) => fetchImpl(urls.list!, { signal: AbortSignal.abort() })],
  ["a GET with a body", true, (fetchImpl, urls) => fetchImpl(urls.read!, { method: "GET", body: "{}" })],
  ["a Challenge with `application/json; charset`", undefined, (fetchImpl, urls) => fetchImpl(urls.challenge!,
    { method: "POST", headers: { "content-type": "application/json; charset" }, body: CHALLENGE_BODY })],
  ["a Challenge with `text/plain`", undefined, (fetchImpl, urls) => fetchImpl(urls.challenge!,
    { method: "POST", headers: { "content-type": "text/plain" }, body: CHALLENGE_BODY })],
  ["a Challenge whose body is not JSON", undefined, (fetchImpl, urls) => fetchImpl(urls.challenge!,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{" })],
  ["a command whose body is not JSON", undefined, (fetchImpl, urls) => fetchImpl(urls.acceptances!,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{" })],
  ["a POST of the list", undefined, (fetchImpl, urls) => fetchImpl(urls.list!, { method: "POST" })],
  ["a POST of the read", undefined, (fetchImpl, urls) => fetchImpl(urls.read!, { method: "POST" })],
  ["a command on the route that is not planned", undefined, (fetchImpl, urls) => fetchImpl(urls.rejections!,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })],
  ["a command with no Challenge", undefined, (fetchImpl, urls) => fetchImpl(urls.acceptances!,
    { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })],
  ["an Acceptance that selects an Operation that is not of the Proposal", undefined,
    (fetchImpl, _, workspace, proposal) => acceptDisplayedBlockProposal({ ...acceptCall(workspace, proposal, fetchImpl),
      operationId: "018f0000-0000-7001-8000-0000000000ee" })],
];
const CHALLENGE_BODY = JSON.stringify({ method: "POST", route_template: COMMANDS.acceptances.template,
  command_schema: COMMANDS.acceptances.schema, canonical_command_digest: { algorithm: "sha256",
    profile: "storyos.command.accept-proposal.jcs.v1", value_hex_lowercase: "a".repeat(64) },
  idempotency_key: "018f0000-0000-7001-8000-000000000999" });

it.each(REFUSED)("the fake refuses each request that the Server or a native `fetch` refuses: %s",
  async (name, native, call) => {
    const test = await openJournalAppendTestWorkspace();
    const proposal = candidateFor(test.workspace);
    const planned = [accepted({ kind: "applied" })];
    const transport = server(test.workspace, proposal, planned);
    const project = `${location.origin}/api/v1/projects/${test.workspace.partition.project_scope.project_id}`;
    const urls = { list: `${project}/chapters/${test.workspace.session.base_snapshot.chapter_id}/open-proposals`,
      read: `${project}/proposals/${proposal.proposal_id}`, challenge: `${project}/anti-forgery-challenges`,
      acceptances: `${project}/proposals/${proposal.proposal_id}/acceptances`,
      rejections: `${project}/proposals/${proposal.proposal_id}/rejections` };
    const fake = () => ({ planned: planned.length, resolution: transport.state.resolution,
      commands: transport.commands.length, events: [...transport.events] });
    try {
      const before = fake();
      const result = await Promise.resolve().then(() => call(transport.fetchImpl, urls, test.workspace, proposal))
        .then(() => "returns", () => "rejects");
      const click = name.startsWith("an Acceptance");
      expect({ result, unexpected: transport.unexpected.length, reasons: new Set(transport.unexpected).size,
        challenges: transport.state.challenges, fake: fake() }).toEqual({ result: "rejects",
        unexpected: native ? 0 : click ? 2 : 1, reasons: native ? 0 : 1, challenges: click ? 1 : 0, fake: before });
    } finally {
      await test.close();
    }
  });
