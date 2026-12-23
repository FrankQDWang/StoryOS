import { act } from "react";
import { expect } from "vitest";

import acceptanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/accept-proposal.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { digestAcceptProposal, digestApplyAuthorEdit, digestRejectProposalOperations, digestWithdrawProposal,
  RELEASE_1_OPERATIONS, StoryOSProtocolError } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { AcceptProposalRequest, ApplyAuthorEditRequest, AuthorEditPrimitive, RejectProposalOperationsRequest,
  WithdrawProposalRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyAuthorEditPrimitive } from "../../src/author-edit-primitive.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { acceptDisplayedBlockProposal } from "../../src/proposal-decision-flow.ts";
import { withdrawDisplayedBlockProposal } from "../../src/withdraw-block-proposal.ts";
import { acceptanceAnswer, nativeFetch, rejectionAnswer, sendsJson, withdrawalAnswer } from "./decision-answer-fixture.ts";
import { sha256 } from "./chapter-arrival-harness.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, page, renderTab, withActEnvironment, type Proposal } from "./proposal-display-harness.ts";
import { createAppliedAuthorEditResponse, createBrowserScenario, jsonResponse, withOpenProposalList }
  from "./scenario.ts";

// The fake Server of the page tests of the decisions (#2183, #2186, #2188): one Proposal that the decisions change, and
// other Proposals that only the list and the reads give.
const PROBLEMS = { "422": [422, "challenge_invalid"], "401": [401, "authentication_required"],
  "403 site": [403, "request_site_refused"], "503": [503, "project_store_unavailable"],
  "409 binding": [409, "idempotency_binding_conflict"] } as const;
/** The words of each decision in the problems of the Server (crates/storyos-server/src/command_admission.rs:496-523). */
const WORDS = { acceptances: "Acceptance", rejections: "Rejection", withdrawals: "Withdrawal" } as const;
/**
 * The problem body of the Server for `answer` on `route` (crates/storyos-server/src/lib.rs:854-867 and :961-971,
 * crates/storyos-server/src/accept_proposal.rs:173-179, command_admission.rs:496-523).
 */
const problem = (route: Route, answer: keyof typeof PROBLEMS) => new Response(JSON.stringify({
  schema_id: "storyos.problem.v1", code: PROBLEMS[answer][1], message: {
    challenge_invalid: `The ${WORDS[route]} challenge is invalid.`,
    authentication_required: "Authentication is required.",
    request_site_refused: "The request site is not allowed.",
    project_store_unavailable: "The Project store is unavailable.",
    idempotency_binding_conflict: `The ${WORDS[route]} binding conflicts.`,
  }[PROBLEMS[answer][1]] }), { status: PROBLEMS[answer][0], headers: { "content-type": "application/json" } });

/**
 * One answer of the Server to a decision command: `lost` is a fetch that rejects with a `TypeError`, `revoked` is a
 * fetch that rejects with a revoked `Proxy` (#2188), a key of `PROBLEMS` is that typed problem, and an effect is a
 * settled answer with that effect. `applies` marks a refusal of a command whose decision an earlier attempt applied in
 * fact: the Server state has the Operation as applied.
 */
export type Answer = "lost" | "revoked" | keyof typeof PROBLEMS | { kind: string; reason?: string; applies?: true };
export type Route = "acceptances" | "rejections" | "withdrawals";
/** One planned command: the route that it must have, and the answer of the Server. */
export type Planned = [Route, Answer];
export const accepted = (answer: Answer): Planned => ["acceptances", answer];
export const rejected = (answer: Answer): Planned => ["rejections", answer];
export const withdrawn = (answer: Answer): Planned => ["withdrawals", answer];
/**
 * One planned answer to a Challenge request (#2188): a good answer, a fetch that rejects with a `TypeError`, the 429
 * of the Server with that `Retry-After` (crates/storyos-server/src/lib.rs:935-952; from 1 to 60,
 * crates/storyos-adapter-postgres/src/project_command_challenge_issue.rs:285-290), or a 429 of another hop with no
 * `Retry-After` or with that value. `saved 429` is a fetch that rejects with the HTTP 429 error of an earlier Challenge
 * request, and `revoked` is a fetch that rejects with a revoked `Proxy`.
 */
export type ChallengeAnswer = "ok" | "lost" | `429 ${number}` | "429 hop" | `429 hop ${string}` | "saved 429"
  | "revoked";
