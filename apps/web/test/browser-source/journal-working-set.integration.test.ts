import { expect, it, vi } from "vitest";
import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { DigestValue, GetEditorSessionResponse }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { openEditorWorkspace, appendAuthorEdit, submitOnePendingAuthorEdit }
  from "../../src/editor-session.ts";
import { collectEligibleJournalPayload } from "../../src/journal-payload-collection.ts";
import type { EditorState, EditorWorkspace, JournalSnapshot } from "../../src/editor-types.ts";
import { uuidV7 as createJournalUuid } from "../../src/client-identity.ts";
import { readJournalSnapshot, rebuildPendingProjection }
  from "../../src/local-edit-journal.ts";
import type { CandidateSelectionEdit } from "../../src/local-edit-journal.ts";
import { retainLocalRecovery } from "../../src/local-edit-recovery.ts";
import { recoveryPrefix } from "../../src/local-recovery-record.ts";
import { examinePartition } from "../../src/journal-version-5-upgrade.ts";
import {
  BLOCK, OWNER, PROJECT, SESSION, chapterRevision, createAppliedAuthorEditResponse,
  createBrowserScenario, deleteJournal, jsonResponse, requestHeaders,
  requireDigestValue, requireEditorReady, requireRequestBody, requestResult,
} from "./scenario.ts";

const P = `/api/v1/projects/${PROJECT}`;
const CHALLENGE = `POST ${P}/anti-forgery-challenges`;
const SESSION_CREATE = `POST ${P}/editor-sessions`;
const SESSION_READ = `GET ${P}/editor-sessions/${SESSION}`;
const AUTHOR_EDITS = `POST ${P}/manuscript/author-edits`;

