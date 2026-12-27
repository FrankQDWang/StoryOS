import { expect, test, vi } from "vitest";

import { digestApplyAuthorEdit, type ApplyAuthorEditRequest, type ApplyAuthorEditResponse, type GetEditorSessionResponse }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { paragraphsFromPlainTextReplacement, type ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { closeKey, isOpen, requestOf, sendText, type SaveEnd } from "../../src/text-save.ts";
import type { UnsavedCandidateText, UnsavedChapterText } from "../../src/text-record.ts";
import { BLOCK, CHAPTER, EDITOR_SNAPSHOT, OWNER, PROJECT, REVISION, SESSION, jsonResponse } from "../browser-source/scenario.ts";

const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [KEY, NEXT, HEAD, OTHER, ACTION] = [id("0c1"), id("0f2"), id("0f1"), id("0e1"), "7"];
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const base = (revision: string, text: string) => ({ snapshot_id: revision === REVISION ? EDITOR_SNAPSHOT : id("0f3"), chapter_id: CHAPTER,
  project_activity_position: "1", authoritative_head_revision_id: revision, proposal_head_revision_ids: [], target_refs: [`manuscript:${CHAPTER}`],
  observed_ownership_partition: "authoritative", materialized_revision: { revision_id: revision, body: text,
    blocks: [{ manuscript_block_id: BLOCK, block_kind: "paragraph" as const, text }] },
  materialized_payload_digest: { algorithm: "sha256", profile: "p", value_hex_lowercase: "0" }, created_at: "2026-08-15T08:00:00.000Z" });
const session = { schema_id: "storyos.query.editor-session.response.v2", correlation_id: KEY, project_scope: scope,
  editor_session: { editor_session_id: SESSION, client_session_binding_ref: "b", client_session_generation: "1", client_contract_revision: "c",
    security_policy_revision: "s", opened_at: "2026-08-15T08:00:00.000Z", disposition: "active" },
  base_snapshot: base(REVISION, "Base") } as GetEditorSessionResponse;
const paragraph = (text: string, blockId = BLOCK): ManuscriptParagraph => ({ manuscript_block_id: blockId, block_kind: "paragraph", text });
const chapter = (before: readonly ManuscriptParagraph[], after: readonly ManuscriptParagraph[]): UnsavedChapterText =>
  ({ sequence: 3, key: KEY, chapter_id: CHAPTER, before, after });
const candidate: UnsavedCandidateText = { sequence: 3, key: KEY, chapter_id: CHAPTER, before: "x", after: "xy", heads: [HEAD, OTHER],
  candidate: { proposal_id: id("0d1"), operation_id: id("0d2"), revision_id: HEAD, manuscript_block_id: BLOCK } };
const letter = chapter([paragraph("Base")], [paragraph("Basea")]);
const withRequest = <Text extends UnsavedChapterText | UnsavedCandidateText>(text: Text) => ({ ...text, sent: requestOf(text, session)! });

test("gives one request of a letter in the Chapter and in a candidate, and of a letter with its deletion", () => {
  const unit = (primitive: object, from: number, to = from) => ({ normalized_primitives: [primitive],
    selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from, to } });
  const request = { command_schema: "storyos.command.apply-author-edit.request.v2", client_contract_revision: "c", security_policy_revision: "s",
    correlation_id: KEY, editor_session_id: SESSION, chapter_id: CHAPTER, expected_authoritative_revision_id: REVISION,
    expected_proposal_head_revision_ids: [], target_refs: [`manuscript:${CHAPTER}`], observed_ownership_partition: "authoritative",
    editor_contract_revision: "storyos.editor-contract.release-1.v3", undo_group_id: KEY, completed_intent_record_id: KEY, local_intent_sequence: "3" };
  const replace = { kind: "replace_block_selection", manuscript_block_id: BLOCK };
  expect([requestOf(letter, session), requestOf(candidate, session), requestOf(chapter(letter.before, letter.before), session, { freeBlock: BLOCK, takesBack: ACTION })]).toEqual([
    { ...request, author_edit_units: [unit({ ...replace, from: 4, to: 4, text: "a" }, 4)] },
    { ...request, expected_proposal_head_revision_ids: [OTHER, HEAD], proposal_target: candidate.candidate, observed_ownership_partition: "mixed",
      author_edit_units: [unit({ kind: "replace_selection", from: 1, to: 1, text: "y" }, 1)] },
    { ...request, author_edit_units: [unit({ ...replace, from: 0, to: 0, text: "" }, 0)], compensated_source_sequence: ACTION }]);
  // The same for a candidate, and no request of a text that changes nothing.
  const same = { ...candidate, after: "x" };
  expect(requestOf(same, session, { freeBlock: BLOCK })!.author_edit_units).toEqual([unit({ kind: "replace_selection", from: 0, to: 0, text: "" }, 0)]);
  expect([requestOf(chapter(letter.before, letter.before), session), requestOf(same, session)]).toEqual([undefined, undefined]);
  expect(() => requestOf(chapter([paragraph("Other")], [paragraph("Othera")]), session)).toThrow();
});

