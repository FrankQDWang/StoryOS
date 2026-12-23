import { expect, it } from "vitest";

import acceptanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/accept-proposal.json";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import { StoryOSProtocolError } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { createChallengeAdmissionWait, type ChallengeAdmissionWait, type TimerHandle }
  from "../../src/challenge-admission-wait.ts";
import { decisionInput, readAcceptanceJournal, reconcileDisplayedAcceptance, writeFlight, type DecisionFlight }
  from "../../src/acceptance-journal.ts";
import { requestResult } from "../../src/indexed-db-request.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { acceptDisplayedBlockProposal, rejectDisplayedBlockProposal, retryPendingDisplayedAcceptance,
  retryPendingDisplayedRejection } from "../../src/proposal-decision-flow.ts";
import { acceptanceAnswer, nativeFetch, rejectionAnswer, sendsJson } from "./decision-answer-fixture.ts";
import { decide, writeKnownProblemOfB277a50e } from "./journal-decision-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { jsonResponse } from "./scenario.ts";

const id = (index: number) => `018f0000-0000-7001-8000-000000218${String(index).padStart(3, "0")}`;
const PROPOSAL = id(1);
const REVISION = id(2);
const OPERATION = id(3);
const OTHER_OPERATION = id(4);
const RECEIPT = id(5);
/** Another Validation Receipt of an Acceptance, or another target Revision of a Rejection. */
const OTHER_VALUE = id(6);

/**
 * The answer of the fake Server to one request. `lost` is a fetch that fails, `error` is a fetch that throws another
 * error, `string` is a fetch that rejects with a string, `other realm` is a fetch that throws an `Error` of another
 * realm (the `Error` of a frame), `other schema` is an answer with another schema and no
 * Receipt, and a status names an HTTP error answer of `PROBLEMS`. `null`, `no receipt`, and `no project scope` are
 * HTTP 200 answers that do not have each field that the check reads: the JSON value null, an answer with no Receipt,
 * and a Receipt with no Project Scope. `no effect or result`, `no result`, and `no effect` have no `effect`, no
 * `receipt.result`, or neither. `empty result` has the empty text as `receipt.result` and as the kind of `effect`.
 * `empty effect` has `effect: {}` and no `receipt.result`. `number effect` has the number 5 as `effect` and no
 * `receipt.result`. `number result` has the number 1 as `receipt.result` and as the kind of `effect`. `saved 503` is a
 * fetch that throws the HTTP 503 error of an earlier command, `saved 429` is a fetch that throws the HTTP 429 error of an
 * earlier Challenge request (#2188), `revoked` is a fetch that throws a revoked `Proxy`, and
 * `unreadable body` is an HTTP 200 answer whose body read fails with a `TypeError`. `ok` and the answers `ok …`
 * settle with an effect (#2183). Only a historical Acceptance Receipt has `ok conflicted` (ADR 0064). The answers of
 * `SERVER_ANSWERS` are HTTP error answers with the body that the Server or a proxy gives (#2186).
 */
type Answer = "ok" | "ok applied" | "ok invalid" | "ok conflicted" | "ok refused" | "mismatch" | "lost" | "error" | "string" | "other realm" | "not json" | "other schema" | "null"
  | "no receipt" | "empty effect" | "number effect" | "number result" | "saved 503" | "saved 429" | "revoked" | "unreadable body"
  | "no project scope" | "no effect or result" | "no result" | "no effect" | "empty result" | keyof typeof PROBLEMS
  | keyof typeof SERVER_ANSWERS;
const PROBLEMS = {
  "401": [401, "authentication_required"], "403 site": [403, "request_site_refused"],
  "409": [409, "acceptance_session_ineligible"], "422": [422, "challenge_invalid"], "403": [403, "forbidden"],
  "409 other": [409, "proposal_conflict"], "429": [429, "rate_limited"], "429 wait": [429, "rate_limited"],
  "503": [503, "project_store_unavailable"],
  // #2188: the 429 of the Challenge route of the Server, with `Retry-After` from 1 to 60
  // (crates/storyos-server/src/lib.rs:935-952, crates/storyos-adapter-postgres/src/project_command_challenge_issue.rs:
  // 285-290), and a 429 of another hop with a `Retry-After` that is not from 1 to 60.
  "429 limit 1": [429, "challenge_rate_limited"], "429 limit 5": [429, "challenge_rate_limited"],
  "429 limit 60": [429, "challenge_rate_limited"], "429 header 0": [429, "rate_limited"],
  "429 header 61": [429, "rate_limited"], "429 header abc": [429, "rate_limited"],
} as const;
/**
 * The message of each problem of the Server for the word of the kind (crates/storyos-server/src/lib.rs:843-858,
 * crates/storyos-server/src/command_admission.rs:496-523, crates/storyos-server/src/accept_proposal.rs:181-186). Only
 * the Acceptance route gives `acceptance_session_ineligible`. `forbidden`, `proposal_conflict`, and `rate_limited` are
 * answers of another hop in the closed list of #2180, with the message `The {code} problem.`.
 */
const SERVER_MESSAGES: Record<string, (word: string) => string> = {
  authentication_required: () => "Authentication is required.",
  request_site_refused: () => "The request site is not allowed.",
  acceptance_session_ineligible: () => "This Acceptance session is no longer eligible. Inspect the Proposal and open the "
    + "Project again before a new attempt.",
  challenge_invalid: (word) => `The ${word} challenge is invalid.`,
  challenge_rate_limited: () => "The command challenge rate limit is exceeded.",
  project_store_unavailable: () => "The Project store is unavailable.",
};
const problemBody = (code: string, word = "Acceptance") => JSON.stringify({ schema_id: "storyos.problem.v1", code,
  message: SERVER_MESSAGES[code]?.(word) ?? `The ${code} problem.` });
/** The status and the body of each answer of the Server or a proxy that proves nothing, for the word of the kind. */
const SERVER_ANSWERS: Record<"409 binding" | "400" | "502 proxy", [number, (word: string) => string, string]> = {
  // A resend while the first send is admitted and not settled (crates/storyos-adapter-postgres/src/lib.rs:396,
  // crates/storyos-adapter-postgres/src/command_sequence/settle.rs:80-82, crates/storyos-server/src/
  // command_admission.rs:499-502, lib.rs:961-971). An Acceptance has no such state: its Challenge, its Admission, and its
  // Receipt are one transaction (accept_proposal.rs, `settle_project_command`), so this answer proves that it did not
  // apply (#2562).
  "409 binding": [409, (word) => JSON.stringify({ schema_id: "storyos.problem.v1", code: "idempotency_binding_conflict",
    message: `The ${word} binding conflicts.` }), "application/json"],
  // crates/storyos-server/src/lib.rs:878-884.
  "400": [400, () => JSON.stringify({ schema_id: "storyos.problem.v1", code: "invalid_request",
    message: "The request is invalid." }), "application/json"],
  // A proxy in front of the Server: no Server line.
  "502 proxy": [502, () => "<html><body><h1>502 Bad Gateway</h1></body></html>", "text/html"],
};

type Call = { baseUrl: string; fetchImpl: typeof fetch; cryptoImpl: Crypto; workspace: EditorReadyState;
  proposalId: string; operationId: string; proposalRevisionId: string; target: string };
const head = (workspace: EditorReadyState) => workspace.session.base_snapshot.authoritative_head_revision_id;

/** The data of each kind of decision. `target` is the value that an earlier settled decision must have. */
const KINDS = {
  Acceptance: {
    command: "acceptProposal", route: "acceptances",
    unresolved: "A prior Acceptance decision is unresolved. Reload and inspect its result.",
    target: () => RECEIPT,
    call: (options: Call) => acceptDisplayedBlockProposal({ ...options, validationReceiptId: options.target,
      authoritativeRevisionId: head(options.workspace) }),
    retry: retryPendingDisplayedAcceptance,
    answer: (body: string, key: string, workspace: EditorReadyState) =>
      acceptanceAnswer(body, key, workspace, PROPOSAL, { kind: "refused", reason: "stale_proposal_revision" }),
  },
  Rejection: {
    command: "rejectProposalOperations", route: "rejections",
    unresolved: "A prior Rejection decision is unresolved",
    target: head,
    call: (options: Call) => rejectDisplayedBlockProposal({ ...options, targetRevisionId: options.target }),
    retry: retryPendingDisplayedRejection,
    answer: (body: string, key: string, workspace: EditorReadyState) =>
      rejectionAnswer(body, key, workspace, PROPOSAL),
  },
};
type Name = keyof typeof KINDS;
type Kind = (typeof KINDS)[Name];
const OTHER: Record<Name, Name> = { Acceptance: "Rejection", Rejection: "Acceptance" };