/** Serves the exact requests of the tests below, and records each other request in `unexpected` and throws. */
function appliedAuthorEditTransport(scenario: ReturnType<typeof createBrowserScenario>,
  currentBody: () => string, actions = { sequence: 0 }) {
  const unexpected: string[] = [];
  let position = 0;
  let commandDigest: DigestValue | undefined;
  let session: GetEditorSessionResponse = {
    ...scenario.session, schema_id: "storyos.query.editor-session.response.v2",
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (route === CHALLENGE) {
      commandDigest = requireDigestValue(
        requireRequestBody(init).canonical_command_digest, "command digest",
      );
      return jsonResponse({ nonce: "a".repeat(64),
        expires_at: "2026-08-13T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (route === SESSION_CREATE) return jsonResponse(scenario.session);
    if (route === SESSION_READ) return jsonResponse(session);
    if (route === AUTHOR_EDITS) {
      const body = currentBody();
      const request = requireRequestBody(init);
      const idempotencyKey = requestHeaders(init).get("idempotency-key");
      if (!commandDigest || !idempotencyKey) throw new Error("missing admitted identity");
      const revisionId = createJournalUuid();
      const response = createAppliedAuthorEditResponse({ request, commandDigest,
        idempotencyKey, body, projectActivityPosition: String(++position),
        priorRevisionId: session.base_snapshot.authoritative_head_revision_id,
        authoritativeRevisionId: revisionId, commandId: createJournalUuid(),
        authorCommandAdmissionId: createJournalUuid(), receiptId: createJournalUuid(),
        authoritativeCommitId: createJournalUuid(),
      });
      const digest = new Uint8Array(await crypto.subtle.digest(
        "SHA-256", new TextEncoder().encode(body),
      ));
      session = { ...session, base_snapshot: { ...session.base_snapshot,
        snapshot_id: createJournalUuid(), project_activity_position: String(position),
        authoritative_head_revision_id: revisionId,
        materialized_revision: chapterRevision(revisionId, body),
        materialized_payload_digest: { algorithm: "sha256",
          profile: "storyos.canonical-payload.sha256.v1",
          value_hex_lowercase: [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join(""),
        },
      } };
      const action = String(++actions.sequence);
      return jsonResponse({ ...response, effect: { ...response.effect, author_action_sequence: action },
        receipt: { ...response.receipt, author_action_sequence: action } });
    }
    unexpected.push(route);
    throw new Error(`unexpected request ${route}`);
  };
  return { fetchImpl, session: () => session, unexpected };
}

type Row = Record<string, unknown>;
const withoutIndex = ({ working_set_partition_id: _index, ...value }: Row) => value;
const byKey = (key: string) => (rows: readonly Row[]) =>
  [...rows].sort((left, right) => String(left[key]).localeCompare(String(right[key])));
const fenceId = (fence: unknown) => String(Reflect.get(fence as object, "collection_fence_id"));

/** Keeps the latest content of each row of `snapshot`, so a test can compare a row after it leaves the working set. */
function remember(seen: ReturnType<typeof emptyRows>, snapshot: JournalSnapshot) {
  for (const record of snapshot.records) seen.records.set(String(record.local_intent_sequence), record);
  for (const chain of snapshot.payloadChains) seen.chains.set(chain.payload_chain_id, chain);
  for (const group of snapshot.groups) seen.groups.set(group.journal_submission_group_id, group);
  for (const fence of snapshot.fences) seen.fences.set(fenceId(fence), fence);
}

function emptyRows() {
  return { records: new Map<string, unknown>(), chains: new Map<string, unknown>(),
    groups: new Map<string, unknown>(), fences: new Map<string, unknown>() };
}

/** The rows of the partition that left the working set, and each retained collection fence. */
async function retainedHistory(workspace: EditorWorkspace) {
  const transaction = workspace.database.transaction(
    ["intents", "payload_chains", "submission_groups", "metadata"]);
  const partitionId = workspace.partition.journal_partition_id;
  const history = async (store: string) => (await requestResult(transaction.objectStore(store)
    .index("partition").getAll(partitionId)) as Row[]).filter((row) => row.working_set_partition_id === undefined);
  const [records, chains, groups, fences] = await Promise.all([
    history("intents"), history("payload_chains"), history("submission_groups"),
    requestResult(transaction.objectStore("metadata").getAll(IDBKeyRange.bound(
      "retained_collection_fence:", "retained_collection_fence:￿"))) as Promise<{ value: unknown }[]>,
  ]);
  return { records, chains: byKey("payload_chain_id")(chains),
    groups: byKey("journal_submission_group_id")(groups), fences: fences.map((entry) => entry.value) };
}

/** The retained history that the remembered rows of `ids` give. */
function expectedHistory(seen: ReturnType<typeof emptyRows>, ids: {
  records: readonly string[]; chains: readonly string[]; groups: readonly string[]; fences: readonly string[];
}) {
  const pick = (rows: Map<string, unknown>, keys: readonly string[]) => keys.map((key) => rows.get(key) as Row);
  return { records: pick(seen.records, ids.records).map(withoutIndex),
    chains: byKey("payload_chain_id")(pick(seen.chains, ids.chains).map(withoutIndex)),
    groups: byKey("journal_submission_group_id")(pick(seen.groups, ids.groups).map(withoutIndex)),
    fences: [...ids.fences].sort().map((id) => seen.fences.get(id)) };
}

async function openWorkspace(scenario: ReturnType<typeof createBrowserScenario>, fetchImpl: typeof fetch) {
  const workspace = await openEditorWorkspace({ baseUrl: location.origin,
    project: scenario.project, chapter: scenario.chapter, profile: scenario.profile,
    fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
  requireEditorReady(workspace);
  return workspace;
}

/** Types `count` inputs of one undo group, and gives the working set after the first input. */
async function typeRun(workspace: EditorWorkspace, text: { body: string }, run: number, count: number) {
  const undoGroupId = createJournalUuid();
  let afterFirst: JournalSnapshot | undefined;
  for (let offset = 0; offset < count; offset++) {
    const from = text.body.length;
    text.body += "a";
    await appendAuthorEdit(workspace, { from, to: from, text: "a",
      resultingBody: text.body, inputOrigin: "typing", undoGroupId,
      createdAt: new Date(Date.UTC(2026, 7, 15, 8) + run * 10000 + offset).toISOString(),
    });
    if (offset === 0) afterFirst = await readJournalSnapshot(workspace);
  }
  return afterFirst!;
}

it("retires each saved and collected group before the next input", async () => {
  const scenario = createBrowserScenario();
  const text = { body: "Base" };
  const { fetchImpl, unexpected } = appliedAuthorEditTransport(scenario, () => text.body);
  await deleteJournal(scenario.journalName);
  const workspace = await openWorkspace(scenario, fetchImpl);
  const seen = emptyRows();
  const afterFirstInputs: [number, number | undefined][] = [];
  try {
    for (let batch = 0; batch < 10; batch++) {
      const afterFirst = await typeRun(workspace, text, batch, 240);
      if (batch > 0) afterFirstInputs.push([afterFirst.records.length, afterFirst.workingBoundary?.last_sequence]);
      expect(await submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin,
        fetchImpl, cryptoImpl: crypto })).toMatchObject({ body: text.body, save_state: "saved",
        unsettled_intent_count: 0 });
      await collectEligibleJournalPayload(workspace);
      remember(seen, await readJournalSnapshot(workspace));
    }
    expect(afterFirstInputs).toEqual(Array.from({ length: 9 }, (_value, index) => [1, 240 * (index + 1)]));
    const collected = await readJournalSnapshot(workspace);
    expect([collected.records.length, collected.workingBoundary?.last_sequence]).toEqual([240, 2160]);

    await appendAuthorEdit(workspace, { from: text.body.length, to: text.body.length,
      text: "+", resultingBody: `${text.body}+`, inputOrigin: "typing" });
    const continued = await readJournalSnapshot(workspace);
    expect([continued.records.length, continued.workingBoundary?.last_sequence]).toEqual([1, 2400]);
    expect(seen.records.size).toBe(2400);
    expect(await retainedHistory(workspace)).toEqual(expectedHistory(seen, {
      records: [...seen.records.keys()], chains: [...seen.chains.keys()],
      groups: [...seen.groups.keys()], fences: [...seen.fences.keys()],
    }));
    expect(unexpected).toEqual([]);
  } finally {
    workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
}, 360000);

/** Replaces the rows of the first 240 records of `ready` with the rows of `prefix`. */
async function replacePrefix(ready: EditorWorkspace, prefix: JournalSnapshot) {
  const transaction = ready.database.transaction(["intents", "payload_chains", "submission_groups"], "readwrite");
  const completed = new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error);
  });
  for (const record of prefix.records.slice(0, 240)) transaction.objectStore("intents").put(record);
  transaction.objectStore("payload_chains").put(prefix.payloadChains[0]!);
  transaction.objectStore("submission_groups").put(prefix.groups[0]!);
  await completed;
}

/** Writes the collection fences of the partition of `ready`. A fence names only a collected group. */
async function writeFences(ready: EditorWorkspace, fences: readonly unknown[]) {
  await requestResult(ready.database.transaction("metadata", "readwrite").objectStore("metadata")
    .put({ key: `collection_fences:${ready.partition.journal_partition_id}`, value: fences }));
}

/** `prefix` with the settlement of its first group changed by `settle`. */
function withFirstSettlement(prefix: JournalSnapshot,
  settle: (applied: Record<string, unknown>) => Record<string, unknown>): JournalSnapshot {
  const [first, ...rest] = prefix.groups;
  return { ...prefix, groups: [{ ...first!, settlement: settle(first!.settlement) as never }, ...rest] };
}

const reconfirmation = (applied: Record<string, unknown>) => ({ kind: "outcome_query_requires_reconfirmation",
  command_id: applied.command_id, author_command_admission_id: applied.author_command_admission_id,
  reconfirmation_reason: "direct_edit_intent_unrecoverable" });
const refused = (applied: Record<string, unknown>) => {
  const receipt = applied.receipt as Record<string, unknown>;
  return { kind: "zero_authority_receipt_settled", command_id: applied.command_id,
    author_command_admission_id: applied.author_command_admission_id,
    receipt: { ...receipt, result: "refused", resulting_heads: receipt.prior_heads, authoritative_revision_ids: [],
      authoritative_commit_ids: [], author_action_sequence: null },
    effect: { kind: "refused", reason: "target_mismatch" } };
};

it("refuses input when a full working set cannot retire its prefix", async () => {
  const scenario = createBrowserScenario();
  const text = { body: "Base" };
  let firstUncollected: JournalSnapshot | undefined;
  let firstCollected: JournalSnapshot | undefined;
  const transport = appliedAuthorEditTransport(scenario, () => text.body);
  const { fetchImpl, unexpected } = transport;
  await deleteJournal(scenario.journalName);
  let workspace: EditorState = await openWorkspace(scenario, fetchImpl);
  /** Refuses the next input on `target` with `reason`, and keeps its working set. */
  async function refusesInput(target: EditorWorkspace, reason?: string) {
    const before = await readJournalSnapshot(target);
    expect(before.records).toHaveLength(2400);
    await expect(appendAuthorEdit(target, { from: text.body.length, to: text.body.length,
      text: "+", resultingBody: `${text.body}+`, inputOrigin: "typing" })).rejects.toThrow(reason);
    expect(await readJournalSnapshot(target)).toEqual(before);
  }
  try {
    for (let batch = 0; batch < 10; batch++) {
      await typeRun(workspace, text, batch, 240);
      expect(await submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin,
        fetchImpl, cryptoImpl: crypto })).toMatchObject({ body: text.body, save_state: "saved",
        unsettled_intent_count: 0 });
      if (batch === 0) firstUncollected = await readJournalSnapshot(workspace);
      await collectEligibleJournalPayload(workspace);
      if (batch === 0) {
        firstCollected = await readJournalSnapshot(workspace);
        // A first group that is not closed stops the prefix, so the working set fills to its limit (ADR 0036).
        // Behavior of today, owned by #1775: a kept reconfirmation group cannot leave, and input continues behind it.
        await replacePrefix(workspace, withFirstSettlement(firstUncollected!, reconfirmation));
        await writeFences(workspace, []);
        await retainLocalRecovery(workspace, firstUncollected!.groups[0]!.journal_submission_group_id);
      }
    }
    expect(await rebuildPendingProjection(workspace)).toMatchObject({ save_state: "saved" });
    await refusesInput(workspace, "Local Edit Journal schema or partition is incompatible");
    // A refused group also stops the prefix.
    const firstGroupId = firstUncollected!.groups[0]!.journal_submission_group_id;
    await requestResult(workspace.database.transaction("metadata", "readwrite").objectStore("metadata")
      .delete(`${recoveryPrefix}${workspace.partition.journal_partition_id}:${firstGroupId}`));
    await replacePrefix(workspace, withFirstSettlement(firstUncollected!, refused));
    expect(await rebuildPendingProjection(workspace)).toMatchObject({ save_state: "needs_attention" });
    await refusesInput(workspace, "Local Edit Journal limit failed");
    await replacePrefix(workspace, firstCollected!);
    await writeFences(workspace, [firstCollected!.fences[0], ...(await readJournalSnapshot(workspace)).fences]);
    const saved = await readJournalSnapshot(workspace);
    expect(saved.records).toHaveLength(2400);
    expect(saved.records.every((record) => record.author_edit_unit === undefined)).toBe(true);
    expect(saved.groups.every((group) => group.payload_collection?.kind === "collected")).toBe(true);
    workspace.database.close();
    workspace = await openEditorWorkspace({ baseUrl: location.origin,
      project: scenario.project, chapter: { ...scenario.chapter,
        project_activity_position: transport.session().base_snapshot.project_activity_position,
        chapter: { ...scenario.chapter.chapter,
          current_revision: transport.session().base_snapshot.materialized_revision },
      }, profile: scenario.profile,
      fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
    requireEditorReady(workspace);
    expect(await readJournalSnapshot(workspace)).toEqual(saved);
    const partitionId = workspace.partition.journal_partition_id;
    const reopened = workspace;
    const chain = saved.payloadChains[0]!;
    await replacePrefix(reopened, { ...saved, payloadChains: [{ ...chain,
      payload_collection: saved.payloadChains[1]!.payload_collection!,
    }] });
    await refusesInput(reopened);
    await replacePrefix(reopened, saved);
    const firstFence = saved.fences[0] as Record<string, unknown>;
    const { reason: _reason, ...incompleteFence } = firstFence;
    const invalidFenceWrite = reopened.database.transaction("metadata", "readwrite");
    await requestResult(invalidFenceWrite.objectStore("metadata").put({
      key: `collection_fences:${partitionId}`, value: [incompleteFence, ...saved.fences.slice(1)],
    }));
    await refusesInput(reopened);
    await requestResult(reopened.database.transaction("metadata", "readwrite").objectStore("metadata")
      .put({ key: `collection_fences:${partitionId}`, value: saved.fences }));
    const put = IDBObjectStore.prototype.put;
    const interrupted = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (
      this: IDBObjectStore, value: unknown, key?: IDBValidKey,
    ) {
      if (this.name === "metadata" && value !== null && typeof value === "object"
        && Reflect.get(value, "key") === `working_boundary:${partitionId}`) {
        this.transaction.abort();
      }
      return key === undefined ? put.call(this, value) : put.call(this, value, key);
    });
    try {
      await expect(appendAuthorEdit(reopened, { from: text.body.length, to: text.body.length,
        text: "+", resultingBody: `${text.body}+`, inputOrigin: "typing" })).rejects.toThrow();
    } finally { interrupted.mockRestore(); }
    expect(await readJournalSnapshot(reopened)).toEqual(saved);
    // An applied first group that the collection did not take is closed, so it leaves with the groups after it.
    await replacePrefix(reopened, firstUncollected!);
    await writeFences(reopened, saved.fences.slice(1));
    await appendAuthorEdit(reopened, { from: text.body.length, to: text.body.length,
      text: "+", resultingBody: `${text.body}+`, inputOrigin: "typing" });
    const continued = await readJournalSnapshot(reopened);
    expect([continued.records.length, continued.workingBoundary?.last_sequence]).toEqual([1, 2400]);
    expect((await retainedHistory(reopened)).records.filter((record) => record.author_edit_unit !== undefined))
      .toHaveLength(240);
    expect(unexpected).toEqual([]);
  } finally {
    if (workspace.kind === "editor-ready") workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
}, 360000);

it("retires settled single-input groups and an applied group that the collection did not take", async () => {
  const scenario = createBrowserScenario();
  const text = { body: "Base" };
  const { fetchImpl, unexpected } = appliedAuthorEditTransport(scenario, () => text.body);
  await deleteJournal(scenario.journalName);
  const workspace = await openWorkspace(scenario, fetchImpl);
  const sizes = [...Array.from({ length: 120 }, () => 1), ...Array.from({ length: 9 }, () => 240), 120];
  const uncollected = 60;
  const seen = emptyRows();
  try {
    for (const [group, size] of sizes.entries()) {
      await typeRun(workspace, text, group, size);
      await submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl,
        cryptoImpl: crypto });
      if (group !== uncollected) await collectEligibleJournalPayload(workspace);
      remember(seen, await readJournalSnapshot(workspace));
    }
    const saved = await readJournalSnapshot(workspace);
    // The applied group that the collection did not take leaves with the collected group after it (ADR 0036).
    expect(saved.groups.map((group) => [group.ordered_coverage.length,
      group.payload_collection?.kind === "collected"])).toEqual([[120, true]]);
    expect([saved.records.length, saved.workingBoundary?.last_sequence]).toEqual([120, 2280]);

    const projection = await appendAuthorEdit(workspace, { from: text.body.length, to: text.body.length,
      text: "+", resultingBody: `${text.body}+`, inputOrigin: "typing" });
    expect(projection).toMatchObject({ body: `${text.body}+`, unsettled_intent_count: 1 });
    expect(await rebuildPendingProjection(workspace)).toEqual(projection);
    const continued = await readJournalSnapshot(workspace);
    expect([continued.records.length, continued.workingBoundary?.last_sequence]).toEqual([1, 2400]);
    const retained = await retainedHistory(workspace);
    expect([retained.records.length, retained.groups.length, retained.fences.length]).toEqual([2400, 130, 129]);
    // The group that the collection did not take leaves with its payload and gets no retained fence.
    expect(retained.records.filter((record) => record.author_edit_unit !== undefined)).toHaveLength(1);
    expect(retained).toEqual(expectedHistory(seen, {
      records: [...seen.records.keys()], chains: [...seen.chains.keys()],
      groups: [...seen.groups.keys()], fences: [...seen.fences.keys()],
    }));
    expect(unexpected).toEqual([]);
  } finally {
    workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
}, 360000);

const PROPOSAL = "018f0000-0000-7001-8000-000000000c01";
const OPERATION = "018f0000-0000-7001-8000-000000000c02";
const REVISIONS = ["018f0000-0000-7001-8000-000000000c03", "018f0000-0000-7001-8000-000000000c04",
  "018f0000-0000-7001-8000-000000000c05"] as const;

function candidateEdit(revision: string, priorText: string, text: string,
  timing: { undoGroupId?: string; createdAt?: string } = {}): CandidateSelectionEdit {
  return { kind: "candidate_selection",
    target: { proposal_id: PROPOSAL, operation_id: OPERATION, revision_id: revision, manuscript_block_id: BLOCK },
    expectedProposalHeads: [revision], priorText, from: priorText.length, to: priorText.length, text,
    resultingBody: `${priorText}${text}`, ...timing };
}

/**
 * The applied transport for the exact requests of the tests below. The candidate Author Edit number n of the current
 * Revision gives `proposal_revised` with `REVISIONS[n]`. With `firstNoEffect`, the first Author Edit gives `no_effect`
 * (`content_unchanged`), and the head does not change. With `hold`, each candidate Author Edit and the `no_effect` Author
 * Edit wait for it before the answer. The fake records each other request and throws.
 */
function candidateTransport(scenario: ReturnType<typeof createBrowserScenario>, currentBody: () => string,
  { firstNoEffect = false, hold }: { firstNoEffect?: boolean; hold?: () => Promise<void> } = {}) {
  // The Server gives each applied or revised Author Edit the next Author Action Sequence. Only an applied edit moves
  // the Project Activity position.
  const actions = { sequence: 0 };
  const applied = appliedAuthorEditTransport(scenario, currentBody, actions);
  const targets: string[] = [];
  // One record for the requests of the two fakes.
  const { unexpected } = applied;
  const delegated = [CHALLENGE, SESSION_CREATE, SESSION_READ];
  let sequence = 0;
  let edits = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const route = `${init?.method ?? "GET"} ${path}`;
    if (route === AUTHOR_EDITS) edits += 1;
    if (delegated.includes(route)) return applied.fetchImpl(input, init);
    if (route !== AUTHOR_EDITS) {
      unexpected.push(route);
      throw new Error(`unexpected fetch ${route}`);
    }
    const request = requireRequestBody(init);
    const target = request.proposal_target as { revision_id: string } | undefined;
    const head = request.expected_authoritative_revision_id as string;
    const response = async () => createAppliedAuthorEditResponse({ request,
      commandDigest: await digestApplyAuthorEdit(request as never),
      idempotencyKey: requestHeaders(init).get("idempotency-key")!, commandId: createJournalUuid(),
      authorCommandAdmissionId: createJournalUuid(), receiptId: createJournalUuid(), priorRevisionId: head });
    if (firstNoEffect && edits === 1) {
      await hold?.();
      const answer = await response();
      return jsonResponse({ ...answer, effect: { kind: "no_effect", reason: "content_unchanged" },
        receipt: { ...answer.receipt, result: "no_effect", prior_heads: [head], resulting_heads: [head],
          proposal_revision_ids: [], authoritative_revision_ids: [], authoritative_commit_ids: [],
          author_action_sequence: null } });
    }
    if (target === undefined) return applied.fetchImpl(input, init);
    // The Server gives `proposal_revised` only for the current Revision of the Proposal.
    if (target.revision_id !== REVISIONS[sequence]) {
      unexpected.push(`${route} ${target.revision_id}`);
      throw new Error(`unexpected candidate target ${target.revision_id}`);
    }
    await hold?.();
    targets.push(target.revision_id);
    sequence += 1;
    const revision = REVISIONS[sequence]!;
    const answer = await response();
    const action = String(++actions.sequence);
    return jsonResponse({ ...answer, effect: { kind: "proposal_revised", proposal_revision_id: revision,
      author_action_sequence: action }, receipt: { ...answer.receipt, result: "proposal_revised",
      prior_heads: [head], resulting_heads: [head], proposal_revision_ids: [revision], authoritative_revision_ids: [],
      authoritative_commit_ids: [], author_action_sequence: action } });
  };
  return { fetchImpl, targets, unexpected };
}