// ADR 0136: the sentence of a refused edit says "2,000 段或约 20 万字".
test("gives a request of a paste of 2,000 lines with 200,000 Chinese characters, and none of a larger one", () => {
  const pasted = (lines: number, length: number) => {
    let ids = 0;
    const text = Array.from({ length: lines }, () => "雨".repeat(length)).join("\n");
    return requestOf(chapter(letter.before, paragraphsFromPlainTextReplacement(letter.before, 0, 4, 0, 4, text,
      () => `018f0000-0000-7001-8001-${(ids += 1).toString(16).padStart(12, "0")}`)!), session);
  };
  expect([pasted(1_999, 100) !== undefined, pasted(2_001, 100), pasted(1_000, 400)]).toEqual([true, undefined, undefined]);
});

/** One request that the Server expects, and its answer. */
interface Exchange { route: string; give: (init: RequestInit, sent: ApplyAuthorEditRequest) => Response | Promise<Response> }
const SAVE = `POST /projects/${PROJECT}/manuscript/author-edits`;
const CLOSE = `POST /projects/${PROJECT}/manuscript/author-edit-outcomes/${KEY}/close`;
const READ = `GET /projects/${PROJECT}/editor-sessions/${SESSION}`;
const at = (route: string, give: Exchange["give"]): Exchange => ({ route, give });
const problem = (code: string, status: number) => () => jsonResponse({ schema_id: "storyos.problem.v1", code, message: "m" }, status);
const noNetwork = () => Promise.reject(new TypeError("Failed to fetch"));
const read = (chapterId = CHAPTER, revision = NEXT) => () => jsonResponse({ ...session, base_snapshot: { ...base(revision, "Basea"), chapter_id: chapterId } });

