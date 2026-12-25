import { afterEach, expect, it } from "vitest";

import type { GetChapterResponse } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { freezeOneIntentSubmission, openEditorWorkspace, submitOnePendingAuthorEdit }
  from "../../src/editor-session.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { appendAuthorEdit } from "../../src/local-edit-journal.ts";
import { readLocalRecovery } from "../../src/local-edit-recovery.ts";
import { removedChapterKey, type RemovedChapterText } from "../../src/local-recovery-record.ts";
import { captureManuscriptChange } from "../../src/manuscript-doc.ts";
import { commitProtectedTransportSend } from "../../src/protected-transport-capsule.ts";
import {
  BLOCK, OWNER, PROJECT, REVISION, SESSION, chapterRevision, closeTrackedDatabases, createAppliedAuthorEditResponse,
  createBrowserScenario, deleteJournal, jsonResponse, requestHeaders, requestResult, requireEditorReady,
  requireRequestBody, trackDatabase,
} from "./scenario.ts";

// ADR 0107: another Editor Session can write, so the stored Editor Session of a tab can have an earlier base.
const LATER_REVISION = "018f0000-0000-7001-8000-000000000a41";
const NEW_SESSION = "018f0000-0000-7001-8000-000000000a42";
const NEW_SNAPSHOT = "018f0000-0000-7001-8000-000000000a43";
const MOVED_SNAPSHOT = "018f0000-0000-7001-8000-000000000a45";
const LATER_BODY = "Base, and the text of another tab";
const THIRD_REVISION = "018f0000-0000-7001-8000-000000000a48";
type Revision = { revision_id: string; body: string;
  blocks: { manuscript_block_id: string; block_kind: "paragraph" | "heading"; text: string }[] };
const REVISIONS: { base: Revision; later: Revision; created?: Revision } = { base: chapterRevision(REVISION, "Base"),
  later: chapterRevision(LATER_REVISION, LATER_BODY) };
const EDIT = { from: 4, to: 4, text: "!", resultingBody: "Base!" };
const [PROPOSAL, OPERATION, PROPOSAL_REVISION] = ["018f0000-0000-7001-8000-000000000a49",
  "018f0000-0000-7001-8000-000000000a4a", "018f0000-0000-7001-8000-000000000a4b"];
const UNDO_GROUP = "018f0000-0000-7001-8000-000000000a44";
// Two inputs of one group that end on the base text, so the Server gives `no_effect`.
const NO_CHANGE = [{ from: 4, to: 4, text: "x", resultingBody: "Basex", inputOrigin: "typing" as const,
  undoGroupId: UNDO_GROUP, createdAt: "2026-08-15T08:00:00.000Z" }, { from: 4, to: 5, text: "",
  resultingBody: "Base", inputOrigin: "typing" as const, undoGroupId: UNDO_GROUP, createdAt: "2026-08-15T08:00:00.001Z" }];
const ACTIVE_KEY = `active_session:${OWNER}:${PROJECT}`;
const SESSION_READ = `GET /api/v1/projects/${PROJECT}/editor-sessions/${SESSION}`;
const NEW_SESSION_READ = `GET /api/v1/projects/${PROJECT}/editor-sessions/${NEW_SESSION}`;
const CHALLENGE = `POST /api/v1/projects/${PROJECT}/anti-forgery-challenges`;
const CREATION = `POST /api/v1/projects/${PROJECT}/editor-sessions`;
const AUTHOR_EDIT = `POST /api/v1/projects/${PROJECT}/manuscript/author-edits`;

const databases = new Set<IDBDatabase>();
const scenario = createBrowserScenario();

afterEach(async () => {
  closeTrackedDatabases(databases);
  sessionStorage.removeItem(ACTIVE_KEY);
  await deleteJournal(scenario.journalName);
});

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * A fake Server whose Chapter has a later Revision than the base of the stored Editor Session. It serves only the read
 * of the stored Session, a Challenge, one creation, whose new Session has the later Revision as its base (or `created`
 * at a later position), and, with `edit`, one Author Edit with that zero-authority result. After `moveBase("deletion")`,
 * the read gives the base that a deletion moved: a later Snapshot of the same Revision. After `moveBase("chapter")`, it
 * gives the base that a Set Current Chapter with the stored Session moved: a later Snapshot of the later Revision. It
 * records each request and throws on each other request.
 */