it("retires a group that revised a Proposal at the next input, with a closed boundary", async () => {
  const scenario = createBrowserScenario();
  const text = { body: "Base" };
  const { fetchImpl, targets, unexpected } = candidateTransport(scenario, () => text.body);
  await deleteJournal(scenario.journalName);
  const workspace = await openWorkspace(scenario, fetchImpl);
  const submit = () => submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto });
  const seen = emptyRows();
  try {
    await appendAuthorEdit(workspace, candidateEdit(REVISIONS[0], "Candidate", "!"));
    expect(await submit()).toMatchObject({ save_state: "saved", unsettled_intent_count: 0 });
    const revised = await readJournalSnapshot(workspace);
    remember(seen, revised);
    // The closed group leaves at the next input. The boundary names it and has no collection fence (#2233).
    await typeRun(workspace, text, 1, 1);
    expect((await readJournalSnapshot(workspace)).workingBoundary).toEqual({ last_sequence: 1,
      completed_intent_record_id: revised.records[0]!.completed_intent_record_id,
      journal_submission_group_id: revised.groups[0]!.journal_submission_group_id, closed_group: true });
    expect(await submit()).toMatchObject({ save_state: "saved", unsettled_intent_count: 0 });
    // The Proposal Revision moves the Author Action Sequence, and only the applied edit moves the Activity position.
    expect((await readJournalSnapshot(workspace)).groups[0]?.settlement).toMatchObject({
      kind: "applied_receipt_settled", project_activity_position: "1", author_action_sequence: "2" });
    await collectEligibleJournalPayload(workspace);
    const saved = await readJournalSnapshot(workspace);
    remember(seen, saved);
    expect(saved.groups.map((group) => group.payload_collection?.kind)).toEqual(["collected"]);

    await typeRun(workspace, text, 2, 1);
    const continued = await readJournalSnapshot(workspace);
    expect([continued.records.length, continued.groups.length, continued.workingBoundary?.last_sequence])
      .toEqual([1, 0, 2]);
    expect(targets).toEqual([REVISIONS[0]]);
    // The closed group leaves with its payload and gets no retained collection fence.
    expect(await retainedHistory(workspace)).toEqual(expectedHistory(seen, {
      records: [...seen.records.keys()], chains: [...seen.chains.keys()],
      groups: [...seen.groups.keys()], fences: [...seen.fences.keys()],
    }));
    expect((await retainedHistory(workspace)).records[0]?.author_edit_unit).toBeDefined();
    expect(unexpected).toEqual([]);
  } finally {
    workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
});