/** One call of a decision and the answers that the fake Server gives to it. */
type Step = { kind?: "other"; call?: "retry"; value?: "other"; operation?: "other"; challenge?: Answer[];
  command?: Answer[]; refusal?: true };

/** The `Error` constructor of a frame: an `Error` of another realm, for which `instanceof Error` is false. */
function frameError(): ErrorConstructor {
  const frame = document.createElement("iframe");
  document.body.append(frame);
  const constructor = (frame.contentWindow as Window & typeof globalThis).Error;
  frame.remove();
  return constructor;
}

/**
 * The text of the result of a call: the message of an `Error` of the page, or the type and text of another value. A
 * revoked `Proxy` throws at each read.
 */
function thrown(error: unknown): string {
  try {
    return `throws ${error instanceof Error ? error.message
      : `value ${Object.prototype.toString.call(error)} ${String(error)}`}`;
  } catch {
    return "throws a value that cannot be read";
  }
}

/**
 * As the Server, for the one Proposal of the test: the Challenge route of the Project, the command route of the kind
 * of the current step, and the read of the Proposal. Each other request goes to `unexpected`. A Challenge gives one
 * nonce for each key, and a command must have the nonce of its key. The answers come in order from the queues of the
 * current step. A read gives the recorded refusal of the last command when the step has `refusal`: the refusal that
 * the Server records for the HTTP status of that answer.
 */
