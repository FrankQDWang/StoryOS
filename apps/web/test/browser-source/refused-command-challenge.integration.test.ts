import { describe, expect, it } from "vitest";

import {
  digestCreateChapter,
  digestCreateVolume,
  digestDeleteChapter,
  digestDeleteVolume,
  digestExportHumanReadableManuscript,
  digestRejectProposalOperations,
  digestSetCurrentChapter,
  digestUndoLatestAuthorAction,
  digestUpdateChapter,
  digestUpdateProject,
  digestUpdateVolume,
  digestWithdrawProposal,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { WithdrawProposalRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { readAcceptanceJournal } from "../../src/acceptance-journal.ts";
import { createChallengeAdmissionWait } from "../../src/challenge-admission-wait.ts";
import { createOwnedChapter } from "../../src/create-chapter.ts";
import { createOwnedVolume } from "../../src/create-volume.ts";
import { deleteOwnedChapter } from "../../src/delete-chapter.ts";
import { deleteOwnedVolume } from "../../src/delete-volume.ts";
import { requestOwnedHumanReadableExport } from "../../src/export-human-readable.ts";
import { rebuildPendingProjection } from "../../src/local-edit-journal.ts";
import { rejectDisplayedBlockProposal } from "../../src/proposal-decision-flow.ts";
import { renameOwnedProject } from "../../src/rename-project.ts";
import { setOwnedCurrentChapter } from "../../src/set-current-chapter.ts";
import { undoOwnedLatestAuthorAction } from "../../src/undo-latest-author-action.ts";
import { updateOwnedChapter } from "../../src/update-chapter.ts";
import { updateOwnedVolume } from "../../src/update-volume.ts";
import { withdrawDisplayedBlockProposal } from "../../src/withdraw-block-proposal.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { jsonResponse } from "./scenario.ts";

// After `422 challenge_invalid`, the next try of each command is a new flight (#1697).
const VOLUME = "018f0000-0000-7001-8000-000000169701";
const CHAPTER = "018f0000-0000-7001-8000-000000169702";
const SESSION = "018f0000-0000-7001-8000-000000169703";
const REVISION = "018f0000-0000-7001-8000-000000169704";
const PROPOSAL = "018f0000-0000-7001-8000-000000169705";
const PROPOSAL_REVISION = "018f0000-0000-7001-8000-000000169706";
const FIRST_NONCE = "a".repeat(64);
const SECOND_NONCE = "b".repeat(64);

const CATALOG_URL = new URL("../../../../generated/route-catalog/versioned-protocol-release-1-route-catalog.json",
  import.meta.url);
const { operations } = await (await fetch(CATALOG_URL)).json() as { operations: {
  operation_id: string; kind: string; method: string; path: string; schemas: { request: string } }[] };
/** The rows of the route catalog that are the Project command targets of the Server. */
const PROJECT_COMMANDS = operations.filter(({ kind, path }) =>
  kind === "command" && path.startsWith("/api/v1/projects/{project_id}"));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const CHALLENGE_ROUTE = /^\/api\/v1\/projects\/([^/]+)\/anti-forgery-challenges$/;

type Exchange = { step: "challenge" | "command"; key: number; nonce: string | null };
type Accepted = (request: unknown, idempotencyKey: string) => unknown;
type Digest = (request: never, cryptoImpl?: Crypto) => Promise<unknown>;
type Command = { send: () => Promise<unknown>; digest: Digest; read?: unknown; accepted?: Accepted;
  close?: () => Promise<void>;
  /** The module does not repeat a failed send by itself, so the next call of the author repeats it. */
  repeatsOnNextCall?: true;
  /** The result of a send whose Challenge the Server refused, of a module that gives a result and no error. */
  refused?: unknown };
type Answer = "challenge_invalid" | "unavailable" | "accepted";
/** The answer to the command number `sent` (from 1), which has the idempotency key number `key`. */
type Script = (sent: number, key: number) => Answer | Promise<Answer>;
type ChallengeRequest = { method: string; route_template: string; command_schema: string; idempotency_key: string;
  canonical_command_digest: { algorithm: string; profile: string; value_hex_lowercase: string } };

const refusesFirstKey: Script = (_sent, key) => (key === 1 ? "challenge_invalid" : "accepted");
const unavailableOnce: Script = (sent) => (sent === 1 ? "unavailable" : "accepted");
const problem = (code: string, status: number) => jsonResponse({ schema_id: "storyos.problem.v1", code,
  message: "The command is refused." }, status);
const routePattern = (template: string) => new RegExp(`^${template.replace(/\{[^}]+\}/g, "[^/]+")}$`);

/**
 * As the Server: a Challenge comes to the route of one Project and names a Project command target, its digest profile,
 * and a UUID v7 key. Each key of a Project has one nonce and one binding. A command must have a UUID correlation and
 * match the binding of its Challenge in the same Project.
 */
function fakeServer(command: Partial<Command>, script: Script) {
  const issued = new Map<string, { nonce: string; digest: string; challenge: ChallengeRequest }>();
  const sent: Exchange[] = [];
  const correlations: string[] = [];
  const accepted: unknown[] = [];
  let commands = 0;
  const scoped = (project: string | undefined, key: string) => `${project}\n${key}`;
  const number = (scopedKey: string) => [...issued.keys()].indexOf(scopedKey) + 1;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    if (method === "GET") return jsonResponse(command.read);
    const text = String(init?.body);
    if (path.endsWith("/anti-forgery-challenges")) {
      const project = CHALLENGE_ROUTE.exec(path)?.[1];
      if (method !== "POST" || project === undefined) return problem("not_found", 404);
      const challenge = JSON.parse(text) as ChallengeRequest;
      const key = challenge.idempotency_key;
      const target = PROJECT_COMMANDS.find((operation) => operation.method === challenge.method
        && operation.path === challenge.route_template && operation.schemas.request === challenge.command_schema);
      if (target === undefined) return problem("command_target_refused", 422);
      const { algorithm, profile, value_hex_lowercase: value } = challenge.canonical_command_digest;
      if (algorithm !== "sha256" || profile !== `storyos.command.${target.operation_id}.jcs.v1`
        || !/^[0-9a-f]{64}$/.test(value) || !UUID_V7.test(key)) return problem("invalid_request", 400);
      const digest = JSON.stringify(challenge.canonical_command_digest);
      const scopedKey = scoped(project, key);
      const known = issued.get(scopedKey)
        ?? { nonce: String.fromCharCode(97 + issued.size).repeat(64), digest, challenge };
      issued.set(scopedKey, known);
      sent.push({ step: "challenge", key: number(scopedKey), nonce: null });
      if (known.digest !== digest) return problem("idempotency_binding_conflict", 409);
      return jsonResponse({ nonce: known.nonce, expires_at: "2026-11-18T12:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    const headers = new Headers(init?.headers);
    const key = headers.get("idempotency-key") ?? "";
    const scopedKey = scoped(/^\/api\/v1\/projects\/([^/]+)/.exec(path)?.[1], key);
    const nonce = headers.get("x-storyos-anti-forgery");
    sent.push({ step: "command", key: number(scopedKey), nonce });
    const correlation = /"correlation_id":"([^"]+)"/.exec(text)?.[1] ?? "";
    correlations.push(correlation);
    if (!UUID.test(correlation)) return problem("invalid_request", 400);
    commands += 1;
    const answer = await script(commands, number(scopedKey));
    const request = JSON.parse(text) as { command_schema: string };
    const digest = JSON.stringify(await command.digest?.(request as never, crypto));
    const binding = issued.get(scopedKey);
    if (binding?.nonce !== nonce || binding?.digest !== digest || binding?.challenge.method !== method
      || !routePattern(binding.challenge.route_template).test(path)
      || binding.challenge.command_schema !== request.command_schema || answer === "challenge_invalid") {
      return problem("challenge_invalid", 422);
    }
    if (answer === "unavailable") return problem("project_store_unavailable", 503);
    const body = await (command.accepted?.(request, key) ?? { accepted_key: key });
    accepted.push(body);
    return jsonResponse(body);
  };
  return { sent, correlations, accepted, fetchImpl };
}

const connection = (projectId: string, fetchImpl: typeof fetch) => (
  { baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, projectId });

async function undoCommand(_projectId: string, fetchImpl: typeof fetch): Promise<Command> {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  const projection = await rebuildPendingProjection(workspace);
  return { close: test.close, digest: digestUndoLatestAuthorAction,
    read: { ...workspace.session, author_undo_frontier_sequence: "3" },
    accepted: () => ({ effect: { kind: "unavailable", reason: "no_frontier" } }),
    refused: { unchanged: true, earlierBase: false },
    send: () => undoOwnedLatestAuthorAction({ workspace, projection, baseUrl: location.origin, fetchImpl,
      cryptoImpl: crypto, isCurrent: () => true, challengeAdmission: createChallengeAdmissionWait(),
      onChallengeWait: () => {}, inOrder: (step) => step() }) };
}

async function withdrawCommand(_projectId: string, fetchImpl: typeof fetch): Promise<Command> {
  const test = await openJournalAppendTestWorkspace();
  const { workspace } = test;
  return {
    close: test.close,
    digest: digestWithdrawProposal,
    repeatsOnNextCall: true,
    accepted: async (request, idempotencyKey) => {
      const withdrawal = request as WithdrawProposalRequest;
      return { schema_id: "storyos.command.withdraw-proposal.response.v1",
        project_scope: workspace.partition.project_scope,
        correlation_id: withdrawal.withdraw_proposal_input.correlation_id, effect: { kind: "resolved" },
        receipt: { proposal_id: PROPOSAL, proposal_revision_id: PROPOSAL_REVISION, result: "resolved",
          idempotency_key: idempotencyKey, command_digest: await digestWithdrawProposal(withdrawal, crypto) } };
    },
    send: () => withdrawDisplayedBlockProposal({ baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace,
      proposalId: PROPOSAL, proposalRevisionId: PROPOSAL_REVISION, targetRevisionId: REVISION }),
  };
}

const COMMANDS: Record<string, (projectId: string, fetchImpl: typeof fetch) => Command | Promise<Command>> = {
  "rename-project": (projectId, fetchImpl) => ({ digest: digestUpdateProject, send: () => renameOwnedProject({
    ...connection(projectId, fetchImpl), title: "Title", expectedProjectRevision: "4" }) }),
  "create-volume": (projectId, fetchImpl) => ({ digest: digestCreateVolume, send: () => createOwnedVolume({
    ...connection(projectId, fetchImpl), title: "Volume", expectedTreeRevision: "4" }) }),
  "update-volume": (projectId, fetchImpl) => ({ digest: digestUpdateVolume, send: () => updateOwnedVolume({
    ...connection(projectId, fetchImpl), volumeId: VOLUME, title: "Volume", order: "1", expectedTreeRevision: "4" }) }),
  "delete-volume": (projectId, fetchImpl) => ({ digest: digestDeleteVolume, send: () => deleteOwnedVolume({
    ...connection(projectId, fetchImpl), volumeId: VOLUME, expectedTreeRevision: "4" }) }),
  "create-chapter": (projectId, fetchImpl) => ({ digest: digestCreateChapter, send: () => createOwnedChapter({
    ...connection(projectId, fetchImpl), volumeId: VOLUME, title: "Chapter", expectedTreeRevision: "4" }) }),
  "update-chapter": (projectId, fetchImpl) => ({ digest: digestUpdateChapter, send: () => updateOwnedChapter({
    ...connection(projectId, fetchImpl), chapterId: CHAPTER, title: "Chapter", order: "1",
    expectedTreeRevision: "4" }) }),
  "delete-chapter": (projectId, fetchImpl) => ({ digest: digestDeleteChapter, send: () => deleteOwnedChapter({
    ...connection(projectId, fetchImpl), chapterId: CHAPTER, expectedTreeRevision: "4" }) }),
  "set-current-chapter": (projectId, fetchImpl) => ({ digest: digestSetCurrentChapter,
    send: () => setOwnedCurrentChapter({ ...connection(projectId, fetchImpl), chapterId: CHAPTER,
      expectedCurrentChapterId: VOLUME, expectedTargetRevisionId: REVISION, editorSessionId: SESSION }) }),
  "export-human-readable": (projectId, fetchImpl) => ({ digest: digestExportHumanReadableManuscript,
    send: () => requestOwnedHumanReadableExport(connection(projectId, fetchImpl)) }),
  "undo-latest-author-action": undoCommand,
  "withdraw-block-proposal": withdrawCommand,
};

let projects = 0;
/** A module keeps its flights for the life of the page, so each test has its own Project. */
const nextProject = () => `018f0000-0000-7001-8000-0000001698${String(projects++).padStart(2, "0")}`;

/** The fake Server gets its answers from the command, and the command sends through the fake Server. */
async function connected(name: string, script: Script) {
  const late: Partial<Command> = {};
  const server = fakeServer(late, script);
  const command = await COMMANDS[name]!(nextProject(), server.fetchImpl);
  Object.assign(late, command);
  return { server, command };
}

describe("the fake Server", () => {
  const PROJECT = "018f0000-0000-7001-8000-000000169707";
  const OTHER_PROJECT = "018f0000-0000-7001-8000-000000169708";
  const KEY = "018f0000-0000-7001-8000-000000169709";
  const CORRELATION = "018f0000-0000-7001-8000-000000169710";
  const digest = { algorithm: "sha256", profile: "storyos.command.updateProject.jcs.v1",
    value_hex_lowercase: "c".repeat(64) };
  const challenge = { method: "PATCH", route_template: "/api/v1/projects/{project_id}",
    command_schema: "storyos.command.update-project.request.v1", canonical_command_digest: digest,
    idempotency_key: KEY };
  const challengePath = `/api/v1/projects/${PROJECT}/anti-forgery-challenges`;
  const server = () => fakeServer({ digest: async () => digest }, () => "accepted").fetchImpl;
  const post = (fetchImpl: typeof fetch, path: string, body: unknown) =>
    fetchImpl(`${location.origin}${path}`, { method: "POST", body: JSON.stringify(body) });
  const issue = async (fetchImpl: typeof fetch) =>
    (await (await post(fetchImpl, challengePath, challenge)).json() as { nonce: string }).nonce;
  const rename = (fetchImpl: typeof fetch, project: string, nonce: string, correlation: string) =>
    fetchImpl(`${location.origin}/api/v1/projects/${project}`, { method: "PATCH",
      headers: { "idempotency-key": KEY, "x-storyos-anti-forgery": nonce },
      body: JSON.stringify({ command_schema: challenge.command_schema,
        update_project_input: { correlation_id: correlation } }) });
  const refusal = async (response: Response) =>
    ({ status: response.status, code: (await response.json() as { code: string }).code });

  it("accepts a command that matches its Challenge", async () => {
    const fetchImpl = server();
    expect((await rename(fetchImpl, PROJECT, await issue(fetchImpl), CORRELATION)).status).toBe(200);
  });

  it("refuses a nonce in another Project", async () => {
    const fetchImpl = server();
    const response = await rename(fetchImpl, OTHER_PROJECT, await issue(fetchImpl), CORRELATION);
    expect(await refusal(response)).toEqual({ status: 422, code: "challenge_invalid" });
  });

  it.each(["/api/v1/anti-forgery-challenges", `/api/v1/projects/${PROJECT}/volumes/anti-forgery-challenges`])(
    "refuses a Challenge at %s", async (path) => {
      expect(await refusal(await post(server(), path, challenge))).toEqual({ status: 404, code: "not_found" });
    });

  it.each(["createProject", "searchManuscript", "createProjectChallenge", "createProjectCommandChallenge"])(
    "refuses a Challenge for %s, which is not a Project command", async (operationId) => {
      const row = operations.find(({ operation_id: id }) => id === operationId)!;
      const response = await post(server(), challengePath, { ...challenge, method: row.method,
        route_template: row.path, command_schema: row.schemas.request });
      expect(await refusal(response)).toEqual({ status: 422, code: "command_target_refused" });
    });

  it("refuses a command whose correlation is not a UUID", async () => {
    const fetchImpl = server();
    const response = await rename(fetchImpl, PROJECT, await issue(fetchImpl), "correlation-1");
    expect(await refusal(response)).toEqual({ status: 400, code: "invalid_request" });
  });
});

describe.each(Object.keys(COMMANDS))("%s", (name) => {
  it("sends the next try with a new idempotency key and a new Challenge after a refused Challenge", async () => {
    const { server, command } = await connected(name, refusesFirstKey);
    try {
      if (command.refused !== undefined) expect(await command.send()).toEqual(command.refused);
      else await expect(command.send()).rejects.toMatchObject({ status: 422 });
      expect(await command.send()).toEqual(server.accepted[0]);
      expect(server.accepted).toHaveLength(1);
      expect(server.sent).toEqual([
        { step: "challenge", key: 1, nonce: null },
        { step: "command", key: 1, nonce: FIRST_NONCE },
        { step: "challenge", key: 2, nonce: null },
        { step: "command", key: 2, nonce: SECOND_NONCE },
      ]);
      expect(new Set(server.correlations).size).toBe(2);
    } finally {
      await command.close?.();
    }
  });

  it("keeps the idempotency key and the nonce after another error", async () => {
    const { server, command } = await connected(name, unavailableOnce);
    try {
      if (command.repeatsOnNextCall) await expect(command.send()).rejects.toMatchObject({ status: 503 });
      expect(await command.send()).toEqual(server.accepted[0]);
      expect(server.accepted).toHaveLength(1);
      expect(server.sent).toEqual([
        { step: "challenge", key: 1, nonce: null },
        { step: "command", key: 1, nonce: FIRST_NONCE },
        { step: "command", key: 1, nonce: FIRST_NONCE },
      ]);
    } finally {
      await command.close?.();
    }
  });
});

const FLIGHT_TABLE_MODULES = Object.keys(COMMANDS)
  .filter((name) => name !== "undo-latest-author-action" && name !== "withdraw-block-proposal");

it.each(FLIGHT_TABLE_MODULES)("%s keeps a newer flight when a refusal of the old flight comes late", async (name) => {
  let refuseFirst = () => {};
  let refuseSecond = () => {};
  const first = new Promise<Answer>((resolve) => { refuseFirst = () => resolve("challenge_invalid"); });
  const second = new Promise<Answer>((resolve) => { refuseSecond = () => resolve("challenge_invalid"); });
  const answers: (Answer | Promise<Answer>)[] = [first, second, "unavailable", "unavailable", "accepted"];
  const { server, command } = await connected(name, (sent) => answers[sent - 1]!);
  const commands = () => server.sent.filter(({ step }) => step === "command").length;

  const early = command.send();
  await expect.poll(commands).toBe(1);
  const late = command.send();
  await expect.poll(commands).toBe(2);
  refuseFirst();
  await expect(early).rejects.toMatchObject({ status: 422 });
  await expect(command.send()).rejects.toMatchObject({ status: 503 });
  refuseSecond();
  await expect(late).rejects.toMatchObject({ status: 422 });
  expect(await command.send()).toEqual(server.accepted[0]);
  expect(server.accepted).toHaveLength(1);

  expect(server.sent).toEqual([
    { step: "challenge", key: 1, nonce: null },
    { step: "command", key: 1, nonce: FIRST_NONCE },
    { step: "command", key: 1, nonce: FIRST_NONCE },
    { step: "challenge", key: 2, nonce: null },
    { step: "command", key: 2, nonce: SECOND_NONCE },
    { step: "command", key: 2, nonce: SECOND_NONCE },
    { step: "command", key: 2, nonce: SECOND_NONCE },
  ]);
});

it("settles a Rejection after a refused Challenge, and sends the next try with a new key, Challenge, and correlation "
  + "and not its nonce again (#2183)", async () => {
  const test = await openJournalAppendTestWorkspace();
  // As the Server: the accepted command gets the resolved Rejection of the golden answer.
  const server = fakeServer({ digest: digestRejectProposalOperations, accepted: (request, key) =>
    rejectionAnswer(JSON.stringify(request), key, test.workspace, PROPOSAL) }, refusesFirstKey);
  const reject = () => rejectDisplayedBlockProposal({ baseUrl: location.origin, fetchImpl: server.fetchImpl,
    cryptoImpl: crypto, workspace: test.workspace, proposalId: PROPOSAL, operationId: CHAPTER,
    proposalRevisionId: PROPOSAL_REVISION, targetRevisionId: REVISION });
  try {
    await expect(reject()).rejects.toMatchObject({ status: 422 });
    const { groups } = await readAcceptanceJournal(test.workspace);
    expect(groups.map((group) => (group.settlement as { kind: string }).kind)).toEqual(["pre_admission_problem"]);
    expect(await reject()).toEqual(server.accepted[0]);
    expect({ sent: server.sent, correlations: new Set(server.correlations).size }).toEqual({ sent: [
      { step: "challenge", key: 1, nonce: null },
      { step: "command", key: 1, nonce: FIRST_NONCE },
      { step: "challenge", key: 2, nonce: null },
      { step: "command", key: 2, nonce: SECOND_NONCE },
    ], correlations: 2 });
  } finally {
    await test.close();
  }
});