it("retires a candidate group whose text the Server has already at the next input (#2569)", async () => {
  const scenario = createBrowserScenario();
  const text = { body: "Base" };
  const { fetchImpl, unexpected } = candidateTransport(scenario, () => text.body, { firstNoEffect: true });
  await deleteJournal(scenario.journalName);
  const workspace = await openWorkspace(scenario, fetchImpl);
  try {
    // One save has a letter and its deletion, so the Server has the text already.
    const undoGroupId = createJournalUuid();
    await appendAuthorEdit(workspace, candidateEdit(REVISIONS[0], "Candidate", "!", { undoGroupId }));
    await appendAuthorEdit(workspace, { ...candidateEdit(REVISIONS[0], "Candidate!", "", { undoGroupId }),
      from: 9, resultingBody: "Candidate" });
    expect(await submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto }))
      .toMatchObject({ save_state: "saved", unsettled_intent_count: 0 });
    await typeRun(workspace, text, 1, 1);
    const continued = await readJournalSnapshot(workspace);
    expect([continued.records.length, continued.groups.length, continued.workingBoundary?.last_sequence])
      .toEqual([1, 0, 2]);
    expect(unexpected).toEqual([]);
  } finally {
    workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
});

it("keeps a group that revised a Proposal while a later record targets the Revision that it revised", async () => {
  const scenario = createBrowserScenario();
  const text = { body: "Base" };
  let arrived!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { arrived = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  const { fetchImpl, targets, unexpected } = candidateTransport(scenario, () => text.body,
    { hold: async () => { arrived(); await held; } });
  await deleteJournal(scenario.journalName);
  const workspace = await openWorkspace(scenario, fetchImpl);
  const submit = () => submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto });
  try {
    await appendAuthorEdit(workspace, candidateEdit(REVISIONS[0], "Candidate", "!"));
    // A record that the author types while the group is in flight still targets the Revision that the group revises.
    // The Server would give `conflicted` for that record, so the test does not submit it.
    const submitting = submit();
    await reached;
    const undoGroupId = createJournalUuid();
    await appendAuthorEdit(workspace, candidateEdit(REVISIONS[0], "Candidate!", "?",
      { undoGroupId, createdAt: "2026-08-15T09:00:00.000Z" }));
    release();
    await submitting;
    await appendAuthorEdit(workspace, candidateEdit(REVISIONS[0], "Candidate!?", ".",
      { undoGroupId, createdAt: "2026-08-15T09:00:00.100Z" }));
    const kept = await readJournalSnapshot(workspace);
    expect([kept.records.length, kept.groups.map((group) => group.settlement.kind === "zero_authority_receipt_settled"
      && group.settlement.effect.kind), kept.workingBoundary]).toEqual([3, ["proposal_revised"], undefined]);
    expect(targets).toEqual([REVISIONS[0]]);
    expect(unexpected).toEqual([]);
  } finally {
    workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
});