function rateLimited(answer: string): Response {
  const hop = /^429 hop ?(.*)$/.exec(answer);
  const seconds = hop === null ? answer.slice(4) : hop[1]!;
  return new Response(JSON.stringify(hop === null ? { schema_id: "storyos.problem.v1",
    code: "challenge_rate_limited", message: "The command challenge rate limit is exceeded." }
    : { schema_id: "storyos.problem.v1", code: "rate_limited", message: "The rate_limited problem." }),
  { status: 429, headers: { "content-type": "application/json", ...seconds === "" ? {} : { "retry-after": seconds } } });
}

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
  if (operation === undefined || selected.length !== 1 || operation.candidate_text.includes("\n")
    || blocks.some((block) => block.block_kind !== "paragraph")
    || !blocks.some((block) => block.manuscript_block_id === operation.manuscript_block_id)) {
    throw new Error("The fake applies one candidate line to one paragraph Block only");
  }
  // The body has the text of each paragraph Block, one line each.
  const applied = blocks.map((block) => block.manuscript_block_id === operation.manuscript_block_id
    ? { ...block, text: operation.candidate_text } : block);
  return { ...acceptanceFixture.effect, authoritative_revision: {
    revision_id: acceptanceFixture.effect.authoritative_revision.revision_id,
    body: applied.map((block) => block.text).join("\n"), blocks: applied } };
}

/** The route and the command schema of each decision (crates/storyos-contracts/src/release1_accept_proposal.rs:9-16,
 * release1_reject_proposal_operations.rs:7-17, release1_withdraw_proposal.rs:8-17). */
export const COMMANDS = {
  acceptances: { template: "/api/v1/projects/{project_id}/proposals/{proposal_id}/acceptances",
    schema: "storyos.command.accept-proposal.request.v1",
    digest: (body: string) => digestAcceptProposal(JSON.parse(body) as AcceptProposalRequest, crypto) },
  rejections: { template: "/api/v1/projects/{project_id}/proposals/{proposal_id}/rejections",
    schema: "storyos.command.reject-proposal-operations.request.v1",
    digest: (body: string) => digestRejectProposalOperations(JSON.parse(body) as RejectProposalOperationsRequest,
      crypto) },
  withdrawals: { template: "/api/v1/projects/{project_id}/proposals/{proposal_id}/withdrawals",
    schema: "storyos.command.withdraw-proposal.request.v1",
    digest: (body: string) => digestWithdrawProposal(JSON.parse(body) as WithdrawProposalRequest, crypto) },
} as const;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
/**
 * The reason of each settled effect that is not resolved, as the contract permits them
 * (generated/typescript/storyos-public-release-1/client.d.mts: RejectProposalOperationsEffect, WithdrawProposalEffect).
 */
const REASONS: Record<Route, Record<string, readonly string[]>> = {
  acceptances: {},
  rejections: { conflicted: ["changed_head"], refused: ["wrong_scope", "wrong_admission", "stale_proposal_revision",
    "not_eligible", "operation_not_pending", "duplicate_identities", "missing_required_dependencies",
    "incomplete_bundle_closure"] },
  withdrawals: { conflicted: ["changed_head"], refused: ["wrong_scope", "wrong_admission", "stale_proposal_revision"],
    no_effect: ["unsupported_cause", "terminal_supersession", "closure_not_open"] },
};
const AUTHOR_EDIT = RELEASE_1_OPERATIONS.applyAuthorEdit;
/** The Validation Receipt of the Proposal Revision `revisionId` that an Author Edit or another source made. */
export const receiptOf = (revisionId: string) => revisionId.replace(/^018f0000/, "018f0001");
/**
 * The options of the fake for the decisions that show at the click (ADR 0123). `holdDecisions`: each good decision
 * Challenge waits until `release`. `holdEdits`: each Author Edit command waits until `releaseEdits`. `revisions`: the
 * Proposal Revision that each Author Edit in a candidate makes, in order. `holdAnswers`: the Server applies each
 * decision command, and its answer waits until `releaseAnswers`. `refuseEdits`: the Server refuses each Author Edit.
 */
export type FakeOptions = { holdDecisions?: boolean; holdEdits?: boolean; holdAnswers?: boolean; revisions?: string[];
  refuseEdits?: boolean;
  otherChapters?: string[] };
/** A request that the fake does not serve. */
class UnexpectedRequest extends Error {}
/** The planned `lost` answer: the fetch rejects with a `TypeError`, as with no connection. */
class LostConnection extends TypeError {}

/**
 * As the Server, for the one Proposal of the test. Each request that it does not serve, also one whose body it cannot
 * read, goes to `unexpected`. The planned `lost` rejects with a `TypeError` and no record, as a native `fetch` does
 * when the connection fails after the Server got the command.
 */