type Effect = ApplyAuthorEditResponse["effect"];
const applied = (body = "Basea"): Effect => ({ kind: "authoritative_applied", authoritative_revision: { revision_id: NEXT, body,
  blocks: [{ manuscript_block_id: BLOCK, block_kind: "paragraph", text: body }] }, authoritative_commit_id: id("0f4"),
author_action_sequence: ACTION, project_activity_position: "2" });
const conflict: Effect = { kind: "conflicted", reason: "stale_authoritative_head", current_authoritative_revision_id: NEXT };
const revised: Effect = { kind: "proposal_revised", proposal_revision_id: NEXT, author_action_sequence: ACTION };
/** The answer of `author_edit_response` (`author_edit.rs`) to the request `sent`. */
async function answerOf(sent: ApplyAuthorEditRequest, effect: Effect, key: string): Promise<ApplyAuthorEditResponse> {
  const head = effect.kind === "conflicted" ? NEXT : sent.expected_authoritative_revision_id;
  const saved = effect.kind === "authoritative_applied";
  return { schema_id: "storyos.command.apply-author-edit.response.v3", correlation_id: sent.correlation_id, project_scope: scope,
    command_id: id("0b1"), author_command_admission_id: id("0b2"),
    receipt: { receipt_id: id("0b3"), project_scope: scope, command_kind: "applyAuthorEdit", command_digest: await digestApplyAuthorEdit(sent),
      idempotency_key: key, producer_cause: "author_command_admission", author_command_admission_id: id("0b2"),
      expected_heads: [sent.expected_authoritative_revision_id], prior_heads: [head], resulting_heads: [saved ? NEXT : head],
      authoritative_revision_ids: saved ? [NEXT] : [], proposal_revision_ids: effect.kind === "proposal_revised" ? [NEXT] : [],
      authoritative_commit_ids: saved ? [id("0f4")] : [], author_action_sequence: "author_action_sequence" in effect ? ACTION : null,
      draft_artifact_refs: [], artifact_lifecycle_event_refs: [], condition_refs: [], result: effect.kind, created_at: "2026-08-15T08:00:00.000Z" },
    effect, completed_intent_record_id: sent.completed_intent_record_id, local_intent_sequence: sent.local_intent_sequence };
}
/** The answer of a save. The first answer of an applied save has the `state` of the Editor Session. */
const saves = (effect: Effect, { state = false, key = KEY } = {}) => at(SAVE, async (init, sent) => {
  expect([new Headers(init.headers).get("idempotency-key"), JSON.parse(String(init.body))]).toEqual([KEY, sent]);
  return jsonResponse({ ...await answerOf(sent, effect, key),
    ...state ? { editor_session_state: { editor_session: session.editor_session, base_snapshot: base(NEXT, "Basea") } } : {} });
});
const closes = (outcome: Effect | "closed", project = scope) => at(CLOSE, async (init, sent) => {
  expect(JSON.parse(String(init.body))).toEqual({ canonical_command_digest: await digestApplyAuthorEdit(sent) });
  return jsonResponse({ schema_id: "storyos.command.close-author-edit-key.response.v2", correlation_id: KEY, project_scope: project,
    outcome: outcome === "closed" ? { outcome_kind: "rejected", reason: "key_closed" }
      : { outcome_kind: "committed", response: await answerOf(sent, outcome, KEY) } });
});
const refused = at(SAVE, problem("command_target_refused", 422));
const APPLIED = { kind: "applied", action: ACTION, position: 2n };
const WITH_SESSION = { ...APPLIED, session: { ...session, base_snapshot: base(NEXT, "Basea") } };
const CONFLICTED = { kind: "conflicted", reason: "stale_authoritative_head" };