it("retires a group with no effect whose chain the next group continues, as a partition of main has it", async () => {
  const scenario = createBrowserScenario();
  const text = { body: "Base" };
  const { fetchImpl, unexpected } = candidateTransport(scenario, () => text.body, { firstNoEffect: true });
  await deleteJournal(scenario.journalName);
  const workspace = await openWorkspace(scenario, fetchImpl);
  const submit = () => submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto });
  try {
    // A group whose text does not change. The Server gives `no_effect`.
    const undoGroupId = createJournalUuid();
    await appendAuthorEdit(workspace, { from: 4, to: 4, text: "x", resultingBody: "Basex", inputOrigin: "typing",
      undoGroupId, createdAt: "2026-08-15T08:00:00.000Z" });
    await appendAuthorEdit(workspace, { from: 4, to: 5, text: "", resultingBody: "Base", inputOrigin: "typing",
      undoGroupId, createdAt: "2026-08-15T08:00:00.001Z" });
    expect(await submit()).toMatchObject({ save_state: "saved", unsettled_intent_count: 0 });
    const noEffect = await readJournalSnapshot(workspace);
    // The closed group leaves at the next input (#2233).
    await typeRun(workspace, text, 1, 1);
    expect(await submit()).toMatchObject({ save_state: "saved", unsettled_intent_count: 0 });
    // Before #1758, the input after a group with no effect continued its chain, and the group stayed until a collected
    // group came after it. The test writes that shape: the group is in the working set with no boundary, and the record
    // of the applied group moves into the chain of the first group. The code before #1758 writes it with no change.
    const applied = await readJournalSnapshot(workspace);
    const written = { ...applied, records: [...noEffect.records, ...applied.records],
      payloadChains: [...noEffect.payloadChains, ...applied.payloadChains], groups: [...noEffect.groups, ...applied.groups] };
    const [first, second] = written.payloadChains;
    {
      const transaction = workspace.database.transaction(["intents", "payload_chains", "submission_groups", "metadata"],
        "readwrite");
      const completed = new Promise<void>((resolve, reject) => {
        transaction.oncomplete = () => resolve();
        transaction.onabort = () => reject(transaction.error);
      });
      for (const record of noEffect.records) transaction.objectStore("intents").put(record);
      transaction.objectStore("submission_groups").put(noEffect.groups[0]!);
      transaction.objectStore("metadata").delete(`working_boundary:${workspace.partition.journal_partition_id}`);
      transaction.objectStore("intents").put({ ...written.records[2]!, payload_chain_ref: first!.payload_chain_id });
      transaction.objectStore("payload_chains").put({ ...first!,
        ordered_patch_refs: [...first!.ordered_patch_refs, ...second!.ordered_patch_refs] });
      transaction.objectStore("payload_chains").delete(second!.payload_chain_id);
      await completed;
    }
    await collectEligibleJournalPayload(workspace);
    const shared = await readJournalSnapshot(workspace);
    expect([shared.payloadChains.length, shared.groups.map((group) => group.payload_collection?.kind)])
      .toEqual([1, [undefined, undefined]]);
    // A collected group after them ends the prefix, because an applied group ends it only when it is collected. Both
    // earlier groups and their one chain leave before the next input.
    await typeRun(workspace, text, 2, 1);
    expect(await submit()).toMatchObject({ save_state: "saved", unsettled_intent_count: 0 });
    await collectEligibleJournalPayload(workspace);
    await typeRun(workspace, text, 3, 1);
    const continued = await readJournalSnapshot(workspace);
    expect([continued.records.length, continued.payloadChains.length, continued.groups.length,
      continued.workingBoundary?.last_sequence]).toEqual([1, 1, 0, 4]);
    expect(unexpected).toEqual([]);
  } finally {
    workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
});

