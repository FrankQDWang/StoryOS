import { expect, test } from "vitest";

import { digestApplyAuthorEdit, type ApplyAuthorEditRequest, type GetEditorSessionResponse }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { paragraphsFromPlainTextReplacement, type ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import { closeKey, isOpen, requestOf, sendText, type SaveEnd } from "../../src/text-save.ts";
import type { UnsavedCandidateText, UnsavedChapterText } from "../../src/text-record.ts";
import { BLOCK, CHAPTER, EDITOR_SNAPSHOT, OWNER, PROJECT, REVISION, SESSION, createAppliedAuthorEditResponse, jsonResponse }
  from "../browser-source/scenario.ts";

const id = (suffix: string) => `018f0000-0000-7001-8000-000000000${suffix}`;
const [KEY, NEXT, HEAD, ACTION] = [id("0c1"), id("0f2"), id("0f1"), "7"];
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const base = (revision: string, text: string) => ({ snapshot_id: revision === REVISION ? EDITOR_SNAPSHOT : id("0f3"), chapter_id: CHAPTER,
  project_activity_position: "1", authoritative_head_revision_id: revision, proposal_head_revision_ids: [], target_refs: [CHAPTER],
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
const candidate: UnsavedCandidateText = { sequence: 3, key: KEY, chapter_id: CHAPTER, before: "x", after: "xy", heads: [HEAD],
  candidate: { proposal_id: id("0d1"), operation_id: id("0d2"), revision_id: HEAD, manuscript_block_id: BLOCK } };
const letter = chapter([paragraph("Base")], [paragraph("Basea")]);
const withRequest = <Text extends UnsavedChapterText | UnsavedCandidateText>(text: Text) => ({ ...text, sent: requestOf(text, session)! });

test("gives one request of a letter in the Chapter and in a candidate, and of a letter with its deletion", () => {
  const unit = (primitive: object, from: number, to = from) => ({ normalized_primitives: [primitive],
    selection_snapshot: { coordinate_profile: "storyos.editor.utf16-code-unit.v1", from, to } });
  const request = { command_schema: "storyos.command.apply-author-edit.request.v2", client_contract_revision: "c", security_policy_revision: "s",
    correlation_id: KEY, editor_session_id: SESSION, chapter_id: CHAPTER, expected_authoritative_revision_id: REVISION,
    expected_proposal_head_revision_ids: [], target_refs: [CHAPTER], observed_ownership_partition: "authoritative",
    editor_contract_revision: "storyos.editor-contract.release-1.v3", undo_group_id: KEY, completed_intent_record_id: KEY, local_intent_sequence: "3" };
  const replace = { kind: "replace_block_selection", manuscript_block_id: BLOCK };
  expect([requestOf(letter, session), requestOf(candidate, session), requestOf(chapter(letter.before, letter.before), session, { freeBlock: BLOCK, takesBack: ACTION })]).toEqual([
    { ...request, author_edit_units: [unit({ ...replace, from: 4, to: 4, text: "a" }, 4)] },
    { ...request, expected_proposal_head_revision_ids: [HEAD], proposal_target: candidate.candidate, observed_ownership_partition: "mixed",
      author_edit_units: [unit({ kind: "replace_selection", from: 1, to: 1, text: "y" }, 1)] },
    { ...request, author_edit_units: [unit({ ...replace, from: 0, to: 0, text: "" }, 0)], compensated_source_sequence: ACTION }]);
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

const problem = (code: string, status: number) => () => Promise.resolve(jsonResponse({ schema_id: "storyos.problem.v1", code, message: "m" }, status));
type Answer = (request: ApplyAuthorEditRequest) => Promise<Response>;
type Changes = { result?: string; effect?: object; key?: string; body?: string };
const answer = ({ result = "authoritative_applied", effect, key = KEY, body = "Basea" }: Changes = {}, state = false): Answer => async (request) => {
  const applied = createAppliedAuthorEditResponse({ request: request as never, body, idempotencyKey: key, authoritativeRevisionId: NEXT,
    projectActivityPosition: ACTION, commandDigest: await digestApplyAuthorEdit(request) });
  const action = result === "authoritative_applied" || result === "proposal_revised" ? ACTION : null;
  return jsonResponse({ ...applied, schema_id: "storyos.command.apply-author-edit.response.v3", effect: effect ?? applied.effect,
    receipt: { ...applied.receipt, result, author_action_sequence: action },
    ...state ? { editor_session_state: { editor_session: session.editor_session, base_snapshot: base(NEXT, body) } } : {} });
};
const closed = (outcome: object | Answer): Answer => async (request) => jsonResponse({ schema_id: "storyos.command.close-author-edit-key.response.v1",
  correlation_id: KEY, project_scope: scope, outcome: typeof outcome === "function"
    ? { outcome_kind: "committed", response: await (await outcome(request)).json() } : outcome });
const rejected = closed({ outcome_kind: "rejected", reason: "challenge_expired_unconsumed" });
const noNetwork: Answer = () => Promise.reject(new TypeError("Failed to fetch"));
const refused = problem("command_target_refused", 422);
const conflict: Changes = { result: "conflicted", effect: { kind: "conflicted", reason: "stale_authoritative_head", current_authoritative_revision_id: NEXT } };
const revised: Changes = { result: "proposal_revised", effect: { kind: "proposal_revised", proposal_revision_id: NEXT, author_action_sequence: ACTION } };
const APPLIED = { kind: "applied", action: ACTION };

/** The ends of a text that keeps its request and its key, because the Server can have it. */
const OPEN = ["not_closed", "no_answer"];
const ENDS: Record<string, readonly [first: boolean, answers: readonly Answer[], end: Partial<SaveEnd> | "throws"]> = {
  "an applied save": [true, [answer({}, true)], { ...APPLIED, session: { ...session, base_snapshot: base(NEXT, "Basea") } } as never],
  "the stored answer of an applied save, with a read of the Editor Session": [false, [answer(), () => Promise.resolve(jsonResponse({ ...session, base_snapshot: base(NEXT, "Basea") }))],
    { ...APPLIED, session: { ...session, base_snapshot: base(NEXT, "Basea") } } as never],
  "an applied save, and no answer of the read of the Editor Session": [false, [answer(), noNetwork], { kind: "no_answer" }],
  "a save that changes nothing": [true, [answer({ result: "no_effect", effect: { kind: "no_effect", reason: "content_unchanged" } })], { kind: "no_effect" }],
  "a conflict": [true, [answer(conflict)], { kind: "conflicted", reason: "stale_authoritative_head" }],
  "a refusal with a Receipt": [true, [answer({ result: "refused", effect: { kind: "refused", reason: "chapter_too_large" } })], { kind: "refused" }],
  "a first send that StoryOS refuses": [true, [refused], { kind: "not_taken" }],
  "a repeat that StoryOS refuses, and the key closes": [false, [refused, rejected], { kind: "closed" }],
  "a repeat that StoryOS refuses, and the save has a conflict": [false, [refused, closed(answer(conflict))], { kind: "conflicted" }],
  "a repeat that StoryOS refuses, and the close is refused too": [false, [refused, problem("authentication_required", 401)], { kind: "not_closed" }],
  "a repeat that StoryOS refuses, and no answer of the close": [false, [refused, noNetwork], { kind: "no_answer" }],
  "no network": [true, [noNetwork], { kind: "no_answer" }],
  "a Server fault": [true, [problem("internal_error", 503)], { kind: "no_answer" }],
  "a 429 of another hop": [true, [() => Promise.resolve(new Response("slow down", { status: 429 }))], { kind: "no_answer" }],
  "a page of a proxy": [true, [() => Promise.resolve(new Response("<html>", { status: 200 }))], { kind: "no_answer" }],
  "the answer of another key": [true, [answer({ key: NEXT })], "throws"],
  "an applied save with another text": [true, [answer({ body: "Baseb" })], "throws"],
};
/** Sends to a Server that gives `answers`, and gives the end with the requests. */
async function run(answers: readonly Answer[], send: (options: Parameters<typeof closeKey>[1]) => Promise<SaveEnd>) {
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (url, init) => {
    requests.push(`${init?.method ?? "GET"} ${String(url).split("/api/v1").at(-1)}`);
    return answers[requests.length - 1]!(letter.sent as never ?? withRequest(letter).sent);
  };
  const end = await send({ baseUrl: "http://localhost", scope, fetchImpl, cryptoImpl: crypto, session }).catch(() => "throws" as const);
  return { end, requests };
}
test.each(Object.entries(ENDS))("gives the end of %s", async (_name, [first, answers, end]) => {
  const { end: got, requests } = await run(answers, (options) => sendText(withRequest(letter), first, options));
  if (typeof end === "string") expect(got).toBe(end);
  else expect(got).toMatchObject(end);
  if (typeof got === "object") expect(isOpen(got)).toBe(OPEN.includes(got.kind));
  expect(requests).toHaveLength(answers.length);
});

test("gives the new Revision of a candidate", async () => {
  const text = withRequest(candidate);
  const fetchImpl: typeof fetch = () => answer(revised)(text.sent);
  expect(await sendText(text, true, { baseUrl: "http://localhost", scope, fetchImpl, cryptoImpl: crypto, session }))
    .toEqual({ kind: "revised", action: ACTION, revision: NEXT });
});

test("closes the key of a text before the text goes to another place, and takes the result that the Server has", async () => {
  const text = withRequest(letter);
  const { session: _session, ...applied } = { ...APPLIED, session };
  expect(await run([rejected], (options) => closeKey(text, options))).toEqual({ end: { kind: "closed" },
    requests: [`POST /projects/${PROJECT}/manuscript/author-edit-outcomes/${KEY}/close`] });
  expect((await run([closed(answer())], ({ session: _none, ...options }) => closeKey(text, options))).end).toEqual(applied);
});