/** The ends of a text that keeps its request and its key, because the Server can have it. */
const OPEN = ["not_closed", "no_answer"];
const ENDS: Record<string, readonly [first: boolean, exchanges: readonly Exchange[], end: object | "throws"]> = {
  "an applied save": [true, [saves(applied(), { state: true })], WITH_SESSION],
  "the stored answer of an applied save": [false, [saves(applied()), at(READ, read())], WITH_SESSION],
  "an applied save, and an expired login at the read of the Editor Session": [false, [saves(applied()), at(READ, problem("authentication_required", 401))], APPLIED],
  "an applied save, and no Editor Session after a new login": [false, [saves(applied()), at(READ, problem("resource_unavailable", 404))], APPLIED],
  "an applied save, and a 429 of another hop at the read": [false, [saves(applied()), at(READ, () => new Response("slow down", { status: 429 }))], APPLIED],
  "an applied save, and no network at the read": [false, [saves(applied()), at(READ, noNetwork)], APPLIED],
  "an applied save, and an Editor Session of another Chapter": [false, [saves(applied()), at(READ, read(id("004")))], APPLIED],
  "an applied save, and an Editor Session at another Revision": [false, [saves(applied()), at(READ, read(CHAPTER, HEAD))], APPLIED],
  "an applied save, and an Editor Session with no base": [false, [saves(applied()), at(READ, () => jsonResponse({}))], APPLIED],
  "a save that changes nothing": [true, [saves({ kind: "no_effect", reason: "content_unchanged" })], { kind: "no_effect" }],
  "a conflict": [true, [saves(conflict)], CONFLICTED],
  "a refusal with a Receipt": [true, [saves({ kind: "refused", reason: "chapter_too_large" })], { kind: "refused" }],
  "a first send that StoryOS refuses": [true, [refused], { kind: "not_taken" }],
  "a repeat that StoryOS refuses, and the key closes": [false, [refused, closes("closed")], { kind: "closed" }],
  "a repeat that StoryOS refuses, and the save has a conflict": [false, [refused, closes(conflict)], CONFLICTED],
  "a repeat that StoryOS refuses, and the save applied": [false, [refused, closes(applied()), at(READ, read())], WITH_SESSION],
  "a repeat that StoryOS refuses, and the close is refused too": [false, [refused, at(CLOSE, problem("authentication_required", 401))], { kind: "not_closed" }],
  "a repeat that StoryOS refuses, and no answer of the close": [false, [refused, at(CLOSE, noNetwork)], { kind: "no_answer" }],
  "a repeat that StoryOS refuses, and the close of another Project": [false, [refused, closes("closed", { ...scope, project_id: id("005") })], "throws"],
  "no network": [true, [at(SAVE, noNetwork)], { kind: "no_answer" }],
  "a Server fault": [true, [at(SAVE, problem("internal_error", 503))], { kind: "no_answer" }],
  "a 429 of another hop": [true, [at(SAVE, () => new Response("slow down", { status: 429 }))], { kind: "no_answer" }],
  "a page of a proxy": [true, [at(SAVE, () => new Response("<html>", { status: 200 }))], { kind: "no_answer" }],
  "the answer of another key": [true, [saves(applied(), { key: NEXT })], "throws"],
  "an applied save with another text": [true, [saves(applied("Baseb"))], "throws"],
};
/** Sends to a Server that takes only the requests of `exchanges` in their order, and gives the end with the routes that came. */
async function run<Text extends UnsavedChapterText | UnsavedCandidateText>(text: Text, exchanges: readonly Exchange[],
  send: (text: Text & { sent: ApplyAuthorEditRequest }, options: Parameters<typeof closeKey>[1]) => Promise<SaveEnd>) {
  const routes: string[] = [];
  const sent = withRequest(text);
  const fetchImpl: typeof fetch = async (url, init = {}) => {
    routes.push(`${init.method ?? "GET"} ${new URL(String(url)).pathname.slice("/api/v1".length)}`);
    const exchange = exchanges[routes.length - 1];
    if (exchange === undefined || exchange.route !== routes.at(-1)) throw new Error(`The Server has no answer for ${routes.at(-1)}`);
    return exchange.give(init, sent.sent);
  };
  const end = await send(sent, { baseUrl: "http://localhost", scope, fetchImpl, cryptoImpl: crypto, session }).catch(() => "throws" as const);
  expect(routes).toEqual(exchanges.map(({ route }) => route));
  return end;
}
test.each(Object.entries(ENDS))("gives the end of %s", async (_name, [first, exchanges, end]) => {
  const got = await run(letter, exchanges, (text, options) => sendText(text, { ...options, first }));
  if (typeof got === "string") {
    expect(got).toBe(end);
    return;
  }
  const { error: _error, ...plain } = { error: undefined, ...got };
  expect(plain).toEqual(end);
  expect(isOpen(got)).toBe(OPEN.includes(got.kind));
});

test("gives the end of an applied save when the read of the Editor Session has no answer in time", async () => {
  vi.useFakeTimers();
  try {
    let reads = 0;
    const end = run(letter, [saves(applied()), at(READ, () => { reads += 1; return new Promise<Response>(() => {}); })],
      (text, options) => sendText(text, { ...options, first: false }));
    await vi.waitUntil(() => reads === 1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await end).toEqual(APPLIED);
  } finally {
    vi.useRealTimers();
  }
});

test.each([["first", [saves(revised, { state: true })]], ["stored", [saves(revised), at(READ, read())]]] as const)(
  "gives the new Revision of a candidate, and the Editor Session, from the %s answer", async (_name, exchanges) => {
  expect(await run(candidate, exchanges, (text, options) => sendText(text, { ...options, first: true })))
    .toEqual({ kind: "revised", action: ACTION, revision: NEXT, session: WITH_SESSION.session });
});

test("closes the key of a text before the text goes to another place, and takes the result that the Server has", async () => {
  expect(await run(letter, [closes("closed")], closeKey)).toEqual({ kind: "closed" });
  expect(await run(letter, [closes(applied())], (text, { session: _none, ...options }) => closeKey(text, options))).toEqual(APPLIED);
});