// Issue 2233: a working set of closed candidate groups with no collected group retires, and the boundary names the last
// closed group.
it("continues the input after 2,400 candidate records with no Chapter edit, and retires each closed group", async () => {
  const scenario = createBrowserScenario();
  const actions = { sequence: 0 };
  const applied = appliedAuthorEditTransport(scenario, () => "Base", actions);
  const revision = (index: number) => `018f0000-0000-7001-8000-${(0xd00 + index).toString(16).padStart(12, "0")}`;
  let current = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (route !== AUTHOR_EDITS) return applied.fetchImpl(input, init);
    const request = requireRequestBody(init);
    const target = request.proposal_target as { revision_id: string } | undefined;
    if (target?.revision_id !== revision(current)) throw new Error(`unexpected target ${target?.revision_id}`);
    current += 1;
    const head = request.expected_authoritative_revision_id as string;
    const answer = createAppliedAuthorEditResponse({ request,
      commandDigest: await digestApplyAuthorEdit(request as never),
      idempotencyKey: requestHeaders(init).get("idempotency-key")!, commandId: createJournalUuid(),
      authorCommandAdmissionId: createJournalUuid(), receiptId: createJournalUuid(), priorRevisionId: head });
    const action = String(++actions.sequence);
    return jsonResponse({ ...answer, effect: { kind: "proposal_revised", proposal_revision_id: revision(current),
      author_action_sequence: action }, receipt: { ...answer.receipt, result: "proposal_revised",
      prior_heads: [head], resulting_heads: [head], proposal_revision_ids: [revision(current)],
      authoritative_revision_ids: [], authoritative_commit_ids: [], author_action_sequence: action } });
  };
  await deleteJournal(scenario.journalName);
  const workspace = await openWorkspace(scenario, fetchImpl);
  let candidate = "Candidate";
  const edit = (batch: number, offset: number, undoGroupId: string) => {
    const value = { ...candidateEdit(revision(batch), candidate, "a", { undoGroupId,
      createdAt: new Date(Date.UTC(2026, 7, 15, 8) + batch * 10000 + offset).toISOString() }) };
    candidate += "a";
    return value;
  };
  const seen = emptyRows();
  const afterFirstInputs: unknown[] = [];
  try {
    for (let batch = 0; batch < 10; batch++) {
      const undoGroupId = createJournalUuid();
      for (let offset = 0; offset < 240; offset++) {
        await appendAuthorEdit(workspace, edit(batch, offset, undoGroupId));
        if (offset === 0 && batch > 0) {
          const afterFirst = await readJournalSnapshot(workspace);
          afterFirstInputs.push([afterFirst.records.length, afterFirst.workingBoundary?.last_sequence,
            afterFirst.workingBoundary !== undefined && "closed_group" in afterFirst.workingBoundary]);
        }
      }
      expect(await submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto }))
        .toMatchObject({ save_state: "saved", unsettled_intent_count: 0 });
      await collectEligibleJournalPayload(workspace);
      remember(seen, await readJournalSnapshot(workspace));
    }
    // Each closed candidate group leaves at the first input after it, so the working set does not fill.
    expect(afterFirstInputs).toEqual(Array.from({ length: 9 }, (_value, index) => [1, 240 * (index + 1), true]));
    const full = await readJournalSnapshot(workspace);
    expect([full.records.length, full.groups.map((group) => [group.settlement.kind === "zero_authority_receipt_settled"
      && group.settlement.effect.kind, group.payload_collection?.kind ?? null])])
      .toEqual([240, [["proposal_revised", null]]]);
    await appendAuthorEdit(workspace, edit(10, 0, createJournalUuid()));
    const continued = await readJournalSnapshot(workspace);
    expect([continued.records.length, continued.groups.length, continued.workingBoundary, seen.records.size])
      .toEqual([1, 0, { last_sequence: 2400, completed_intent_record_id: full.records.at(-1)!.completed_intent_record_id,
      journal_submission_group_id: full.groups.at(-1)!.journal_submission_group_id, closed_group: true }, 2400]);
    // The closed groups leave with their payloads and get no retained collection fence.
    expect(await retainedHistory(workspace)).toEqual(expectedHistory(seen, {
      records: [...seen.records.keys()], chains: [...seen.chains.keys()],
      groups: [...seen.groups.keys()], fences: [],
    }));
    expect(applied.unexpected).toEqual([]);
  } finally {
    workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
}, 360000);