type Result = keyof typeof RESULTS;
/** The command that moved the Server base of the stored Session after the Journal stored its base. */
type Moved = false | "deletion" | "chapter";
// Each zero-authority result of an Author Edit on the base: its effect and the head of its receipt.
const RESULTS = {
  no_effect: { effect: { kind: "no_effect", reason: "content_unchanged" }, head: REVISION },
  conflicted: { effect: { kind: "conflicted", reason: "stale_authoritative_head",
    current_authoritative_revision_id: LATER_REVISION }, head: LATER_REVISION },
  proposal_head_present: { effect: { kind: "conflicted", reason: "proposal_head_present",
    current_authoritative_revision_id: REVISION }, head: REVISION },
  ownership_changed: { effect: { kind: "conflicted", reason: "ownership_changed",
    current_authoritative_revision_id: REVISION }, head: REVISION },
  target_mismatch: { effect: { kind: "refused", reason: "target_mismatch" }, head: REVISION },
} as const;

async function fakeServer(edit?: Result, { base, later, created: at } = REVISIONS) {
  const requests: string[] = [];
  const snapshot = async (revision: Revision) => ({ authoritative_head_revision_id: revision.revision_id,
    materialized_revision: revision, materialized_payload_digest: {
      ...scenario.session.base_snapshot.materialized_payload_digest, value_hex_lowercase: await sha256(revision.body) } });
  const first = { ...scenario.session, base_snapshot: { ...scenario.session.base_snapshot, ...await snapshot(base) } };
  let stored = first;
  const created = { ...scenario.session,
    editor_session: { ...scenario.session.editor_session, editor_session_id: NEW_SESSION },
    base_snapshot: { ...scenario.session.base_snapshot, snapshot_id: NEW_SNAPSHOT,
      project_activity_position: at === undefined ? "1" : "2", ...await snapshot(at ?? later) } };
  const fetchImpl: typeof fetch = async (input, init) => {
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(name);
    if (name === SESSION_READ) {
      return jsonResponse({ ...stored, schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (name === NEW_SESSION_READ) {
      return jsonResponse({ ...created, schema_id: "storyos.query.editor-session.response.v2" });
    }
    if (name === CHALLENGE) {
      return jsonResponse({ nonce: "a".repeat(64), expires_at: new Date(Date.now() + 60_000).toISOString(),
        limit_profile_revision: scenario.profile.limit_profile_revision });
    }
    if (name === CREATION) return jsonResponse(created);
    if (name === AUTHOR_EDIT && edit !== undefined) {
      const request = requireRequestBody(init);
      const answer = createAppliedAuthorEditResponse({ request, commandDigest: await digestApplyAuthorEdit(request as never),
        idempotencyKey: requestHeaders(init).get("idempotency-key")! });
      const { effect, head } = RESULTS[edit];
      return jsonResponse({ ...answer, effect, receipt: { ...answer.receipt, result: effect.kind, prior_heads: [head],
        resulting_heads: [head], proposal_revision_ids: [],
        authoritative_revision_ids: [], authoritative_commit_ids: [], author_action_sequence: null } });
    }
    throw new Error(`unexpected request: ${name}`);
  };
  const moveBase = async (by: Moved) => {
    stored = { ...first, base_snapshot: { ...first.base_snapshot, snapshot_id: MOVED_SNAPSHOT,
      project_activity_position: "1", ...by === "chapter" ? await snapshot(later) : {} } };
  };
  return { fetchImpl, requests, moveBase, revisions: { base, later } };
}

const chapterAt = (revision: Revision, position: string): GetChapterResponse => ({ ...scenario.chapter,
  project_activity_position: position, chapter: { ...scenario.chapter.chapter, current_revision: revision } });

async function openStored(server: Awaited<ReturnType<typeof fakeServer>>) {
  await deleteJournal(scenario.journalName);
  sessionStorage.setItem(ACTIVE_KEY, SESSION);
  const first = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: chapterAt(server.revisions.base, "0"), profile: scenario.profile, fetchImpl: server.fetchImpl });
  requireEditorReady(first);
  return first;
}

/** Opens the Chapter of the later Revision at a new load. */
async function load(server: Awaited<ReturnType<typeof fakeServer>>) {
  const state = await openEditorWorkspace({ baseUrl: location.origin, project: scenario.project,
    chapter: chapterAt(server.revisions.later, "1"), profile: scenario.profile, fetchImpl: server.fetchImpl });
  if (state.kind === "editor-ready") trackDatabase(state.database, databases);
  return state;
}

async function submit(workspace: EditorReadyState, server: Awaited<ReturnType<typeof fakeServer>>) {
  await submitOnePendingAuthorEdit({ workspace, baseUrl: location.origin, fetchImpl: server.fetchImpl,
    cryptoImpl: crypto });
}

async function journalRows(store: string): Promise<unknown[]> {
  const database = await requestResult(indexedDB.open(scenario.journalName));
  try {
    return await requestResult(database.transaction(store).objectStore(store).getAll());
  } finally {
    database.close();
  }
}

type Leave = (workspace: EditorReadyState, server: Awaited<ReturnType<typeof fakeServer>>) => Promise<void>;

/**
 * Opens the stored Editor Session on the Chapter of its base, leaves the Journal work of `leave`, and proves that the
 * Author Edit of `edit` settled with that result. With `moved`, the Server then gives the base that a deletion moved.
 */
async function prepare(edit: Result | undefined, moved: Moved, leave: Leave,
  revisions = REVISIONS) {
  const server = await fakeServer(edit, revisions);
  const first = await openStored(server);
  await leave(first, server);
  first.database.close();
  const settlements = (await journalRows("submission_groups") as { settlement: { kind: string;
    effect?: { kind: string } } }[]).filter(({ settlement }) => settlement.kind !== "unsettled")
    .map(({ settlement }) => [settlement.kind, settlement.effect?.kind]);
  expect({ edits: server.requests.filter((request) => request === AUTHOR_EDIT).length, settlements })
    .toEqual(edit === undefined ? { edits: 0, settlements: [] }
      : { edits: 1, settlements: [["zero_authority_receipt_settled", RESULTS[edit].effect.kind]] });
  if (moved !== false) await server.moveBase(moved);
  server.requests.length = 0;
  return server;
}

/** A load opens a new Editor Session at the text of the Server, with `texts` in local recovery and each record as it was. */
async function leaves(server: Awaited<ReturnType<typeof fakeServer>>, texts: string[]) {
  const records = await journalRows("intents");
  const state = await load(server);
  requireEditorReady(state);
  expect({ stored: sessionStorage.getItem(ACTIVE_KEY), requests: server.requests, text: state.openedProjection.body,
    save: state.openedProjection.save_state, kept: (await readLocalRecovery(state)).map((item) => item.text) })
    .toEqual({ stored: NEW_SESSION, requests: [SESSION_READ, CHALLENGE, CREATION], text: server.revisions.later.body, save: "saved", kept: texts });
  state.database.close();
  expect(await journalRows("intents")).toEqual(records);
}

// The partition of the stored Editor Session has no work that the Server does not have.
it.each([
  ["an empty Journal", undefined, false, async () => {}],
  ["an Author Edit with no effect", "no_effect", false, async (workspace: EditorReadyState,
    server: Awaited<ReturnType<typeof fakeServer>>) => {
    for (const edit of NO_CHANGE) await appendAuthorEdit(workspace, edit);
    await submit(workspace, server);
  }],
  ["an empty Journal, after a deletion moved its Server base", undefined, "deletion", async () => {}],
] as const)("opens a new Editor Session at a load when the stored Session has an earlier base and %s", async (_, edit,
  moved, leave) => {
  const server = await prepare(edit, moved, leave);

  const state = await load(server);

  requireEditorReady(state);
  expect({ session: state.session.editor_session.editor_session_id,
    revision: state.session.base_snapshot.authoritative_head_revision_id, stored: sessionStorage.getItem(ACTIVE_KEY),
    requests: server.requests }).toEqual({ session: NEW_SESSION, revision: LATER_REVISION, stored: NEW_SESSION,
    requests: [SESSION_READ, CHALLENGE, CREATION] });
});

// Each case leaves Author Edit text in the Journal of the stored Session that the Server does not have.
it.each([
  ["a record that is not settled", undefined, false, async (workspace: EditorReadyState) => {
    await appendAuthorEdit(workspace, EDIT);
  }],
  ["a record that is not settled, after a deletion moved its Server base", undefined, "deletion",
    async (workspace: EditorReadyState) => {
      await appendAuthorEdit(workspace, EDIT);
    }],
  // The page closed after Set Current Chapter moved the Server base and before the copy of the text (#1953).
  ["a record that is not settled, after Set Current Chapter moved its Server base to the current Revision", undefined,
    "chapter", async (workspace: EditorReadyState) => {
      await appendAuthorEdit(workspace, EDIT);
    }],
  ["a conflicted Author Edit", "conflicted", false, async (workspace: EditorReadyState,
    server: Awaited<ReturnType<typeof fakeServer>>) => {
    await appendAuthorEdit(workspace, EDIT);
    await submit(workspace, server);
  }],
] as const)("puts the text on the current Chapter in a new Editor Session at a load when its Journal has %s",
  async (_, edit, moved, leave) => {
    const server = await prepare(edit, moved, leave);
    const records = await journalRows("intents");

    const state = await load(server);

    requireEditorReady(state);
    // The later edit of the block wins. The new partition has it, and the Session changes after it is there.
    expect({ session: state.session.editor_session.editor_session_id, stored: sessionStorage.getItem(ACTIVE_KEY),
      requests: server.requests, text: state.openedProjection.body, save: state.openedProjection.save_state,
      records: (await journalRows("intents")).length - records.length }).toEqual({ session: NEW_SESSION,
      stored: NEW_SESSION, requests: [SESSION_READ, CHALLENGE, CREATION], text: "Base!", save: "saving", records: 1 });
  });

it("keeps a changed block that the current Chapter does not have as a paragraph at its place", async () => {
  const [first, second] = ["018f0000-0000-7001-8000-000000000a46", "018f0000-0000-7001-8000-000000000a47"];
  const revisions = { base: { revision_id: REVISION, body: "雨夜。\n渡口。", blocks: [
    { manuscript_block_id: first, block_kind: "paragraph" as const, text: "雨夜。" },
    { manuscript_block_id: second, block_kind: "heading" as const, text: "渡口。" }] },
  later: chapterRevision(LATER_REVISION, "雨夜，风起。", first) };
  const server = await prepare(undefined, false, async (workspace) => {
    const edit = captureManuscriptChange(revisions.base.blocks, [
      { manuscript_block_id: first, block_kind: "paragraph", text: "雨夜。" },
      { manuscript_block_id: second, block_kind: "heading", text: "渡口无人。" }]);
    await appendAuthorEdit(workspace, { ...edit!, inputOrigin: "typing", undoGroupId: UNDO_GROUP,
      createdAt: "2026-08-15T08:00:00.000Z" });
  }, revisions);

  const state = await load(server);

  requireEditorReady(state);
  // The steps of the catch-up go out as one Author Edit.
  const group = await freezeOneIntentSubmission(state);
  expect(group.ordered_coverage.length).toBe(state.openedProjection.unsettled_intent_count);
  const blocks = state.openedProjection.blocks;
  expect({ blocks: blocks.map(({ block_kind, text }) => [block_kind, text]), kept: blocks[0]?.manuscript_block_id,
    added: [first, second].includes(blocks[1]?.manuscript_block_id ?? first), requests: server.requests })
    .toEqual({ blocks: [["paragraph", "雨夜，风起。"], ["paragraph", "渡口无人。"]], kept: first, added: false,
      requests: [SESSION_READ, CHALLENGE, CREATION] });
});

it("puts the text on the base of the new Editor Session when another tab saves before the creation", async () => {
  const server = await prepare(undefined, false, async (workspace) => { await appendAuthorEdit(workspace, EDIT); },
    { ...REVISIONS, created: chapterRevision(THIRD_REVISION, "Base, and the text of two other tabs") });

  const state = await load(server);

  requireEditorReady(state);
  expect({ revision: state.session.base_snapshot.authoritative_head_revision_id, text: state.openedProjection.body,
    stored: sessionStorage.getItem(ACTIVE_KEY), requests: server.requests }).toEqual({ revision: THIRD_REVISION,
    text: "Base!", stored: NEW_SESSION, requests: [SESSION_READ, CHALLENGE, CREATION] });
});

it("opens a new Editor Session and keeps the text in local recovery at a load when the text after Set Current Chapter "
  + "does not fit in one Author Edit", async () => {
  const id = (index: number) => `018f0000-0000-7001-8000-0000000b${index.toString(16).padStart(4, "0")}`;
  const block = (index: number, text: string) => ({ manuscript_block_id: id(index), block_kind: "paragraph" as const,
    text });
  // A, 1,000 blocks, and D. The tab changes A and pastes 1,100 blocks after it, then joins the 1,000 blocks into the
  // last pasted block. The catch-up needs one replacement with 1,000 joins, 1,100 splits, and its text: more
  // primitives than one Author Edit can have (ADR 0136).
  const base = [block(0, "甲。"), ...Array.from({ length: 1000 }, (_, index) => block(1 + index, `第${index}段。`)),
    block(1001, "丁。")];
  const pasted = Array.from({ length: 1100 }, (_, index) => block(0x1000 + index, `新${index}。`));
  const revision = (revisionId: string) => ({ revision_id: revisionId, body: base.map(({ text }) => text).join("\n"),
    blocks: base });
  const server = await prepare(undefined, "chapter", async (workspace) => {
    const steps = [base, [block(0, "甲，雨夜。"), ...pasted, ...base.slice(1)],
      [block(0, "甲，雨夜。"), ...pasted.slice(0, -1), { ...pasted.at(-1)!, text: "新，渡口。" }, base.at(-1)!]];
    for (const [index, next] of steps.slice(1).entries()) {
      await appendAuthorEdit(workspace, { ...captureManuscriptChange(steps[index]!, next)!, inputOrigin: "selection_replacement",
        undoGroupId: UNDO_GROUP, createdAt: "2026-08-15T08:00:00.000Z" });
      // One Author Edit cannot have both records, so the second one follows the group of the first (ADR 0136).
      if (index === 0) await freezeOneIntentSubmission(workspace);
    }
  }, { base: revision(REVISION), later: revision(LATER_REVISION) });
  await leaves(server, [["甲，雨夜。", ...pasted.slice(0, -1).map(({ text }) => text), "新，渡口。", "丁。"].join("\n")]);
});

const submitted = (workspace: EditorReadyState, server: Awaited<ReturnType<typeof fakeServer>>) =>
  appendAuthorEdit(workspace, EDIT).then(() => submit(workspace, server));

// The capsule and its transport attempt commit before the send, so the group can have gone out, and its result is
// unknown (#1964). The load opens the stored Session on its own base, as a tab that stayed open does, so the text of the
// group is on the screen (#1972).
it("keeps the stored Editor Session and its input on the base of the Session at a load when its Journal has a group "
  + "that went out with no result", async () => {
  const server = await prepare(undefined, false, async (workspace: EditorReadyState) => {
    await appendAuthorEdit(workspace, EDIT);
    await commitProtectedTransportSend(workspace, await freezeOneIntentSubmission(workspace),
      { nonce: "a".repeat(64), expires_at: "2026-08-15T09:00:00.000Z" });
  });
  const records = await journalRows("intents");

  const state = await load(server);

  expect({ kind: state.kind, stored: sessionStorage.getItem(ACTIVE_KEY), requests: server.requests,
    base: state.kind === "editor-ready" ? state.session.base_snapshot.materialized_revision.revision_id : undefined })
    .toEqual({ kind: "editor-ready", stored: SESSION, requests: [SESSION_READ], base: REVISION });
  if (state.kind === "editor-ready") state.database.close();
  expect(await journalRows("intents")).toEqual(records);
});

// The same for a decision with no known result: only its retry settles it, so the page must show it (#2562).
it("keeps the stored Editor Session on the base of the Session at a load when its Journal has an unresolved Withdrawal",
  async () => {
    const server = await prepare(undefined, false, async (workspace: EditorReadyState) => {
      await requestResult(workspace.database.transaction("metadata", "readwrite").objectStore("metadata").put({
        key: `withdraw:${workspace.partition.journal_partition_id}:${LATER_REVISION}:${NEW_SNAPSHOT}`,
        settlement: "unresolved" }));
    });
    const records = await journalRows("intents");

    const state = await load(server);

    expect({ kind: state.kind, stored: sessionStorage.getItem(ACTIVE_KEY), requests: server.requests,
      base: state.kind === "editor-ready" ? state.session.base_snapshot.materialized_revision.revision_id : undefined })
      .toEqual({ kind: "editor-ready", stored: SESSION, requests: [SESSION_READ], base: REVISION });
    if (state.kind === "editor-ready") state.database.close();
    expect(await journalRows("intents")).toEqual(records);
  });

// Each case leaves work in the Journal of the stored Session that the catch-up cannot put on the current Chapter (ADR 0158).
it.each([
  ["an Author Edit that conflicted for another reason", "ownership_changed", "Base!", submitted],
  ["an Author Edit that the Server refused", "target_mismatch", "Base!", submitted],
  ["Proposal candidate input that no group revised", undefined, "Candidate!", async (workspace: EditorReadyState) => {
    await appendAuthorEdit(workspace, { kind: "candidate_selection", target: { proposal_id: PROPOSAL,
      operation_id: OPERATION, revision_id: PROPOSAL_REVISION, manuscript_block_id: BLOCK },
    expectedProposalHeads: [PROPOSAL_REVISION], priorText: "Candidate", from: 9, to: 9, text: "!",
    resultingBody: "Candidate!" });
  }],
] as const)("opens a new Editor Session and keeps the input in local recovery at a load when its Journal has %s", async (_, edit,
  text, leave) => {
  await leaves(await prepare(edit, false, leave), [text]);
});

/** A recovery row of the removal of another Chapter at the prefix of the partition, with no closed record. */
const removedChapterRow = async (workspace: EditorReadyState, server: Awaited<ReturnType<typeof fakeServer>>) => {
  const value = { disposition: "retained_from_removed_chapter", format_version: 1,
    project_scope: workspace.partition.project_scope, journal_partition_id: workspace.partition.journal_partition_id,
    chapter_id: PROPOSAL, closed_through_sequence: 0, text: "旧章。" } satisfies RemovedChapterText;
  await requestResult(workspace.database.transaction("metadata", "readwrite").objectStore("metadata")
    .put({ key: removedChapterKey(value), value }));
  await submitted(workspace, server);
};

// ADR 0135: an open candidate stopped the Author Edit of a tab that did not show the card. The Block that the edit
// names keeps the Server text, and the text of the tab for it goes to local recovery.
it.each([
  ["at a later Revision", REVISIONS, LATER_BODY, submitted, []],
  ["at the same Revision", { base: REVISIONS.base, later: REVISIONS.base }, "Base", submitted, []],
  ["with a recovery row of a removed Chapter at the prefix of the partition", REVISIONS, LATER_BODY, removedChapterRow,
    ["旧章。"]],
] as const)("opens a new Editor Session with the Server text of the Block and keeps the text of the tab in local "
  + "recovery at a load when an open candidate stopped its Author Edit, %s", async (_, revisions, text, leave,
  earlier) => {
  const server = await prepare("proposal_head_present", false, leave, revisions);
  const records = await journalRows("intents");

  const state = await load(server);

  requireEditorReady(state);
  const kept = (await readLocalRecovery(state)).filter((item) => item.disposition === "retained_from_open_proposal");
  expect({ session: state.session.editor_session.editor_session_id, stored: sessionStorage.getItem(ACTIVE_KEY),
    requests: server.requests, text: state.openedProjection.body, save: state.openedProjection.save_state,
    records: (await journalRows("intents")).length - records.length,
    kept: kept.map((item) => [item.disposition, item.text]) }).toEqual({ session: NEW_SESSION, stored: NEW_SESSION,
    requests: [SESSION_READ, CHALLENGE, CREATION], text, save: "saved", records: 0,
    kept: [["retained_from_open_proposal", "Base!"]] });
  // The next load opens the new Editor Session: the refused group left no open work.
  state.database.close();
  server.requests.length = 0;
  const next = await load(server);
  requireEditorReady(next);
  expect({ session: next.session.editor_session.editor_session_id, requests: server.requests,
    kept: (await readLocalRecovery(next)).map((item) => item.text).sort() }).toEqual({ session: NEW_SESSION,
    requests: [NEW_SESSION_READ], kept: ["Base!", ...earlier].sort() });
});

// #2389: two records of the stored Session, each below the size limit, become one catch-up above it, so the text
// goes to local recovery. 1,998 new paragraphs of 130 characters make a Chapter that the store
// holds and a request above the limit; two texts of 400,000 quotes make a Chapter above the limit of the store.
it.each([
  { name: "a request above the limit", paragraphs: 999, text: "字".repeat(130) },
  { name: "a Chapter above the limit", paragraphs: 0, text: "\"".repeat(400_000) },
])("opens a new Editor Session and keeps the text in local recovery at a load when the catch-up has $name", async ({ paragraphs, text }) => {
  const [first, second] = ["018f0000-0000-7001-8000-000000000a46", "018f0000-0000-7001-8000-000000000a47"];
  const base = [{ manuscript_block_id: first, block_kind: "paragraph" as const, text: "雨夜。" },
    { manuscript_block_id: second, block_kind: "paragraph" as const, text: "渡口。" }];
  const revisions = { base: { revision_id: REVISION, body: "雨夜。\n渡口。", blocks: base },
    later: chapterRevision(LATER_REVISION, "雨夜，风起。", first) };
  const added = (part: number) => Array.from({ length: paragraphs }, (_, index) => ({ text,
    manuscript_block_id: `018f0000-0000-7001-8000-2389${(part * 1000 + index).toString(16).padStart(8, "0")}`,
    block_kind: "paragraph" as const }));
  const steps = paragraphs === 0
    ? [base, [{ ...base[0]!, text }, base[1]!], [{ ...base[0]!, text }, { ...base[1]!, text }]]
    : [base, [...base, ...added(0)], [...base, ...added(0), ...added(1)]];
  const server = await prepare(undefined, false, async (workspace) => {
    for (const index of [0, 1]) {
      await appendAuthorEdit(workspace, { ...captureManuscriptChange(steps[index]!, steps[index + 1]!)!,
        inputOrigin: "typing", undoGroupId: UNDO_GROUP,
        createdAt: index === 0 ? "2026-08-15T08:00:00.000Z" : "2026-08-15T08:00:05.000Z" });
      // Each record goes as its own request, below the size limit, but neither went out.
      await freezeOneIntentSubmission(workspace);
    }
  }, revisions);

  await leaves(server, [steps[2]!.map((block) => block.text).join("\n")]);
});

// An open candidate stopped the edit of the first Block, and the rest of the text passes the limit of the Chapter on the
// later Revision. The list has the text one time: the whole Chapter, with no second row of the stopped Block.
it.each(["the Chapter read", "the base of the new Editor Session"])("puts all text into one row when an open candidate stopped a "
  + "part of it and the rest does not fit on %s", async (at) => {
  const id = (index: number) => `018f0000-0000-7001-8000-000000000b0${index}`;
  const block = (index: number, text: string) => ({ manuscript_block_id: id(index), block_kind: "paragraph" as const, text });
  const revision = (revisionId: string, ...texts: string[]): Revision => ({ revision_id: revisionId, body: texts.join("\n"),
    blocks: texts.map((text, index) => block(index, text)) });
  const long = "\"".repeat(400_000);
  const full = revision(THIRD_REVISION, "雨夜。", "渡口。", long);
  const base = revision(REVISION, "雨夜。", "渡口。", "无人。");
  const revisions = { base, later: at === "the Chapter read" ? { ...full, revision_id: LATER_REVISION }
    : revision(LATER_REVISION, "雨夜。", "渡口。", "无人，风起。"), ...at === "the Chapter read" ? {} : { created: full } };
  const mine = [revision(REVISION, "雨夜，灯。", "渡口。", "无人。"), revision(REVISION, "雨夜，灯。", long, "无人。")];
  const edit = (from: Revision, to: Revision, second: number) => ({ ...captureManuscriptChange(from.blocks, to.blocks)!,
    inputOrigin: "typing" as const, undoGroupId: UNDO_GROUP, createdAt: `2026-08-15T08:00:0${second}.000Z` });
  const server = await prepare("proposal_head_present", false, async (workspace, fake) => {
    await appendAuthorEdit(workspace, edit(base, mine[0]!, 0));
    await submit(workspace, fake);
    await appendAuthorEdit(workspace, edit(mine[0]!, mine[1]!, 5));
  }, revisions);

  const state = await load(server);

  requireEditorReady(state);
  const rows = (await readLocalRecovery(state)).map((item) => [item.disposition, item.text]);
  expect([state.openedProjection.body === full.body, state.openedProjection.save_state, rows.length, rows[0]?.[0], rows[0]?.[1] === mine[1]!.body])
    .toEqual([true, "saved", 1, "retained_from_earlier_journal", true]);
});