export function server(workspace: EditorReadyState, proposal: Proposal, answers: Planned[], others: Proposal[] = [],
  challengeAnswers: ChallengeAnswer[] = [], options: FakeOptions = {}) {
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const listPath = `${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`;
  const proposalPath = `${project}/proposals/${proposal.proposal_id}`;
  // The open list of the Server has only a Proposal with a pending Operation
  // (crates/storyos-adapter-postgres/src/open_proposal_list.rs:59-63). The read of each other Proposal stays.
  const open = others.filter((item) => item.operations.some((operation) => operation.resolution === "pending"));
  const list = { proposals: [proposal, ...open], completeness: "complete" as const };
  // The current Revision of the Proposal: an Author Edit in a candidate, or `revise`, makes the next one.
  let current = proposal;
  const setCurrent = (next: Proposal) => {
    if (next.proposal_id === current.proposal_id) current = next;
    else others.splice(others.findIndex((item) => item.proposal_id === next.proposal_id), 1, next);
    list.proposals = list.proposals.map((item) => item.proposal_id === next.proposal_id ? next : item);
  };
  const revisions = [...options.revisions ?? []];
  const otherChapters = options.otherChapters ?? [];
  const holds = { decisions: [] as (() => void)[], edits: [] as (() => void)[], reads: [] as (() => void)[],
    answers: [] as (() => void)[], nextAnswer: false, holdReads: false, list: [] as (() => void)[],
    read: [] as ((earlier?: Proposal) => void)[], holdList: false, holdRead: false };
  // A list or a read of the Proposal that answers 503 project_store_unavailable.
  const failing = { list: false, read: false };
  const editorSession = createBrowserScenario().session;
  const challenges = new Map<string, { nonce: string; route: Route | "author-edits"; digest: string }>();
  const unexpected: string[] = [];
  const events: string[] = [];
  const commands: { route: string; key: string; nonce: string; correlation: string }[] = [];
  /** The content of each Author Edit command that the fake applies. */
  const edits: ApplyAuthorEditRequest[] = [];
  /** The key of each Challenge request that the fake answers. */
  const challengeKeys: string[] = [];
  /** Each request that the fake gets. */
  const requests: string[] = [];
  /** The value of the last planned rejection that is not `lost`. */
  let rejected: unknown;
  const rejectRevoked = (): never => {
    const { proxy, revoke } = Proxy.revocable({}, {});
    revoke();
    rejected = proxy;
    throw proxy;
  };
  // `refusal`: the Server recorded a refusal of the Command Challenge of the first Acceptance command, and the read of
  // the Proposal gives it (crates/storyos-server/src/get_proposal.rs:36).
  const state: { resolution?: "applied" | "rejected" | "withdrawn"; challenges: number; refusal?: true;
    rejectedIds: string[]; superseded?: true } = { challenges: 0, rejectedIds: [] };
  const resolve = (resolution: "applied" | "rejected" | "withdrawn") => {
    state.resolution = resolution;
    list.proposals = open;
  };
  const refusal = () => {
    const first = commands.find((command) => command.route === "acceptances");
    return state.refusal !== true || first === undefined ? proposal.latest_acceptance_refusal : { kind: "present" as const,
      refusal_id: "018f0000-0000-7001-8000-000000218201", correlation_id: first.correlation,
      reason: "invalid_challenge" as const, boundary: "challenge" as const, command_schema: COMMANDS.acceptances.schema,
      refusal_profile_revision: "storyos.acceptance-refusal.fixed-fields.v1",
      client_contract_revision: workspace.partition.client_contract_revision,
      security_policy_revision: workspace.partition.security_policy_revision,
      limit_profile_revision: workspace.partition.limit_profile_revision,
      challenge_rate_policy_revision: "storyos.project-command-challenge-rate.fixed-window.v1", recorded_at: "2026-12-09T08:00:00.000Z" };
  };
  // A resolved Withdrawal closes the Proposal and keeps its Operations
  // (crates/storyos-adapter-postgres/src/withdraw_proposal.rs:143-146).
  // A resolved Rejection of some pending Operations resolves only them, and the Proposal stays open.
  // The admission of a 重新生成 supersedes the Proposal: its Operations stay pending, with a resolved reservation
  // (crates/storyos-adapter-postgres/src/create_agent_run_supersession.rs:100-110).
  const read = () => state.superseded === true ? { ...current, closure: "superseded", reservation_state: "resolved",
    operations: current.operations.map((operation) => ({ ...operation, reservation_state: "resolved" })) }
    : state.resolution === undefined ? { ...current, latest_acceptance_refusal: refusal(),
    operations: current.operations.map((operation) => state.rejectedIds.includes(operation.operation_id)
      ? { ...operation, resolution: "rejected", reservation_state: "resolved" } : operation) }
    : state.resolution === "withdrawn" ? { ...current, closure: "withdrawn", latest_acceptance_refusal: refusal() }
    : { ...current, operation_resolution: state.resolution, reservation_state: "resolved",
      latest_acceptance_refusal: refusal(),
      operations: current.operations.map((operation) => ({ ...operation,
        resolution: state.rejectedIds.includes(operation.operation_id) ? "rejected" : state.resolution!,
        reservation_state: "resolved" })) };
  /**
   * As the Server for an Author Edit in a candidate (crates/storyos-server/src/apply_author_edit.rs): each
   * `replace_selection` changes the candidate text of the target Operation, and the Proposal gets its next Revision
   * (`proposal_revised`).
   */
  const authorEdit = async (request: Request, key: string): Promise<Response> => {
    const body = JSON.parse(await request.text()) as ApplyAuthorEditRequest;
    const target = body.proposal_target;
    const head = body.expected_authoritative_revision_id;
    if (options.refuseEdits === true) {
      const answer = createAppliedAuthorEditResponse({ request: body, commandDigest: await digestApplyAuthorEdit(body),
        idempotencyKey: key });
      return jsonResponse({ ...answer, effect: { kind: "refused", reason: "target_mismatch" }, receipt: { ...answer.receipt,
        result: "refused", prior_heads: [head], resulting_heads: [head], authoritative_revision_ids: [],
        authoritative_commit_ids: [], author_action_sequence: null } });
    }
    const revised = revisions.shift();
    // An edit of the text of the Chapter gives the next Chapter Revision (`authoritative_applied`).
    if (target == null && revised !== undefined) {
      const { editor_session, base_snapshot: base } = workspace.session;
      const blocks = base.materialized_revision.blocks.map((block) => ({ ...block }));
      for (const primitive of body.author_edit_units.flatMap((unit) => unit.normalized_primitives)) {
        applyAuthorEditPrimitive(blocks, primitive as AuthorEditPrimitive);
      }
      const text = blocks.map((block) => block.text).join("\n");
      const applied = createAppliedAuthorEditResponse({ request: body, body: text, blocks, priorRevisionId: head,
        authoritativeRevisionId: revised, commandDigest: await digestApplyAuthorEdit(body), idempotencyKey: key });
      if (applied.effect.kind !== "authoritative_applied") throw new Error("not applied");
      const state = { editor_session, author_undo_frontier_sequence: "1", base_snapshot: { ...base,
        snapshot_id: receiptOf(revised), authoritative_head_revision_id: revised,
        project_activity_position: applied.effect.project_activity_position,
        materialized_payload_digest: { ...base.materialized_payload_digest, value_hex_lowercase: await sha256(text) },
        materialized_revision: applied.effect.authoritative_revision } };
      // The later reads of the Editor Session have the new base.
      Object.assign(editorSession, state);
      return jsonResponse({ ...applied, schema_id: "storyos.command.apply-author-edit.response.v3",
        editor_session_state: state });
    }
    const edited = [current, ...others].find((item) => item.proposal_id === target?.proposal_id);
    const operation = edited?.operations.find((item) => item.operation_id === target?.operation_id);
    if (edited === undefined || target?.revision_id !== edited.revision_id || revised === undefined
      || operation === undefined) {
      return refuse(request, "an Author Edit that the fake does not give");
    }
    let text = operation.candidate_text;
    for (const primitive of body.author_edit_units.flatMap((unit) => unit.normalized_primitives)) {
      if (primitive.kind !== "replace_selection") return refuse(request, "an Author Edit that the fake does not give");
      text = `${text.slice(0, primitive.from)}${primitive.text}${text.slice(primitive.to)}`;
    }
    const operations = edited.operations.map((item) => item.operation_id === operation.operation_id
      ? { ...item, candidate_text: text } : item);
    edits.push(body);
    // Each Proposal Revision has its own Validation Receipt.
    setCurrent({ ...edited, revision_id: revised, operations, candidate_text: operations[0]!.candidate_text,
      validation_receipt: { ...edited.validation_receipt, validation_receipt_id: receiptOf(revised) } });
    if (options.holdEdits === true) await new Promise<void>((resolve) => { holds.edits.push(resolve); });
    const applied = createAppliedAuthorEditResponse({ request: body, receiptId: revised, priorRevisionId: head,
      commandDigest: await digestApplyAuthorEdit(body), idempotencyKey: key });
    return jsonResponse({ ...applied, effect: { kind: "proposal_revised", proposal_revision_id: revised,
      author_action_sequence: "1" }, receipt: { ...applied.receipt, result: "proposal_revised", prior_heads: [head],
      resulting_heads: [head], proposal_revision_ids: [revised], authoritative_revision_ids: [],
      authoritative_commit_ids: [], author_action_sequence: "1" } });
  };
  const listed = withOpenProposalList(() => Promise.reject(new Error("Not the list")), workspace, list);
  const refuse = (request: Request, reason: string): never => {
    unexpected.push(`${request.method} ${request.url} ${reason}`);
    throw new UnexpectedRequest(`Unexpected request: ${request.method} ${request.url} ${reason}`);
  };
  const serve = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const { method } = request;
    if (url.origin !== location.origin || url.search !== "") return refuse(request, "");
    if (method === "GET" && (url.pathname === listPath || url.pathname === proposalPath) && holds.holdReads) {
      await new Promise<void>((resolve) => { holds.reads.push(resolve); });
    }
    // The list of the Chapter of the test, or of a Chapter of `otherChapters`, of the Project of the test.
    const anyList = url.pathname === listPath
      || otherChapters.some((id) => url.pathname === `${project}/chapters/${id}/open-proposals`);
    if (method === "GET" && anyList && holds.holdList) {
      await new Promise<void>((resolve) => { holds.list.push(resolve); });
    }
    if (method === "GET" && holds.holdRead && (url.pathname === proposalPath
      || others.some((item) => url.pathname === `${project}/proposals/${item.proposal_id}`))) {
      const earlier = await new Promise<Proposal | undefined>((resolve) => { holds.read.push(resolve); });
      if (earlier !== undefined) {
        return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: earlier });
      }
    }
    const failed = jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable", message: "No." },
      503);
    if (method === "GET" && anyList && failing.list) return failed;
    if (method === "GET" && url.pathname === listPath) return listed(request);
    // The list of another Chapter of `otherChapters` has no open Proposal.
    const chapter = otherChapters.find((id) => method === "GET"
      && url.pathname === `${project}/chapters/${id}/open-proposals`);
    if (chapter !== undefined) {
      return jsonResponse({ schema_id: "storyos.query.chapter-open-proposals.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000c72", project_scope: workspace.partition.project_scope,
        chapter_id: chapter, completeness: "complete", proposals: [] });
    }
    if (method === "GET" && url.pathname === proposalPath && failing.read) return failed;
    if (method === "GET" && url.pathname === proposalPath) {
      events.push(`read ${state.resolution ?? "pending"}`);
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: read() });
    }
    if (method === "GET" && url.pathname === `${project}/editor-sessions/${editorSession.editor_session.editor_session_id}`) {
      return jsonResponse({ ...editorSession, schema_id: "storyos.query.editor-session.response.v2" });
    }
    const other = others.find((item) => method === "GET" && url.pathname === `${project}/proposals/${item.proposal_id}`);
    if (other !== undefined) {
      return jsonResponse({ ...proposalFixture, project_scope: workspace.partition.project_scope, proposal: other });
    }
    if (method === "POST" && url.pathname === `${project}/anti-forgery-challenges`) {
      if (!sendsJson(request)) return refuse(request, "content type");
      const body = await request.json() as { method?: string; route_template?: string; command_schema?: string;
        canonical_command_digest?: { value_hex_lowercase?: string }; idempotency_key?: string };
      const route = body.route_template === AUTHOR_EDIT.routeTemplate && body.command_schema === AUTHOR_EDIT.requestSchema
        ? "author-edits" as const : (Object.keys(COMMANDS) as Route[]).find((name) =>
          COMMANDS[name].template === body.route_template && COMMANDS[name].schema === body.command_schema);
      const key = body.idempotency_key ?? "";
      const digest = body.canonical_command_digest?.value_hex_lowercase ?? "";
      if (route === undefined || body.method !== "POST" || !UUID_V7.test(key) || !/^[0-9a-f]{64}$/.test(digest)) {
        return refuse(request, "challenge");
      }
      challengeKeys.push(key);
      const plan = challengeAnswers.shift() ?? "ok";
      if (plan === "lost") throw new LostConnection("Failed to fetch");
      if (plan === "saved 429") {
        // The type file of the client declares no arguments of the constructor, so the fields come after it.
        rejected = Object.assign(new StoryOSProtocolError(), { code: "command_http_error", status: 429,
          message: "StoryOS command failed with HTTP 429", retryAfterSeconds: 1 });
        throw rejected;
      }
      if (plan === "revoked") return rejectRevoked();
      if (plan !== "ok") return rateLimited(plan);
      if (route !== "author-edits" && options.holdDecisions === true) {
        await new Promise<void>((resolve) => { holds.decisions.push(resolve); });
      }
      if (route !== "author-edits") state.challenges += 1;
      const nonce = challenges.get(key)?.nonce ?? (challenges.size + 1).toString(16).padStart(64, "0");
      challenges.set(key, { nonce, route, digest });
      return jsonResponse({ nonce, expires_at: "2026-12-09T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (method === "POST" && url.pathname === `${project}/manuscript/author-edits`) {
      const key = request.headers.get("idempotency-key") ?? "";
      const challenge = challenges.get(key);
      const body = await request.clone().text();
      if (challenge?.route !== "author-edits"
        || challenge.nonce !== (request.headers.get("x-storyos-anti-forgery") ?? "") || !sendsJson(request)
        || challenge.digest !== (await digestApplyAuthorEdit(JSON.parse(body) as ApplyAuthorEditRequest))
          .value_hex_lowercase) {
        return refuse(request, "not the Challenge of its key");
      }
      return authorEdit(request, key);
    }
    const route = (Object.keys(COMMANDS) as Route[]).find((name) => method === "POST"
      && url.pathname === `${proposalPath}/${name}`);
    if (route === undefined) return refuse(request, "");
    const key = request.headers.get("idempotency-key") ?? "";
    const nonce = request.headers.get("x-storyos-anti-forgery") ?? "";
    const body = await request.text();
    const input = Object.values(JSON.parse(body) as Record<string, { correlation_id?: string;
      selected_operation_ids?: string[]; selected_pending_operation_ids?: string[]; proposal_revision_id?: string;
      validation_receipt_id?: string }>)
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
    // A Withdrawal selects no Operation: it closes the Proposal.
    const selected = (route === "acceptances" ? input?.selected_operation_ids : input?.selected_pending_operation_ids)
      ?? [];
    if (route !== "withdrawals" && (selected.length === 0
      || selected.some((id) => !proposal.operations.some((item) => item.operation_id === id)))) {
      return refuse(request, "an Operation that is not of the Proposal");
    }
    // A settled effect that is not resolved has a reason that the contract permits.
    if (route !== "acceptances" && typeof planned[1] !== "string" && planned[1].kind !== "resolved"
      && !(REASONS[route][planned[1].kind] ?? []).includes(planned[1].reason ?? "")) {
      return refuse(request, "an answer that the contract does not permit");
    }
    // The Server refuses a decision of a Proposal Revision that is not current
    // (crates/storyos-core/src/reject_proposal_operations.rs:67).
    const stale = input?.proposal_revision_id !== current.revision_id;
    if (route !== "acceptances"
      && stale !== (typeof planned[1] !== "string" && planned[1].reason === "stale_proposal_revision")) {
      return refuse(request, "a Proposal Revision that the planned answer does not have");
    }
    // For a current Revision with the receipt of another one, the Server gives `invalid_validation`
    // (crates/storyos-core/src/accept_proposal.rs, `accept_proposal`).
    if (route === "acceptances" && !stale && typeof planned[1] !== "string" && planned[1].kind === "applied"
      && input?.validation_receipt_id !== current.validation_receipt.validation_receipt_id) {
      return refuse(request, "a Validation Receipt of another Proposal Revision");
    }
    commands.push({ route, key, nonce, correlation: input?.correlation_id ?? "" });
    answers.shift();
    const answer = planned[1];
    events.push(`command ${typeof answer === "string" ? answer : answer.kind}`);
    if (answer === "lost") throw new LostConnection("Failed to fetch");
    if (answer === "revoked") return rejectRevoked();
    // The answer that the test named with `holdNextAnswer` waits until `releaseAnswers`, also a problem answer.
    const named = async () => {
      if (!holds.nextAnswer) return;
      holds.nextAnswer = false;
      await new Promise<void>((resolve) => { holds.answers.push(resolve); });
    };
    if (typeof answer === "string") {
      await named();
      return problem(route, answer);
    }
    if (answer.kind === "applied" || answer.applies === true) resolve("applied");
    // `{ kind: "lost", applies: true }`: the Server applies the Acceptance, and its answer does not come.
    if (answer.kind === "lost") throw new LostConnection("Failed to fetch");
    const pending = current.operations.filter((item) => item.resolution === "pending"
      && !state.rejectedIds.includes(item.operation_id));
    if (answer.kind === "resolved" && route === "rejections"
      && pending.some((item) => !selected.includes(item.operation_id))) {
      state.rejectedIds.push(...selected);
    } else if (answer.kind === "resolved") resolve(route === "withdrawals" ? "withdrawn" : "rejected");
    const effect = { kind: answer.kind, ...answer.reason === undefined ? {} : { reason: answer.reason } };
    if (options.holdAnswers === true) await new Promise<void>((resolve) => { holds.answers.push(resolve); });
    else await named();
    // The Revision of an open Proposal stores `valid` (crates/storyos-adapter-postgres/src/open_block_proposal.rs:258).
    // The read gives the validation of a failure over it (crates/storyos-adapter-postgres/src/get_proposal.rs:22), and
    // the Withdrawal keeps the stored value.
    if (route === "withdrawals") {
      const resolved = await withdrawalAnswer(body, key, workspace, current, "valid");
      return jsonResponse(answer.kind === "resolved" ? resolved
        : { ...resolved, effect, receipt: { ...resolved.receipt, result: answer.kind } });
    }
    return jsonResponse(route === "acceptances"
      ? await acceptanceAnswer(body, key, workspace, proposal.proposal_id,
        answer.kind === "applied" ? appliedEffect(workspace, current, selected) : effect)
      : await rejectionAnswer(body, key, workspace, proposal.proposal_id,
        answer.kind === "resolved" ? undefined : effect));
  };
  const handle = async (request: Request): Promise<Response> => {
    requests.push(`${request.method} ${new URL(request.url).pathname}`);
    try { return await serve(request); } catch (error) {
      // A planned rejection can be a revoked Proxy: the test of identity comes first.
      if (rejected !== undefined && error === rejected) throw error;
      if (error instanceof LostConnection || error instanceof UnexpectedRequest) throw error;
      return refuse(request, `unreadable: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const fetchImpl = nativeFetch(handle);
  return { fetchImpl, unexpected, commands, edits, events, state, challengeKeys, requests, rejected: () => rejected,
    /** The number of decision Challenges that wait for `release`. */
    held: () => holds.decisions.length,
    release: () => { for (const resolve of holds.decisions.splice(0)) resolve(); },
    heldEdits: () => holds.edits.length,
    /** The number of decision answers that wait for `releaseAnswers`. */
    heldAnswers: () => holds.answers.length,
    releaseAnswers: () => { holds.nextAnswer = false; for (const resolve of holds.answers.splice(0)) resolve(); },
    /**
     * The answer of the next decision command that has an answer waits until `releaseAnswers`. A retry of the status
     * line sends the stored command with no Challenge, so a test holds its answer with this (issue 2313).
     */
    holdNextAnswer: () => { holds.nextAnswer = true; },
    releaseEdits: () => { for (const resolve of holds.edits.splice(0)) resolve(); },
    /** From now, each read of the Proposal and of the list waits until `releaseReads`. */
    holdReads: () => { holds.holdReads = true; },
    heldReads: () => holds.reads.length,
    releaseReads: () => { holds.holdReads = false; for (const resolve of holds.reads.splice(0)) resolve(); },
    /** From now, each read of a list, or of a Proposal, waits until its release. */
    holdList: () => { holds.holdList = true; },
    holdProposalRead: () => { holds.holdRead = true; },
    heldList: () => holds.list.length,
    heldProposalReads: () => holds.read.length,
    releaseList: () => { holds.holdList = false; for (const resolve of holds.list.splice(0)) resolve(); },
    /** The held read `at` of a Proposal answers, with `earlier` when the Server read it before a change. The others wait. */
    releaseRead: (at: number, earlier?: Proposal) => { holds.read.splice(at, 1)[0]?.(earlier); },
    current: () => current,
    /** Another source opens `proposal`: the list and its read have it. */
    open: (added: Proposal) => { others.push(added); open.push(added); list.proposals = [...list.proposals, added]; },
    releaseProposalRead: () => { holds.holdRead = false; for (const resolve of holds.read.splice(0)) resolve(); },
    /** From now, each read of a list, or of the Proposal, answers 503, or not. */
    failList: (fail: boolean) => { failing.list = fail; },
    failProposalRead: (fail: boolean) => { failing.read = fail; },
    /** The admission of a 重新生成 supersedes the Proposal, and the open list no longer has it. */
    supersede: () => { state.superseded = true; list.proposals = open; },
    /** Another source makes the next Proposal Revision: `next` gets the current one. */
    change: (next: (proposal: Proposal) => Proposal) => {
      const made = next(current);
      setCurrent(made.validation_receipt.kind !== "present" ? made : { ...made, validation_receipt: {
        ...made.validation_receipt, validation_receipt_id: receiptOf(made.revision_id) } });
    },
    /** Another source makes the next Proposal Revision with this candidate text of the first Operation. */
    revise: (revisionId: string, text: string) => setCurrent({ ...current, revision_id: revisionId,
      validation_receipt: { ...current.validation_receipt, validation_receipt_id: receiptOf(revisionId) },
      candidate_text: text, operations: current.operations.map((item, index) => index === 0
        ? { ...item, candidate_text: text } : item) }) };
}

/**
 * The mounted display of one Proposal and of `others`, with a click on one of the controls of the card of the
 * Proposal. `shown` gets the Chapter Blocks of each applied Acceptance that the display gives to the editor: the app
 * shows that Revision in the editor (`stage1-view.tsx` `onAccepted`, ADR 0106).
 */
export async function mounted(workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch,
  check: (tab: Awaited<ReturnType<typeof renderTab>>, click: (label: string) => Promise<void>) => Promise<void>,
  shown: [string, string][][] = [], others: Proposal[] = []) {
  await withActEnvironment(async () => {
    const tab = await renderTab(workspace, [proposal, ...others].map((item) => ({ proposalId: item.proposal_id,
      runId: item.source.run_id, decisionId: item.source.decision_id })), fetchImpl, async (_, accepted) => {
      if (accepted?.effect.kind === "applied") {
        shown.push(accepted.effect.authoritative_revision.blocks.map((block) => [block.manuscript_block_id,
          block.text]));
      }
    });
    const click = async (label: string) => {
      const control = [...tab.host.querySelectorAll<HTMLButtonElement>(
        `.block-proposal[data-proposal-id="${proposal.proposal_id}"] button`)]
        .find((button) => button.textContent === label);
      if (control === undefined) throw new Error(`No control ${label}: ${JSON.stringify(page(tab.host))}`);
      await act(async () => { control.click(); });
    };
    try { await check(tab, click); } finally { await tab.unmount(); }
  });
}

export const acceptCall = (workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) => ({
  baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace, proposalId: proposal.proposal_id,
  operationId: proposal.operations[0]!.operation_id, proposalRevisionId: proposal.revision_id,
  validationReceiptId: proposalFixture.proposal.validation_receipt.validation_receipt_id,
  authoritativeRevisionId: workspace.session.base_snapshot.authoritative_head_revision_id });

export const rejectCall = (workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch) => ({
  baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace, proposalId: proposal.proposal_id,
  operationId: proposal.operations[0]!.operation_id, proposalRevisionId: proposal.revision_id,
  targetRevisionId: workspace.session.base_snapshot.authoritative_head_revision_id });

// Each row is a request that the Server or a native `fetch` refuses. A native `fetch` refuses the `native` rows before
// delivery: they reject, and the fake does not see them. Each other row rejects and goes to `unexpected` one time. No
// row issues a nonce, uses a planned answer, or changes the Proposal. The last row is a click of the flow: it sends a
// good Challenge, then the command two times, because the flow sends a command again one time after a send with no
// answer.
export const REFUSED: [string, true | undefined, (fetchImpl: typeof fetch, urls: Record<string, string>,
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
    profile: "storyos.command.acceptProposal.jcs.v1", value_hex_lowercase: "a".repeat(64) },
  idempotency_key: "018f0000-0000-7001-8000-000000000999" });

/** A Withdrawal of the flow, as a click sends it: a good Challenge, then the command. */
const withdrawal = (fetchImpl: typeof fetch, workspace: EditorReadyState, proposal: Proposal, proposalId: string) =>
  withdrawDisplayedBlockProposal({ baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace, proposalId,
    proposalRevisionId: proposal.revision_id,
    targetRevisionId: workspace.session.base_snapshot.authoritative_head_revision_id });

/**
 * The rows of the Withdrawal route (#2188), for a fake with a planned Withdrawal. Each is a click of the flow with one
 * change: it sends a good Challenge, then a Withdrawal command that the fake refuses.
 */
export const WITHDRAWAL_REFUSED: typeof REFUSED = [
  ["a Withdrawal command with no Challenge nonce", undefined, (fetchImpl, _, workspace, proposal) => {
    const send = fetchImpl;
    return withdrawal((input, init) => {
      const headers = new Headers(init?.headers);
      headers.delete("x-storyos-anti-forgery");
      return send(input, { ...init, headers });
    }, workspace, proposal, proposal.proposal_id);
  }],
  ["a Withdrawal of another Proposal", undefined, (fetchImpl, _, workspace, proposal) =>
    withdrawal(fetchImpl, workspace, proposal, "018f0000-0000-7001-8000-0000000000ef")],
];

/**
 * Sends one row of `REFUSED` to a new fake, and expects that the fake refuses it and changes nothing. `others` are the
 * other Proposals that the fake serves, and `planned` is its planned command.
 */
export async function refusedByTheFake(name: string, native: true | undefined, call: (typeof REFUSED)[number][2],
  others: (workspace: EditorReadyState) => Proposal[] = () => [],
  planned: Planned[] = [accepted({ kind: "applied" })]) {
  const test = await openJournalAppendTestWorkspace();
  const proposal = candidateFor(test.workspace);
  const transport = server(test.workspace, proposal, planned, others(test.workspace));
  const project = `${location.origin}/api/v1/projects/${test.workspace.partition.project_scope.project_id}`;
  const urls = { list: `${project}/chapters/${test.workspace.session.base_snapshot.chapter_id}/open-proposals`,
    read: `${project}/proposals/${proposal.proposal_id}`,
    other: `${project}/proposals/${others(test.workspace)[0]?.proposal_id ?? "none"}`,
    challenge: `${project}/anti-forgery-challenges`,
    acceptances: `${project}/proposals/${proposal.proposal_id}/acceptances`,
    rejections: `${project}/proposals/${proposal.proposal_id}/rejections`,
    withdrawals: `${project}/proposals/${proposal.proposal_id}/withdrawals` };
  const fake = () => ({ planned: planned.length, resolution: transport.state.resolution,
    commands: transport.commands.length, events: [...transport.events] });
  try {
    const before = fake();
    const result = await Promise.resolve().then(() => call(transport.fetchImpl, urls, test.workspace, proposal))
      .then(() => "returns", () => "rejects");
    // A click of the Acceptance flow sends the command two times, and a click of the Withdrawal flow one time.
    const sends = name.startsWith("an Acceptance") ? 2 : name.startsWith("a Withdrawal") ? 1 : 0;
    expect({ result, unexpected: transport.unexpected.length, reasons: new Set(transport.unexpected).size,
      challenges: transport.state.challenges, fake: fake() }).toEqual({ result: "rejects",
      unexpected: native ? 0 : sends > 0 ? sends : 1, reasons: native ? 0 : 1, challenges: sends > 0 ? 1 : 0,
      fake: before });
  } finally {
    await test.close();
  }
}