it("reads a closed boundary again after a reload, and refuses a closed boundary that its group does not prove", async () => {
  const scenario = createBrowserScenario();
  const text = { body: "Base" };
  const { fetchImpl, unexpected } = candidateTransport(scenario, () => text.body);
  await deleteJournal(scenario.journalName);
  let workspace = await openWorkspace(scenario, fetchImpl);
  const submit = () => submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto });
  try {
    await appendAuthorEdit(workspace, candidateEdit(REVISIONS[0], "Candidate", "!"));
    expect(await submit()).toMatchObject({ save_state: "saved", unsettled_intent_count: 0 });
    // The row of the group after it leaves the working set.
    const settled = await readJournalSnapshot(workspace);
    const revised = { ...settled.groups[0]! };
    Reflect.deleteProperty(revised, "working_set_partition_id");
    const revisedRecord = { ...settled.records[0]! };
    Reflect.deleteProperty(revisedRecord, "working_set_partition_id");
    await typeRun(workspace, text, 1, 1);
    const closed = await readJournalSnapshot(workspace);
    const boundary = { last_sequence: 1, completed_intent_record_id: revised.ordered_coverage[0]!.intent_record_ref,
      journal_submission_group_id: revised.journal_submission_group_id, closed_group: true };
    expect([closed.records.length, closed.groups.length, closed.workingBoundary]).toEqual([1, 0, boundary]);

    // A reload reads the same working set and boundary, and the input continues.
    workspace.database.close();
    workspace = await openWorkspace(scenario, fetchImpl);
    expect(await readJournalSnapshot(workspace)).toEqual(closed);
    const partitionId = workspace.partition.journal_partition_id;
    const write = async (store: string, value: unknown) => {
      const transaction = workspace.database.transaction(store, "readwrite");
      await requestResult(transaction.objectStore(store).put(value));
    };
    const key = `working_boundary:${partitionId}`;
    const { closed_group: _closed, ...common } = boundary;
    const refused: unknown[] = [];
    for (const [stored, group] of [
      [{ ...boundary, collection_fence_id: createJournalUuid() }, revised],
      [{ ...common, closed_group: false }, revised],
      [common, revised],
      [{ ...boundary, last_sequence: 2 }, revised],
      [boundary, { ...revised, settlement: { kind: "unsettled" } }],
      // An applied group ends the prefix only when it is collected.
      [boundary, { ...revised, settlement: { ...revised.settlement, kind: "applied_receipt_settled" } }],
      [boundary, { ...revised, payload_collection: { kind: "collected", collection_fence_id: createJournalUuid() } }],
      [boundary, { ...revised, reconciliation: { kind: "conflict_reconciliation" } }],
      [boundary, { ...revised, settlement: { ...revised.settlement, kind: "invalid_settlement" } }],
      [boundary, { ...revised, settlement: { ...revised.settlement, kind: ["zero_authority_receipt_settled"] } }],
      [boundary, { ...revised, working_set_partition_id: partitionId }],
    ] as const) {
      await write("metadata", { key, value: stored });
      await write("submission_groups", group);
      refused.push(await readJournalSnapshot(workspace).then(() => "read", (error: Error) => error.message));
    }
    // The record of a closed boundary keeps its payload.
    await write("metadata", { key, value: boundary });
    await write("submission_groups", revised);
    const { author_edit_unit: _unit, ...collectedRecord } = revisedRecord;
    await write("intents", collectedRecord);
    refused.push(await readJournalSnapshot(workspace).then(() => "read", (error: Error) => error.message));
    await write("intents", revisedRecord);
    expect(refused).toEqual(Array.from({ length: 12 }, () => "Journal working boundary is corrupt"));
    expect(await readJournalSnapshot(workspace)).toEqual(closed);
    expect(await submit()).toMatchObject({ save_state: "saved", unsettled_intent_count: 0 });
    await collectEligibleJournalPayload(workspace);
    await typeRun(workspace, text, 2, 1);
    const collected = await readJournalSnapshot(workspace);
    expect([collected.workingBoundary?.last_sequence, collected.workingBoundary !== undefined
      && "collection_fence_id" in collected.workingBoundary]).toEqual([2, true]);
    // A boundary has one kind: a collected boundary that also says closed_group is refused.
    await write("metadata", { key, value: { ...collected.workingBoundary, closed_group: true } });
    const mixed = await readJournalSnapshot(workspace).then(() => "read", (error: Error) => error.message);
    await write("metadata", { key, value: collected.workingBoundary });
    expect([mixed, await readJournalSnapshot(workspace)]).toEqual(["Journal working boundary is corrupt", collected]);
    expect(unexpected).toEqual([]);
  } finally {
    workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
});