function fakeServer(workspace: EditorReadyState) {
  const project = `/api/v1/projects/${workspace.partition.project_scope.project_id}`;
  const sent: string[] = [];
  const commands: string[] = [];
  const answered: unknown[] = [];
  const unexpected: string[] = [];
  const nonces = new Map<string, string>();
  let step: Step = {};
  let route = "";
  let correlation = "";
  let status = 0;
  const queue = { challenge: [] as Answer[], command: [] as Answer[] };
  /** The key of each Challenge request, and a hook that runs while a Challenge request is open (#2188). */
  const challengeKeys: string[] = [];
  const hooks: { challenge?: () => void } = {};
  /** The last value that the `fetch` threw. */
  let rejected: unknown;
  // An HTTP error of an earlier command, which the `fetch` throws with no response.
  // The type file of the client declares no arguments of the constructor, so the fields come after it.
  const saved = Object.assign(new StoryOSProtocolError(), { code: "command_http_error", status: 503,
    message: "StoryOS command failed with HTTP 503", responseBody: problemBody("project_store_unavailable") });
  const saved429 = Object.assign(new StoryOSProtocolError(), { code: "command_http_error", status: 429,
    message: "StoryOS command failed with HTTP 429", responseBody: problemBody("challenge_rate_limited"),
    retryAfterSeconds: 1 });
  const reject = (value: unknown): never => {
    rejected = value;
    throw value;
  };
  function failed(item: Answer): Response | undefined {
    if (item === "lost") reject(new TypeError("Connection lost"));
    if (item === "error") reject(new Error("Request failed"));
    if (item === "string") reject("offline");
    if (item === "other realm") reject(new (frameError())("offline"));
    if (item === "saved 503") reject(saved);
    if (item === "saved 429") reject(saved429);
    if (item === "revoked") {
      const { proxy, revoke } = Proxy.revocable({}, {});
      revoke();
      reject(proxy);
    }
    if (item === "unreadable body") {
      return new Response(new ReadableStream({ start: (controller) => controller.error(new TypeError("Body read failed")) }),
        { status: 200 });
    }
    if (item === "null") return jsonResponse(null);
    if (item === "not json") return new Response("invalid JSON", { status: 200 });
    if (item in SERVER_ANSWERS) {
      const [status, body, type] = SERVER_ANSWERS[item as keyof typeof SERVER_ANSWERS];
      return new Response(body(route === "acceptances" ? "Acceptance" : "Rejection"),
        { status, headers: { "content-type": type } });
    }
    if (!(item in PROBLEMS)) return undefined;
    const [status, code] = PROBLEMS[item as keyof typeof PROBLEMS];
    const retryAfter = item === "429 wait" ? "5" : /^429 (?:limit|header) (.+)$/.exec(item)?.[1];
    return new Response(problemBody(code, route === "acceptances" ? "Acceptance" : "Rejection"), { status,
      headers: { "content-type": "application/json", ...retryAfter === undefined ? {} : { "retry-after": retryAfter } } });
  }
  const refuse = (request: Request, reason: string): never => {
    const path = new URL(request.url).pathname;
    unexpected.push(`${request.method} ${path}${reason}`);
    throw new Error(`Unexpected request: ${request.method} ${path}${reason}`);
  };
  const serve = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname;
    const { method } = request;
    const body = await request.text();
    const kind = Object.values(KINDS).find((item) => path === `${project}/proposals/${PROPOSAL}/${item.route}`);
    if (method === "POST" && path === `${project}/anti-forgery-challenges` && queue.challenge.length > 0
      && sendsJson(request)) {
      const key = (JSON.parse(body) as { idempotency_key: string }).idempotency_key;
      sent.push("challenge");
      challengeKeys.push(key);
      hooks.challenge?.();
      delete hooks.challenge;
      const nonce = nonces.get(key) ?? String.fromCharCode(97 + nonces.size).repeat(64);
      nonces.set(key, nonce);
      return failed(queue.challenge.shift()!) ?? jsonResponse({ nonce, expires_at: "2026-12-09T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (method === "POST" && kind?.route === route && queue.command.length > 0 && sendsJson(request)) {
      const key = request.headers.get("idempotency-key") ?? "";
      const nonce = request.headers.get("x-storyos-anti-forgery");
      const input = (JSON.parse(body) as { [input: string]: { correlation_id?: string } })[
        kind === KINDS.Acceptance ? "accept_proposal_input" : "reject_proposal_operations_input"];
      if (!nonces.has(key) || nonce !== nonces.get(key)) return refuse(request, ` with no Challenge of its key ${key}`);
      sent.push("command");
      commands.push(JSON.stringify({ key, nonce, body }));
      correlation = input?.correlation_id ?? "";
      const item = queue.command.shift()!;
      status = item in PROBLEMS ? PROBLEMS[item as keyof typeof PROBLEMS][0]
        : item in SERVER_ANSWERS ? SERVER_ANSWERS[item as keyof typeof SERVER_ANSWERS][0] : 200;
      const problem = failed(item);
      if (problem !== undefined) return problem;
      const answer = await kind.answer(body, key, workspace);
      // The effects of the Server, with the same kind in `receipt.result`.
      const effect = (value: { kind: string; reason?: string }) => ({ ...answer, effect: value,
        receipt: { ...answer.receipt, result: value.kind } });
      const bodies: Record<string, unknown> = { ok: answer, mismatch: { ...answer, correlation_id: id(99) },
        // The applied Receipt has the Revision and the Commit of the effect (decision-answer-fixture.ts).
        "ok applied": item === "ok applied"
          ? await acceptanceAnswer(body, key, workspace, PROPOSAL, acceptanceFixture.effect) : undefined,
        "ok invalid": effect({ kind: "invalid", reason: "invalid_validation" }),
        "ok conflicted": effect({ kind: "conflicted", reason: "changed_head" }),
        "ok refused": effect({ kind: "refused", reason: "operation_not_pending" }),
        "other schema": { ...answer, schema_id: "storyos.command.other.response.v1", receipt: undefined },
        "no receipt": { ...answer, receipt: undefined },
        "no project scope": { ...answer, receipt: { ...answer.receipt, project_scope: undefined } },
        "no effect or result": { ...answer, effect: undefined, receipt: { ...answer.receipt, result: undefined } },
        "no result": { ...answer, receipt: { ...answer.receipt, result: undefined } },
        "no effect": { ...answer, effect: undefined },
        "empty result": { ...answer, effect: { ...answer.effect, kind: "" }, receipt: { ...answer.receipt, result: "" } },
        "empty effect": { ...answer, effect: {}, receipt: { ...answer.receipt, result: undefined } },
        "number effect": { ...answer, effect: 5, receipt: { ...answer.receipt, result: undefined } },
        "number result": { ...answer, effect: { ...answer.effect, kind: 1 }, receipt: { ...answer.receipt, result: 1 } } };
      answered.push(bodies[item]);
      return jsonResponse(bodies[item]);
    }
    if (method === "GET" && path === `${project}/proposals/${PROPOSAL}`) {
      sent.push("read");
      const scope = workspace.partition.project_scope;
      return jsonResponse({ ...proposalFixture, project_scope: scope, proposal: { ...proposalFixture.proposal,
        proposal_id: PROPOSAL, latest_acceptance_refusal: step.refusal !== true ? { kind: "absent" } : {
          kind: "present", refusal_id: id(13), correlation_id: correlation,
          ...status === 409 ? { reason: "stale_writer", boundary: "writer_session" }
            : { reason: "invalid_challenge", boundary: "challenge" }, command_schema: "storyos.command.accept-proposal.request.v1",
          refusal_profile_revision: "storyos.acceptance-refusal.fixed-fields.v1",
          client_contract_revision: workspace.partition.client_contract_revision,
          security_policy_revision: workspace.partition.security_policy_revision,
          limit_profile_revision: workspace.partition.limit_profile_revision,
          challenge_rate_policy_revision: "storyos.project-command-challenge-rate.fixed-window.v1",
          recorded_at: "2026-12-09T08:00:00.000Z" } } });
    }
    return refuse(request, "");
  };
  // A request whose body the fake cannot read also goes to `unexpected`. Only a planned rejection and the refusal of
  // an unexpected request reject with no new record.
  const fetchImpl = nativeFetch(async (request) => {
    try { return await serve(request); } catch (error) {
      // A planned rejection can be a revoked Proxy: the test of identity comes first.
      if (error === rejected) throw error;
      if (error instanceof Error && error.message.startsWith("Unexpected request:")) throw error;
      unexpected.push(`unreadable request: ${error instanceof Error ? error.message : String(error)}`);
      throw error;
    }
  });
  return { fetchImpl, sent, commands, answered, unexpected, rejected: () => rejected, challengeKeys, hooks,
    /** Gives the answers of the next step, a call of `kind`. */
    script(next: Step, kind: Kind) {
      step = next;
      route = kind.route;
      queue.challenge = [...next.challenge ?? ["ok"]];
      queue.command = [...next.command ?? []];
    },
    left: () => [...queue.challenge.filter((item, index) => index > 0 || item !== "ok"), ...queue.command] };
}

type Attempt = { journal_submission_group_id: string; attempt_ordinal: number;
  outcome: { kind: string; evidence?: string } };
type Problem = { kind: string; status: number; code: string; responseBody: string };

/**
 * The decisions of the Journal in their order, as text: the kind (`own` or `other`), the settlement of the group, the
 * delivery of the group, the flight, and the outcome of each attempt.
 */
async function stored(workspace: EditorReadyState, kind: Kind): Promise<string[]> {
  const journal = await readAcceptanceJournal(workspace);
  const transaction = workspace.database.transaction(["metadata", "transport_attempts"], "readonly");
  const [metadata, attempts] = await Promise.all([
    requestResult(transaction.objectStore("metadata").getAll()) as Promise<DecisionFlight[]>,
    requestResult(transaction.objectStore("transport_attempts").getAll()) as Promise<Attempt[]>]);
  const flights = metadata.filter((row) => typeof row.journal_submission_group_id === "string");
  const problemText = (problem: Problem) => {
    const known = problem.responseBody === SERVER_ANSWERS["409 binding"][1]("Acceptance") || Object.values(PROBLEMS).some(([status, code]) => status === problem.status
      && ["Acceptance", "Rejection"].some((word) => problem.responseBody === problemBody(code, word)));
    const extra = Object.keys(problem).filter((key) => !["kind", "status", "code", "responseBody", "message"]
      .includes(key));
    return [problem.status, problem.code, known ? "" : "other body", ...extra].filter(Boolean).join(" ");
  };
  return [...journal.groups].sort((left, right) =>
    (left.covered_sequence_range as { first: number }).first - (right.covered_sequence_range as { first: number }).first)
    .map((group) => {
      const groupId = group.journal_submission_group_id;
      const settlement = group.settlement as { kind: string; problem?: Problem };
      const delivery = group.acceptance_delivery as string | Problem;
      const flight = flights.find((item) => item.journal_submission_group_id === groupId);
      // Only the stored form of b277a50e has a `problem` (#2186 rule 4).
      const problem = (flight as { problem?: Omit<Problem, "kind"> } | undefined)?.problem;
      if (problem !== undefined) expect(delivery).toEqual({ kind: "known_problem", ...problem });
      const outcomes = attempts.filter((attempt) => attempt.journal_submission_group_id === groupId)
        .sort((left, right) => left.attempt_ordinal - right.attempt_ordinal)
        .map((attempt) => attempt.outcome.evidence ?? attempt.outcome.kind);
      return [group.command_kind === kind.command ? "own" : "other", settlement.kind,
        settlement.problem === undefined ? "" : problemText(settlement.problem),
        `delivery ${typeof delivery === "string" ? delivery : `known_problem ${problemText(delivery)}`}`,
        flight === undefined ? "no flight" : `flight ${flight.settlement}${flight.nonce === undefined ? "" : " nonce"}`
          + `${problem === undefined ? "" : " problem"}`,
        ...outcomes.length === 0 ? [] : [`attempts ${outcomes.join(", ")}`]].filter(Boolean).join(" | ");
    });
}

/**
 * Timers that record the delay of each timer. A timer fires at once, apart from `hold`: then the timer waits, and
 * `onSet` runs after it is set.
 */
function fakeTimers(hold = false) {
  const delays: number[] = [];
  const cleared: TimerHandle[] = [];
  let count = 0;
  const timers = { delays, cleared, onSet: undefined as (() => void) | undefined,
    setTimeoutImpl: (callback: () => void, timeout: number): TimerHandle => {
      delays.push(timeout);
      count += 1;
      if (hold) queueMicrotask(() => timers.onSet?.());
      else queueMicrotask(callback);
      return count;
    },
    clearTimeoutImpl: (timer: TimerHandle) => { cleared.push(timer); } };
  return timers;
}

function run(kind: Kind, workspace: EditorReadyState, fetchImpl: typeof fetch, step: Step,
  admission?: ChallengeAdmissionWait) {
  // A variable and not a literal: the options of 903656bb have no `wait` (#2188).
  const base = { baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace, proposalId: PROPOSAL,
    ...admission === undefined ? {} : { wait: { admission } } };
  if (step.call === "retry") return kind.retry(base);
  return kind.call({ ...base, operationId: step.operation === "other" ? OTHER_OPERATION : OPERATION,
    proposalRevisionId: REVISION, target: step.value === "other" ? OTHER_VALUE : kind.target(workspace) });
}

/** An expectation for the two kinds, or one for each kind. `{W}` is the word of the kind, `{unresolved}` its message. */
type Both = string | Record<Name, string>;
/**
 * One cell of the table: the stored state of the decision (made by the `setup` steps), the call, and the answers. A
 * cell with `only` cannot occur for the other kind. `change` names the change of #2180 that the cell proves.
 */
/**
 * `same`: the call throws the last value that the `fetch` threw, the same value and not a copy.
 */
/** `fresh`: the command of the call has a key, a nonce, and a correlation ID that no earlier command had (#2183). */
/** `resend`: each command of the cell and of its setup has the same key, nonce, and body (#2186 rule 2). */
/**
 * `timers`: the delay of each timer of the wait of the call (#2188). `cancel`: the display cancels the wait while its
 * timer waits (`timer`) or while the first Challenge request is open (`open`).
 */
type Cell = Step & { state: string; setup?: Step[]; only?: Name; change?: number; same?: true;
  fresh?: true; resend?: true; timers?: number[]; cancel?: "timer" | "open";
  sent: Both; result: Both; stored: (Both)[] };

const SENT = "challenge, command";
const SETTLED = "own | settled | delivery frozen | no flight | attempts response_observed";
const PROBLEM = (status: string, attempts = "response_observed", delivery = "frozen") =>
  `own | pre_admission_problem | ${status} | delivery ${delivery} | no flight | attempts ${attempts}`;
const REFUSED = "own | refused | delivery frozen | no flight | attempts response_observed";
const HTTP = (status: number) => `throws StoryOS command failed with HTTP ${status}`;
const FROZEN_NONCE = "own | unsettled | delivery frozen | flight frozen nonce | attempts response_unreadable";
const UNKNOWN = "own | unsettled | delivery delivery_unknown | flight delivery_unknown nonce";
/** An HTTP error answer with no proof leaves the flight `delivery_unknown` (#2186 rule 1). */
const UNPROVEN = (attempts = "response_observed") => `${UNKNOWN} | attempts ${attempts}`;
const NO_NONCE = "own | unsettled | delivery frozen | flight frozen";
const CANCELLED = "throws The wait of the decision was cancelled";
const MISMATCH = "throws {W} acknowledgement does not match the frozen command";
/** The requests when an Acceptance reads the Proposal after an HTTP 409 or 422 answer, for a recorded refusal. */
const ACCEPTANCE_READS = { Acceptance: `${SENT}, read`, Rejection: SENT };
const typed = (answer: "401" | "403 site" | "409" | "409 binding" | "422", status: number, code: string, sent: Both): Cell => ({
  state: "none", command: [answer], sent, result: HTTP(status), stored: [PROBLEM(`${status} ${code}`)] });
const unproven = (answer: "403" | "409 other" | "429" | "503" | keyof typeof SERVER_ANSWERS, status: number,
  sent: Both): Cell => ({ state: "none", command: [answer], sent, result: HTTP(status), stored: [UNPROVEN()] });
/** The state after an HTTP error answer with no proof (#2186): a flight `delivery_unknown` with one answered attempt. */
const NO_PROOF = { state: "error with no proof", setup: [{ command: ["403"] }] as Step[] };
const SETTLED_AFTER = (attempts: string) => `own | settled | delivery delivery_unknown | no flight | attempts ${attempts}`;

/** The earlier records of the decision for the cells of #2183 rule 1: the state, its steps, and its stored text. */
const EARLIER: [string, Step[], Both[], Name?][] = [
  ["settled", [{ command: ["ok"] }], [SETTLED]],
  ["settled", [{ command: ["ok applied"] }], [SETTLED], "Acceptance"],
  ["settled", [{ command: ["ok invalid"] }], [SETTLED], "Acceptance"],
  ["settled", [{ command: ["ok conflicted"] }], [SETTLED]],
  ["settled", [{ command: ["ok refused"] }], [SETTLED]],
  ["refused", [{ command: ["422"], refusal: true }], [REFUSED], "Acceptance"],
  ["refused", [{ command: ["409"], refusal: true }], [REFUSED], "Acceptance"],
  ["pre_admission_problem", [{ command: ["401"] }], [PROBLEM("401 authentication_required")]],
  ["pre_admission_problem", [{ command: ["403 site"] }], [PROBLEM("403 request_site_refused")]],
  ["pre_admission_problem", [{ command: ["409"] }], [PROBLEM("409 acceptance_session_ineligible")], "Acceptance"],
  ["pre_admission_problem", [{ command: ["422"] }], [PROBLEM("422 challenge_invalid")]],
  ["two records", [{ command: ["422"] }, { command: ["ok refused"] }], [PROBLEM("422 challenge_invalid"), SETTLED]],
  ["two records", [{ command: ["ok refused"] }, { command: ["422"] }], [SETTLED, PROBLEM("422 challenge_invalid")]],
];

const CELLS: Cell[] = [
  { state: "none", command: ["ok"], sent: SENT, result: "returns", stored: [SETTLED] },
  { state: "none", command: ["mismatch"], sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  typed("401", 401, "authentication_required", SENT),
  typed("403 site", 403, "request_site_refused", SENT),
  { ...typed("409", 409, "acceptance_session_ineligible", ACCEPTANCE_READS), only: "Acceptance" },
  typed("422", 422, "challenge_invalid", ACCEPTANCE_READS),
  unproven("403", 403, SENT), unproven("409 other", 409, ACCEPTANCE_READS), unproven("429", 429, SENT),
  unproven("503", 503, SENT), unproven("400", 400, SENT), unproven("502 proxy", 502, SENT),
  { ...unproven("409 binding", 409, ACCEPTANCE_READS), only: "Rejection" },
  { ...typed("409 binding", 409, "idempotency_binding_conflict", ACCEPTANCE_READS), only: "Acceptance" },
  { state: "none", only: "Acceptance", command: ["lost", "409 binding"], sent: `${SENT}, command, read`, result: HTTP(409),
    stored: [PROBLEM("409 idempotency_binding_conflict", "connection_lost, response_observed")] },
  { state: "none", command: ["429 wait"], sent: SENT, result: HTTP(429), change: 5, stored: [UNPROVEN()] },
  { state: "none", only: "Acceptance", command: ["422"], refusal: true, sent: `${SENT}, read`, result: HTTP(422),
    stored: ["own | refused | delivery frozen | no flight | attempts response_observed"] },
  { state: "none", only: "Acceptance", command: ["409"], refusal: true, sent: `${SENT}, read`, result: HTTP(409),
    stored: ["own | refused | delivery frozen | no flight | attempts response_observed"] },
  // #2186 rule 5: a typed problem on an attempt after the first proves nothing.
  { state: "none", command: ["lost", "401"], sent: `${SENT}, command`, result: HTTP(401),
    stored: [UNPROVEN("connection_lost, response_observed")] },
  { state: "none", command: ["lost", "403 site"], sent: `${SENT}, command`, result: HTTP(403),
    stored: [UNPROVEN("connection_lost, response_observed")] },
  { state: "none", only: "Acceptance", command: ["lost", "409"], sent: `${SENT}, command, read`, result: HTTP(409),
    stored: [UNPROVEN("connection_lost, response_observed")] },
  { state: "none", command: ["lost", "422"], sent: { Acceptance: `${SENT}, command, read`, Rejection: `${SENT}, command` },
    result: HTTP(422), stored: [PROBLEM("422 challenge_invalid", "connection_lost, response_observed")] },
  { state: "none", only: "Acceptance", command: ["lost", "422"], refusal: true, sent: `${SENT}, command, read`,
    result: HTTP(422), stored: ["own | refused | delivery frozen | no flight | attempts connection_lost, response_observed"] },
  { state: "none", command: ["lost", "ok"], sent: `${SENT}, command`, result: "returns",
    stored: ["own | settled | delivery frozen | no flight | attempts connection_lost, response_observed"] },
  { state: "none", command: ["lost", "lost"], sent: `${SENT}, command`, result: "throws Connection lost",
    stored: [`${UNKNOWN} | attempts connection_lost, connection_lost`] },
  { state: "none", command: ["lost", "mismatch"], sent: `${SENT}, command`, result: MISMATCH,
    stored: ["own | unsettled | delivery frozen | flight frozen nonce | attempts connection_lost, response_unreadable"] },
  { state: "none", command: ["not json", "ok"], sent: `${SENT}, command`, result: "returns",
    stored: ["own | settled | delivery frozen | no flight | attempts response_unreadable, response_observed"] },
  { state: "none", command: ["not json", "not json"], sent: `${SENT}, command`,
    result: "throws StoryOS command returned invalid JSON",
    stored: [`${UNKNOWN} | attempts response_unreadable, response_unreadable`] },
  { state: "none", command: ["error", "ok"], change: 3, sent: `${SENT}, command`, result: "returns",
    stored: ["own | settled | delivery frozen | no flight | attempts connection_lost, response_observed"] },
  { state: "none", command: ["error", "error"], change: 3, sent: `${SENT}, command`, result: "throws Request failed",
    stored: [`${UNKNOWN} | attempts connection_lost, connection_lost`] },
  { state: "none", challenge: ["429", "ok"], command: ["ok"], sent: `challenge, ${SENT}`, result: "returns",
    timers: [1000], stored: [SETTLED] },
  { state: "none", challenge: ["lost"], sent: "challenge", result: "throws Connection lost", stored: [NO_NONCE] },
  { state: "none", call: "retry", sent: "", result: "throws {W} recovery is not available", stored: [] },

  // #2183 rule 1: with no flight, a first call is a new attempt (a new key, correlation ID, and Challenge) for each
  // settlement of each earlier record of the decision, also with another value. A retry finds no flight: the cell of
  // `main` for one settled record here, and the test of two seeded records below (criterion 3).
  ...EARLIER.flatMap(([state, setup, before, only], index): Cell[] => ([
    { state, setup, fresh: true, command: ["ok"], sent: SENT, result: "returns", stored: [...before, SETTLED] },
    { state, setup, fresh: true, value: "other", command: ["ok"], sent: SENT, result: "returns",
      stored: [...before, SETTLED] },
    ...index === 0 ? [{ state, setup, call: "retry" as const, challenge: [], sent: "",
      result: "throws {W} recovery is not available", stored: before }] : [],
  ] satisfies Cell[]).map((cell): Cell => only === undefined ? cell : { ...cell, only })),
  { state: "other kind settled", setup: [{ kind: "other", command: ["ok"] }], change: 2, command: ["ok"], sent: SENT,
    result: "returns", stored: [SETTLED.replace("own", "other"), SETTLED] },

  { state: "frozen", setup: [{ challenge: ["lost"] }], command: ["ok"], sent: SENT, result: "returns",
    stored: [SETTLED] },
  { state: "frozen", setup: [{ challenge: ["lost"] }], call: "retry", command: ["ok"], sent: SENT, result: "returns",
    stored: [SETTLED] },
  { state: "frozen", setup: [{ challenge: ["lost"] }], call: "retry", challenge: ["429", "ok"], command: ["ok"],
    sent: `challenge, ${SENT}`, result: "returns", timers: [1000], stored: [SETTLED] },
  // #2188: a 429 of the Challenge only delays the decision, for a first call and for a retry of a stored state.
  ...([{ state: "none" }, { state: "frozen", setup: [{ challenge: ["lost"] }], call: "retry" }] satisfies
    Pick<Cell, "state" | "setup" | "call">[]).flatMap((start): Cell[] => [
      ...(["429 limit 1", "429 limit 5", "429 limit 60", "429 header 0", "429 header 61", "429 header abc"] as const)
        .map((answer): Cell => ({ ...start, challenge: [answer, "ok"], command: ["ok"], sent: `challenge, ${SENT}`,
          result: "returns", timers: [answer.startsWith("429 limit") ? Number(answer.slice(10)) * 1000 : 1000],
          stored: [SETTLED] })),
      { ...start, challenge: ["429 limit 5", "429 limit 5", "ok"], command: ["ok"], sent: `challenge, challenge, ${SENT}`,
        result: "returns", timers: [5000, 5000], stored: [SETTLED] },
      { ...start, challenge: ["429 limit 5", "429 limit 5", "429 limit 5", "ok"], command: ["ok"],
        sent: `challenge, challenge, challenge, ${SENT}`, result: "returns", timers: [5000, 5000, 5000],
        stored: [SETTLED] },
      { ...start, challenge: ["429 limit 5", "lost"], sent: "challenge, challenge", result: "throws Connection lost",
        timers: [5000], stored: [NO_NONCE] },
      { ...start, challenge: ["429 limit 5"], cancel: "timer", sent: "challenge", result: CANCELLED, timers: [5000],
        stored: [NO_NONCE] },
      { ...start, challenge: ["429 limit 5"], cancel: "open", sent: "challenge", result: CANCELLED,
        stored: [NO_NONCE] },
      { ...start, challenge: ["ok"], cancel: "open", command: ["ok"], sent: SENT, result: "returns",
        stored: [SETTLED] },
      // Rule 5: a rejection of the `fetch` of the Challenge request goes to the caller at once and unchanged, also
      // the error of an earlier HTTP 429 answer, first and after a wait.
      ...([["saved 429", HTTP(429)], ["revoked", "throws a value that cannot be read"]] as const)
        .flatMap(([answer, result]): Cell[] => [
          { ...start, challenge: [answer], same: true, sent: "challenge", result, stored: [NO_NONCE] },
          { ...start, challenge: ["429 limit 5", answer], same: true, sent: "challenge, challenge", result,
            timers: [5000], stored: [NO_NONCE] }]),
    ]),
  { state: "frozen with a nonce", setup: [{ command: ["mismatch"] }], command: ["ok"], sent: "command",
    result: "returns",
    stored: ["own | settled | delivery frozen | no flight | attempts response_unreadable, response_observed"] },
  { state: "frozen with a nonce", setup: [{ command: ["mismatch"] }], call: "retry", challenge: [], command: ["ok"],
    sent: "command", result: "returns",
    stored: ["own | settled | delivery frozen | no flight | attempts response_unreadable, response_observed"] },
  // #2183 rule 2: 422 `challenge_invalid` settles the attempt on each attempt.
  { state: "frozen with a nonce", setup: [{ command: ["mismatch"] }], call: "retry", challenge: [], command: ["422"],
    sent: { Acceptance: "command, read", Rejection: "command" }, result: HTTP(422),
    stored: [PROBLEM("422 challenge_invalid", "response_unreadable, response_observed")] },
  { state: "delivery_unknown", setup: [{ command: ["lost", "lost"] }], call: "retry", challenge: [], command: ["422"],
    sent: { Acceptance: "command, read", Rejection: "command" }, result: HTTP(422),
    stored: [PROBLEM("422 challenge_invalid", "connection_lost, connection_lost, response_observed",
      "delivery_unknown")] },
  { state: "delivery_unknown", setup: [{ command: ["lost", "lost"] }], call: "retry", challenge: [], command: ["ok"],
    sent: "command", result: "returns", stored: ["own | settled | delivery delivery_unknown | no flight | attempts "
      + "connection_lost, connection_lost, response_observed"] },
  { state: "delivery_unknown", setup: [{ command: ["lost", "lost"] }], call: "retry", challenge: [],
    command: ["lost", "lost"], sent: "command, command", result: "throws Connection lost",
    stored: [`${UNKNOWN} | attempts connection_lost, connection_lost, connection_lost, connection_lost`] },
  // #2186 rule 2: a later call for the flight sends the stored command again, and its answer follows the present rules.
  { ...NO_PROOF, call: "retry", challenge: [], command: ["ok"], resend: true, sent: "command", result: "returns",
    stored: [SETTLED_AFTER("response_observed, response_observed")] },
  { ...NO_PROOF, challenge: [], command: ["ok"], resend: true, sent: "command", result: "returns",
    stored: [SETTLED_AFTER("response_observed, response_observed")] },
  { ...NO_PROOF, value: "other", challenge: [], change: 6, sent: "", result: "throws {unresolved}",
    stored: [UNPROVEN()] },
  { ...NO_PROOF, only: "Rejection", call: "retry", challenge: [], command: ["409 binding"], resend: true,
    sent: "command", result: HTTP(409), stored: [UNPROVEN("response_observed, response_observed")] },
  { ...NO_PROOF, only: "Acceptance", call: "retry", challenge: [], command: ["409 binding"], resend: true,
    sent: "command, read", result: HTTP(409), stored: ["own | pre_admission_problem | 409 idempotency_binding_conflict"
      + " | delivery delivery_unknown | no flight | attempts response_observed, response_observed"] },
  { ...NO_PROOF, only: "Rejection", setup: [...NO_PROOF.setup, { call: "retry", challenge: [], command: ["409 binding"] }], call: "retry",
    challenge: [], command: ["ok"], resend: true, sent: "command", result: "returns",
    stored: [SETTLED_AFTER("response_observed, response_observed, response_observed")] },
  { ...NO_PROOF, call: "retry", challenge: [], command: ["lost", "lost"], resend: true, sent: "command, command",
    result: "throws Connection lost", stored: [UNPROVEN("response_observed, connection_lost, connection_lost")] },
  { ...NO_PROOF, call: "retry", challenge: [], command: ["422"], resend: true,
    sent: { Acceptance: "command, read", Rejection: "command" }, result: HTTP(422),
    stored: [PROBLEM("422 challenge_invalid", "response_observed, response_observed", "delivery_unknown")] },
  { ...NO_PROOF, call: "retry", challenge: [], command: ["403"], resend: true, sent: "command", result: HTTP(403),
    stored: [UNPROVEN("response_observed, response_observed")] },
  { ...NO_PROOF, only: "Acceptance", call: "retry", challenge: [], command: ["422"], refusal: true, resend: true,
    sent: "command, read", result: HTTP(422),
    stored: ["own | refused | delivery delivery_unknown | no flight | attempts response_observed, response_observed"] },
  { state: "other decision unsettled", setup: [{ kind: "other", command: ["mismatch"] }], challenge: [], change: 2,
    sent: "", result: "throws A prior Acceptance decision is unresolved",
    stored: [FROZEN_NONCE.replace("own", "other")] },
  { state: "other decision unsettled", setup: [{ command: ["mismatch"] }], operation: "other", challenge: [], sent: "",
    result: "throws A prior Acceptance decision is unresolved", stored: [FROZEN_NONCE] },
  { state: "other decision unsettled", setup: [{ kind: "other", command: ["mismatch"] }], call: "retry", challenge: [],
    sent: "", result: "throws {W} recovery is not available", stored: [FROZEN_NONCE.replace("own", "other")] },
  // The cells of review round 1.
  { state: "none", command: ["other schema"], sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  { state: "none", command: ["string", "string"], change: 9, sent: `${SENT}, command`,
    result: "throws value [object String] offline", stored: [`${UNKNOWN} | attempts connection_lost, connection_lost`] },
  { state: "none", command: ["null"], change: 10, sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  { state: "none", command: ["no receipt"], change: 10, sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  { state: "none", command: ["no project scope"], change: 10, sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  { state: "none", command: ["no effect or result"], change: 10, sent: SENT, result: MISMATCH,
    stored: [FROZEN_NONCE] },
  { state: "none", command: ["no result"], change: 10, sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  { state: "none", command: ["no effect"], change: 10, sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  { state: "none", command: ["empty result"], change: 10, sent: SENT, result: "returns", stored: [SETTLED] },
  { state: "none", command: ["empty effect"], change: 10, sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  { state: "none", command: ["other realm", "other realm"], change: 9, same: true, sent: `${SENT}, command`,
    result: "throws value [object Error] Error: offline",
    stored: [`${UNKNOWN} | attempts connection_lost, connection_lost`] },
  { state: "none", command: ["number effect"], change: 10, sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  { state: "none", command: ["number result"], change: 10, sent: SENT, result: MISMATCH, stored: [FROZEN_NONCE] },
  // The cells of round 3: a rejection of the `fetch` is an unknown delivery, and the flow reads nothing of the value.
  { state: "none", command: ["saved 503", "ok"], change: 3, sent: `${SENT}, command`, result: "returns",
    stored: ["own | settled | delivery frozen | no flight | attempts connection_lost, response_observed"] },
  { state: "none", command: ["saved 503", "saved 503"], change: 3, same: true, sent: `${SENT}, command`,
    result: HTTP(503), stored: [`${UNKNOWN} | attempts connection_lost, connection_lost`] },
  { state: "none", command: ["lost", "revoked"], change: 9, same: true, sent: `${SENT}, command`,
    result: "throws a value that cannot be read", stored: [`${UNKNOWN} | attempts connection_lost, connection_lost`] },
  { state: "none", command: ["unreadable body", "ok"], sent: `${SENT}, command`, result: "returns",
    stored: ["own | settled | delivery frozen | no flight | attempts connection_lost, response_observed"] },
];

const answers = (step: Step) => [step.call ?? "first call", step.value === "other" ? "other value" : "",
  step.operation === "other" ? "other Operation" : "", ...step.challenge?.length === 0 ? []
    : [`Challenge ${(step.challenge ?? ["ok"]).join(", ")}`], ...step.command === undefined ? []
    : [`command ${step.command.join(", ")}${step.refusal === true ? " with a recorded refusal" : ""}`]]
  .filter(Boolean).join(", ");
const cancelled = (cell: Cell) => cell.cancel === undefined ? ""
  : `, a cancel while ${cell.cancel === "timer" ? "the timer waits" : "the Challenge request is open"}`;

for (const cell of CELLS) {
  for (const name of cell.only === undefined ? ["Acceptance", "Rejection"] as const : [cell.only]) {
    const title = `${name}, stored ${cell.state}${cell.setup === undefined ? "" : ` (${cell.setup.map((step) =>
      `${step.kind === "other" ? OTHER[name] : name} ${answers(step)}`).join("; ")})`}: ${answers(cell)}${cancelled(cell)}`
      + `${cell.change === undefined ? "" : ` [change ${cell.change}]`}`;
    it(title, async () => {
      const test = await openJournalAppendTestWorkspace();
      try {
        const { workspace } = test;
        const kind = KINDS[name];
        const server = fakeServer(workspace);
        for (const step of cell.setup ?? []) {
          const stepKind = KINDS[step.kind === "other" ? OTHER[name] : name];
          server.script(step, stepKind);
          await run(stepKind, workspace, server.fetchImpl, step).catch(() => undefined);
          expect(server.left()).toEqual([]);
        }
        const from = server.sent.length;
        const commandsFrom = server.commands.length;
        const keysFrom = server.challengeKeys.length;
        server.script(cell, kind);
        const timers = fakeTimers(cell.cancel === "timer");
        const admission = createChallengeAdmissionWait(timers);
        timers.onSet = () => admission.cancel();
        if (cell.cancel === "open") server.hooks.challenge = () => admission.cancel();
        let returned: unknown;
        let caught: unknown;
        const result = await run(kind, workspace, server.fetchImpl, cell, admission)
          .then((value) => {
          returned = value;
          return "returns";
        }, (error: unknown) => {
          caught = error;
          return thrown(error);
        });
        if (cell.same) expect(caught === server.rejected()).toBe(true);
        const both = (value: Both) => (typeof value === "string" ? value : value[name])
          .replaceAll("{W}", name).replaceAll("{unresolved}", kind.unresolved);
        expect({ sent: server.sent.slice(from).join(", "), result, stored: await stored(workspace, kind),
          left: server.left(), unexpected: server.unexpected, timers: timers.delays, cleared: timers.cleared.length,
          challengeKeys: new Set(server.challengeKeys.slice(keysFrom)).size })
          .toEqual({ sent: both(cell.sent), result: both(cell.result), stored: cell.stored.map(both), left: [],
            unexpected: [], timers: cell.timers ?? [], cleared: cell.cancel === "timer" ? 1 : 0,
            challengeKeys: server.challengeKeys.length > keysFrom ? 1 : 0 });
        // A call that returns gives the last answer that the Server sent: the answer to this call, or the stored
        // answer of the settled decision that it replays.
        if (result === "returns") {
          expect(server.answered.at(-1)).toBeDefined();
          expect(returned).toEqual(server.answered.at(-1));
        }
        expect(new Set(server.commands.slice(commandsFrom)).size).toBeLessThanOrEqual(1);
        if (cell.resend) {
          expect({ sent: server.commands.length > commandsFrom, commands: new Set(server.commands).size })
            .toEqual({ sent: true, commands: 1 });
        }
        if (cell.fresh) {
          const identity = (command: string) => {
            const { key, nonce, body } = JSON.parse(command) as { key: string; nonce: string; body: string };
            const input = Object.values(JSON.parse(body) as Record<string, { correlation_id?: string }>)
              .find((value) => typeof value === "object");
            return [key, nonce, input?.correlation_id];
          };
          const earlier = server.commands.slice(0, commandsFrom).flatMap(identity);
          const [now] = server.commands.slice(commandsFrom).map(identity);
          expect(now?.filter((value) => value === undefined || earlier.includes(value))).toEqual([]);
        }
      } finally {
        await test.close();
      }
    });
  }
}

it.each(["Acceptance", "Rejection"] as const)("reads the flight of a %s retry inside the lock of the decision "
  + "[change 1]", async (name) => {
  const test = await openJournalAppendTestWorkspace();
  try {
    const { workspace } = test;
    const kind = KINDS[name];
    const server = fakeServer(workspace);
    server.script({ command: ["lost", "lost"] }, kind);
    await run(kind, workspace, server.fetchImpl, {}).catch(() => undefined);
    const prefix = `${name === "Acceptance" ? "acceptance" : "rejection"}:${workspace.partition.journal_partition_id}:`;
    const [flight] = await requestResult(workspace.database.transaction("metadata", "readonly")
      .objectStore("metadata").getAll(IDBKeyRange.bound(prefix, `${prefix}\uffff`))) as DecisionFlight[];
    // Another tab holds the lock of the decision and settles the decision before it gives the lock back.
    const lock = `storyos-decision:${workspace.partition.journal_partition_id}:${PROPOSAL}`;
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let taken!: () => void;
    const holding = new Promise<void>((resolve) => { taken = resolve; });
    const other = navigator.locks.request(lock, async () => { taken(); await held; });
    await holding;
    const from = server.sent.length;
    server.script({ challenge: [] }, kind);
    let retry: Promise<string>;
    try {
      retry = run(kind, workspace, server.fetchImpl, { call: "retry" }).then(() => "returns",
        (error: unknown) => thrown(error));
      await expect.poll(async () => (await navigator.locks.query()).pending?.some((item) => item.name === lock))
        .toBe(true);
      await writeFlight(workspace.database, flight!, { kind: "settled",
        response: await kind.answer(JSON.stringify(flight!.request), flight!.idempotencyKey, workspace) } as never);
    } finally {
      // The next test uses the same lock name, so the lock goes back also after a failure.
      release();
      await other;
    }
    expect({ result: await retry, sent: server.sent.slice(from), unexpected: server.unexpected })
      .toEqual({ result: `throws ${name} recovery is not available`, sent: [], unexpected: [] });
  } finally {
    await test.close();
  }
});

const OLD_FORM: [string, boolean, Step, string, string, string][] = [
  ["retry, command ok", false, { call: "retry", challenge: [], command: ["ok"] }, "command", "returns",
    SETTLED_AFTER("response_observed, response_observed")],
  ["first call with the same values, command ok", false, { challenge: [], command: ["ok"] }, "command", "returns",
    SETTLED_AFTER("response_observed, response_observed")],
  ["first call with another value", false, { value: "other", challenge: [] }, "", "throws {unresolved}", UNPROVEN()],
  ["retry, command 403", false, { call: "retry", challenge: [], command: ["403"] }, "command", HTTP(403),
    UNPROVEN("response_observed, response_observed")],
  ["a stop between the two writes, retry, command ok", true, { call: "retry", challenge: [], command: ["ok"] },
    "command", "returns", SETTLED_AFTER("process_crashed, response_observed")],
];

for (const name of ["Acceptance", "Rejection"] as const) {
  it.each(OLD_FORM)(`${name}, the stored form \`known_problem\` of b277a50e (#2186 rule 4): %s`,
    async (_, stopped, step, sent, result, after) => {
      const test = await openJournalAppendTestWorkspace();
      try {
        const { workspace } = test;
        const kind = KINDS[name];
        const server = fakeServer(workspace);
        server.script({ command: ["403"] }, kind);
        await run(kind, workspace, server.fetchImpl, {}).catch(() => undefined);
        await writeKnownProblemOfB277a50e(workspace, { status: 403, code: "command_http_error",
          responseBody: problemBody("forbidden") }, stopped);
        const from = server.sent.length;
        server.script(step, kind);
        const value = await run(kind, workspace, server.fetchImpl, step).then(() => "returns",
          (error: unknown) => thrown(error));
        expect({ sent: server.sent.slice(from).join(", "), result: value, stored: await stored(workspace, kind),
          commands: new Set(server.commands).size, left: server.left(), unexpected: server.unexpected })
          .toEqual({ sent, result: result.replaceAll("{unresolved}", kind.unresolved), stored: [after], commands: 1,
            left: [], unexpected: [] });
      } finally {
        await test.close();
      }
    });
}

it.each([["Acceptance", "problem", "settled"], ["Acceptance", "settled", "problem"], ["Rejection", "problem", "refused"],
  ["Rejection", "refused", "problem"]] as const)("%s, two earlier records of the decision (%s, then %s) written in the "
  + "Journal: a retry finds no flight, throws, and sends nothing (criterion 3)", async (name, earlier, later) => {
  const test = await openJournalAppendTestWorkspace();
  try {
    const { workspace } = test;
    await decide(workspace, 0, PROPOSAL, earlier, name === "Rejection", 0);
    await decide(workspace, 1, PROPOSAL, later, name === "Rejection", 0);
    const server = fakeServer(workspace);
    server.script({ challenge: [] }, KINDS[name]);
    const result = await run(KINDS[name], workspace, server.fetchImpl, { call: "retry" }).then(() => "returns",
      (error: unknown) => thrown(error));
    expect({ result, records: (await readAcceptanceJournal(workspace)).records.length, sent: server.sent,
      unexpected: server.unexpected }).toEqual({ result: `throws ${name} recovery is not available`, records: 2,
      sent: [], unexpected: [] });
  } finally {
    await test.close();
  }
});

/** The flights of the Journal of `workspace`, without the other metadata rows. */
async function flights(workspace: EditorReadyState): Promise<DecisionFlight[]> {
  const rows = await requestResult(workspace.database.transaction("metadata", "readonly").objectStore("metadata")
    .getAll()) as DecisionFlight[];
  return rows.filter((row) => typeof row.journal_submission_group_id === "string");
}

it.each(["Acceptance", "Rejection"] as const)("%s: writes no record at a click when the read of the Journal refuses "
  + "the Journal (#2183 rule 8)", async (name) => {
  const test = await openJournalAppendTestWorkspace();
  try {
    const { workspace } = test;
    const kind = KINDS[name];
    const server = fakeServer(workspace);
    server.script({ command: ["ok"] }, kind);
    await run(kind, workspace, server.fetchImpl, {});
    // The coverage of the settled group names a record that the Journal does not have.
    const [group] = (await readAcceptanceJournal(workspace)).groups as Record<string, unknown>[];
    await requestResult(workspace.database.transaction("submission_groups", "readwrite")
      .objectStore("submission_groups").put({ ...group, ordered_coverage: [{
        ...(group!.ordered_coverage as object[])[0], intent_record_ref: id(98) }] }));
    const rows = async () => {
      const transaction = workspace.database.transaction(["intents", "submission_groups"], "readonly");
      return [(await requestResult(transaction.objectStore("intents").getAll())).length,
        (await requestResult(transaction.objectStore("submission_groups").getAll())).length,
        (await flights(workspace)).length];
    };
    const before = await rows();
    const from = server.sent.length;
    const result = await run(kind, workspace, server.fetchImpl, {}).then(() => "returns",
      (error: unknown) => thrown(error));
    expect({ result, rows: await rows(), sent: server.sent.slice(from), unexpected: server.unexpected })
      .toEqual({ result: "throws Acceptance Journal is corrupt", rows: before, sent: [], unexpected: [] });
  } finally {
    await test.close();
  }
});

/** The Proposal read with a recorded refusal of the command of `flight`, as the Server gives it. */
function refusedProposal(workspace: EditorReadyState, flight: DecisionFlight) {
  return { ...proposalFixture.proposal, proposal_id: PROPOSAL, latest_acceptance_refusal: { kind: "present",
    refusal_id: id(13), correlation_id: decisionInput(flight).correlation_id, reason: "invalid_challenge",
    boundary: "challenge", command_schema: "storyos.command.accept-proposal.request.v1",
    refusal_profile_revision: "storyos.acceptance-refusal.fixed-fields.v1",
    client_contract_revision: workspace.partition.client_contract_revision,
    security_policy_revision: workspace.partition.security_policy_revision,
    limit_profile_revision: workspace.partition.limit_profile_revision,
    challenge_rate_policy_revision: "storyos.project-command-challenge-rate.fixed-window.v1",
    recorded_at: "2026-12-09T08:00:00.000Z" } } as never;
}

it("keeps the settlement of a reconciliation that comes while the second send of the click waits, and a new click "
  + "makes a new attempt (#2183 rule 7)", async () => {
  const test = await openJournalAppendTestWorkspace();
  try {
    const { workspace } = test;
    const kind = KINDS.Acceptance;
    const server = fakeServer(workspace);
    // The test holds the second command send of the click until the reconciliation has settled the flight.
    let commands = 0;
    let started!: () => void;
    const sending = new Promise<void>((resolve) => { started = resolve; });
    let release!: () => void;
    const released = new Promise<void>((resolve) => { release = resolve; });
    const send = server.fetchImpl;
    const fetchImpl = function (this: unknown, input: RequestInfo | URL, init?: RequestInit) {
      if (this !== undefined) throw new TypeError("Illegal invocation");
      const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
      if (path.endsWith("/acceptances")) commands += 1;
      if (commands !== 2) return send(input, init);
      commands += 1;
      started();
      return released.then(() => send(input, init));
    };
    server.script({ command: ["lost", "lost"] }, kind);
    const click = run(kind, workspace, fetchImpl, {}).then(() => "returns", (error: unknown) => thrown(error));
    await sending;
    const [flight] = await flights(workspace);
    expect(await reconcileDisplayedAcceptance(workspace, refusedProposal(workspace, flight!),
      workspace.session.base_snapshot.authoritative_head_revision_id)).toBe("refused");
    release();
    const result = await click;
    const after = { flights: await flights(workspace), stored: await stored(workspace, kind) };
    const from = server.sent.length;
    server.script({ command: ["ok"] }, kind);
    const next = await run(kind, workspace, server.fetchImpl, {}).then(() => "returns",
      (error: unknown) => thrown(error));
    expect({ result, ...after, next, sent: server.sent.slice(from), unexpected: server.unexpected }).toEqual({
      result: "throws Connection lost", flights: [],
      stored: ["own | refused | delivery frozen | no flight | attempts connection_lost, connection_lost"],
      next: "returns", sent: ["challenge", "command"], unexpected: [] });
  } finally {
    await test.close();
  }
});

/** The first read of the flights of a Proposal gives its result only at `give`. `reading` tells that it has the result. */
function holdsFlightRead(target: IDBDatabase) {
  let read!: () => void;
  const reading = new Promise<void>((resolve) => { read = resolve; });
  let give!: () => void;
  const given = new Promise<void>((resolve) => { give = resolve; });
  let first = true;
  const database = new Proxy(target, { get(_target, property) {
    const value: unknown = Reflect.get(target, property);
    if (property !== "transaction") return typeof value === "function" ? value.bind(target) : value;
    return (stores: string | string[], mode?: IDBTransactionMode, options?: IDBTransactionOptions) => {
      const transaction = target.transaction(stores, mode, options);
      if (stores !== "metadata" || !first) return transaction;
      first = false;
      return { objectStore: () => ({ getAll: (range: IDBKeyRange) => {
        const request = transaction.objectStore("metadata").getAll(range);
        const held: { result?: unknown; error: null; onsuccess?: () => void } = { error: null };
        request.onsuccess = () => {
          held.result = request.result;
          read();
          void given.then(() => held.onsuccess?.());
        };
        return held;
      } }) };
    };
  } });
  return { database, reading, give: () => { give(); } };
}

it("sends nothing at a retry whose Acceptance the check of the page settles after the retry read it (#2562)", async () => {
  const test = await openJournalAppendTestWorkspace();
  try {
    const { workspace } = test;
    const kind = KINDS.Acceptance;
    const server = fakeServer(workspace);
    server.script({ command: ["lost", "lost"] }, kind);
    await run(kind, workspace, server.fetchImpl, {}).catch(() => undefined);
    const [flight] = await flights(workspace);
    const from = server.sent.length;
    const { database, reading, give } = holdsFlightRead(workspace.database);
    const retry = run(kind, { ...workspace, database }, server.fetchImpl, { call: "retry" }).then(() => "returns",
      (error: unknown) => thrown(error));
    await reading;
    expect(await reconcileDisplayedAcceptance(workspace, refusedProposal(workspace, flight!),
      workspace.session.base_snapshot.authoritative_head_revision_id)).toBe("refused");
    give();
    expect({ retry: await retry, sent: server.sent.slice(from), flights: await flights(workspace),
      stored: await stored(workspace, kind), unexpected: server.unexpected }).toEqual({
      retry: "throws A prior Acceptance decision is unresolved. Reload and inspect its result.", sent: [], flights: [],
      stored: ["own | refused | delivery delivery_unknown | no flight | attempts connection_lost, connection_lost"],
      unexpected: [] });
  } finally {
    await test.close();
  }
});

it("keeps the flight of a new Acceptance attempt when a late reconciliation of the earlier attempt writes its "
  + "refusal (#2183 rule 7)", async () => {
  const test = await openJournalAppendTestWorkspace();
  try {
    const { workspace } = test;
    const kind = KINDS.Acceptance;
    const server = fakeServer(workspace);
    server.script({ command: ["lost", "lost"] }, kind);
    await run(kind, workspace, server.fetchImpl, {}).catch(() => undefined);
    const [early] = await flights(workspace) as Extract<DecisionFlight, { command_kind: "acceptProposal" }>[];
    // The view reconciles the earlier attempt with a recorded refusal of its command. The test holds the result of
    // its read of the flight, and gives it after the next attempt.
    const { database, reading, give } = holdsFlightRead(workspace.database);
    const reconciled = reconcileDisplayedAcceptance({ ...workspace, database }, refusedProposal(workspace, early!),
      workspace.session.base_snapshot.authoritative_head_revision_id);
    await reading;
    // The retry settles the earlier attempt, and the next click is a new attempt with the same flight key.
    server.script({ challenge: [], command: ["ok"] }, kind);
    await run(kind, workspace, server.fetchImpl, { call: "retry" });
    server.script({ command: ["lost", "lost"] }, kind);
    await run(kind, workspace, server.fetchImpl, {}).catch(() => undefined);
    const [later] = await flights(workspace);
    give();
    await reconciled;
    const after = await flights(workspace);
    const from = server.sent.length;
    server.script({ challenge: [], command: ["ok"] }, kind);
    const retry = await run(kind, workspace, server.fetchImpl, { call: "retry" }).then(() => "returns",
      (error: unknown) => thrown(error));
    const settled = "own | settled | delivery delivery_unknown | no flight | attempts connection_lost, connection_lost, "
      + "response_observed";
    expect({ sameKey: later?.key === early?.key, newGroup: later?.journal_submission_group_id
      !== early?.journal_submission_group_id, after: after.map((flight) => flight.journal_submission_group_id),
    retry, sent: server.sent.slice(from), stored: await stored(workspace, kind), unexpected: server.unexpected })
      .toEqual({ sameKey: true, newGroup: true, after: [later?.journal_submission_group_id], retry: "returns",
        sent: ["command"], stored: [settled, settled], unexpected: [] });
  } finally {
    await test.close();
  }
});

it("rejects the promise of each first call and retry with the message of its kind when the browser has no lock "
  + "manager", async () => {
  const test = await openJournalAppendTestWorkspace();
  Object.defineProperty(navigator, "locks", { value: undefined, configurable: true });
  try {
    const server = fakeServer(test.workspace);
    const results = (["Acceptance", "Rejection"] as const).flatMap((name) => [{}, { call: "retry" as const }]
      .map((step) => {
        let promise: Promise<unknown>;
        try { promise = run(KINDS[name], test.workspace, server.fetchImpl, step); } catch { return `${name} throws`; }
        return promise.then(() => `${name} returns`, (error: unknown) =>
          `${name} rejects: ${error instanceof Error ? error.message : String(error)}`);
      }));
    expect({ results: await Promise.all(results), sent: server.sent, unexpected: server.unexpected }).toEqual({
      results: ["Acceptance", "Acceptance", "Rejection", "Rejection"].map((name) =>
        `${name} rejects: Protected ${name} transport lock is unavailable`), sent: [], unexpected: [] });
  } finally {
    Reflect.deleteProperty(navigator, "locks");
    await test.close();
  }
});

// Each row is a request that the Server or a native `fetch` refuses. A native `fetch` refuses the `native` rows before
// delivery: they reject, and the fake does not see them. Each other row rejects and goes to `unexpected` one time. No
// row issues a nonce or uses a planned answer.
const CHALLENGE_BODY = JSON.stringify({ idempotency_key: "018f0000-0000-7001-8000-000000000999" });
const JSON_POST = { method: "POST", headers: { "content-type": "application/json" } };
type Refusal = (fetchImpl: typeof fetch, urls: Record<string, string>) => Promise<unknown>;
const FAKE_REFUSALS: [string, true | undefined, Refusal][] = [
  ["a call with another `this`", true, (fetchImpl, urls) => fetchImpl.call({}, urls.read!)],
  ["an aborted signal", true, (fetchImpl, urls) => fetchImpl(urls.read!, { signal: AbortSignal.abort() })],
  ["a GET with a body", true, (fetchImpl, urls) => fetchImpl(urls.read!, { method: "GET", body: "{}" })],
  ["a Challenge with `application/json; charset`", undefined, (fetchImpl, urls) => fetchImpl(urls.challenge!,
    { method: "POST", headers: { "content-type": "application/json; charset" }, body: CHALLENGE_BODY })],
  ["a Challenge with `text/plain`", undefined, (fetchImpl, urls) => fetchImpl(urls.challenge!,
    { method: "POST", headers: { "content-type": "text/plain" }, body: CHALLENGE_BODY })],
  ["a Challenge whose body is not JSON", undefined, (fetchImpl, urls) => fetchImpl(urls.challenge!,
    { ...JSON_POST, body: "{" })],
  ["a command whose body is not JSON", undefined, (fetchImpl, urls) => fetchImpl(urls.acceptances!,
    { ...JSON_POST, body: "{" })],
  ["a POST of the list", undefined, (fetchImpl, urls) => fetchImpl(urls.list!, { method: "POST" })],
  ["a POST of the read", undefined, (fetchImpl, urls) => fetchImpl(urls.read!, { method: "POST" })],
  ["a command on the route that is not planned", undefined, (fetchImpl, urls) => fetchImpl(urls.rejections!,
    { ...JSON_POST, body: "{}" })],
  ["a command with no Challenge", undefined, (fetchImpl, urls) => fetchImpl(urls.acceptances!,
    { ...JSON_POST, body: "{}" })],
];

it.each(FAKE_REFUSALS)("the fake refuses each request that the Server or a native `fetch` refuses: %s",
  async (_, native, call) => {
    const test = await openJournalAppendTestWorkspace();
    try {
      const { workspace } = test;
      const server = fakeServer(workspace);
      server.script({ command: ["ok"] }, KINDS.Acceptance);
      const project = `${location.origin}/api/v1/projects/${workspace.partition.project_scope.project_id}`;
      const urls = { list: `${project}/chapters/${workspace.session.base_snapshot.chapter_id}/open-proposals`,
        read: `${project}/proposals/${PROPOSAL}`, challenge: `${project}/anti-forgery-challenges`,
        acceptances: `${project}/proposals/${PROPOSAL}/acceptances`,
        rejections: `${project}/proposals/${PROPOSAL}/rejections` };
      const fake = () => ({ sent: [...server.sent], commands: server.commands.length,
        answered: server.answered.length });
      const before = fake();
      const result = await Promise.resolve().then(() => call(server.fetchImpl, urls))
        .then(() => "returns", () => "rejects");
      expect({ result, unexpected: server.unexpected.length, fake: fake() })
        .toEqual({ result: "rejects", unexpected: native ? 0 : 1, fake: before });
    } finally {
      await test.close();
    }
  });