it("keeps a closed group with no effect while a later record that no group covers follows it", async () => {
  const scenario = createBrowserScenario();
  const text = { body: "Base" };
  let arrived!: () => void;
  let release!: () => void;
  const reached = new Promise<void>((resolve) => { arrived = resolve; });
  const held = new Promise<void>((resolve) => { release = resolve; });
  const { fetchImpl, unexpected } = candidateTransport(scenario, () => text.body,
    { firstNoEffect: true, hold: async () => { arrived(); await held; } });
  await deleteJournal(scenario.journalName);
  const workspace = await openWorkspace(scenario, fetchImpl);
  const submit = () => submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto });
  try {
    // A group whose text does not change. While it is in flight, the author types "y". After its settlement, the
    // author types "z" before "y" is submitted.
    const undoGroupId = createJournalUuid();
    await appendAuthorEdit(workspace, { from: 4, to: 4, text: "x", resultingBody: "Basex", inputOrigin: "typing",
      undoGroupId, createdAt: "2026-08-15T08:00:00.000Z" });
    await appendAuthorEdit(workspace, { from: 4, to: 5, text: "", resultingBody: "Base", inputOrigin: "typing",
      undoGroupId, createdAt: "2026-08-15T08:00:00.001Z" });
    const submitting = submit();
    await reached;
    const followerGroupId = createJournalUuid();
    text.body = "Basey";
    await appendAuthorEdit(workspace, { from: 4, to: 4, text: "y", resultingBody: "Basey", inputOrigin: "typing",
      undoGroupId: followerGroupId, createdAt: "2026-08-15T08:00:10.000Z" });
    release();
    expect(await submitting).toMatchObject({ save_state: "saving", unsettled_intent_count: 1 });
    text.body = "Baseyz";
    const projection = await appendAuthorEdit(workspace, { from: 5, to: 5, text: "z", resultingBody: "Baseyz",
      inputOrigin: "typing", undoGroupId: followerGroupId, createdAt: "2026-08-15T08:00:10.100Z" });
    const kept = await readJournalSnapshot(workspace);
    // The group stays, because "y" binds the head that it expected.
    expect([projection.save_state, projection.unsettled_intent_count, kept.records.length, kept.groups.length,
      kept.workingBoundary]).toEqual(["saving", 2, 4, 1, undefined]);
    expect(await submit()).toMatchObject({ body: "Baseyz", save_state: "saved", unsettled_intent_count: 0 });
    expect(unexpected).toEqual([]);
  } finally {
    workspace.database.close();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
});

// #2261: the text that a closed tab keeps in local recovery is only the candidate input that the Server does not have.
it("keeps no candidate text of a group that revised the Proposal, and keeps the body input that follows it",
  async () => {
    const scenario = createBrowserScenario();
    const text = { body: "Base" };
    let arrived!: () => void;
    let release!: () => void;
    const reached = new Promise<void>((resolve) => { arrived = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    const { fetchImpl, targets, unexpected } = candidateTransport(scenario, () => text.body,
      { hold: async () => { arrived(); await held; } });
    await deleteJournal(scenario.journalName);
    const workspace = await openWorkspace(scenario, fetchImpl);
    try {
      await appendAuthorEdit(workspace, candidateEdit(REVISIONS[0], "Candidate", "!"));
      const submitting = submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl,
        cryptoImpl: crypto });
      await reached;
      // Body input while the candidate group is in flight follows the group, so the group stays open work.
      await typeRun(workspace, text, 1, 1);
      release();
      await submitting;
      const examined = await examinePartition(workspace.database, workspace.partition.journal_partition_id, crypto,
        scenario.profile.max_json_string_utf8_bytes);

      expect({ examined: examined && { authorWork: examined.authorWork,
        texts: examined.texts.map((item) => [item.proposal_target?.proposal_id ?? "body", item.text]) },
      targets, unexpected }).toEqual({ examined: { authorWork: true, texts: [["body", "Basea"]] },
        targets: [REVISIONS[0]], unexpected: [] });
    } finally {
      workspace.database.close();
      sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
      await deleteJournal(scenario.journalName);
    }
  });
