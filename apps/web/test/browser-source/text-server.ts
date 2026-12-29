import { digestApplyAuthorEdit, type ApplyAuthorEditRequest, type ApplyAuthorEditResponse, type AuthorEditPrimitive,
  type AuthorEditProposalTarget, type GetEditorSessionResponse, type ManuscriptBlock }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { applyAuthorEditPrimitive } from "../../src/author-edit-primitive.ts";
import { flattenChapterBody, type ManuscriptParagraph } from "../../src/manuscript-doc.ts";
import type { TextReads } from "../../src/texts-view.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, createBrowserScenario, jsonResponse } from "./scenario.ts";

let ids = 0;
const mint = () => `018f0000-0000-7001-9000-${(ids += 1).toString(16).padStart(12, "0")}`;
type Effect = ApplyAuthorEditResponse["effect"];
type Revision = { revision: string; blocks: ManuscriptBlock[] };
export const paragraph = (text: string, blockId = BLOCK): ManuscriptBlock => ({ manuscript_block_id: blockId, block_kind: "paragraph", text });
export type Kind = "save" | "close" | "session" | "chapters" | "text" | "candidate" | "blocks";
/** No answer comes to the page. With `lost`, the Server does its work first. */
export const offline = () => Promise.reject(new TypeError("Failed to fetch"));
export const lost = async (work: () => Promise<Response>) => { await work(); return offline(); };
export const problem = (code: string, status: number) => async () => jsonResponse({ schema_id: "storyos.problem.v1", code, message: "m" }, status);

/** A Server with the text of one Project. It takes a key one time and gives its Receipt to each repeat (ADR 0159). */
export function createTextServer(projectId = PROJECT) {
  const scope = { owner_user_id: OWNER, project_id: projectId };
  const chapters = new Map<string, Revision>([[CHAPTER, { revision: mint(), blocks: [paragraph("Base")] }]]);
  const candidates = new Map<string, { target: AuthorEditProposalTarget; text: string }>();
  const results = new Map<string, ApplyAuthorEditResponse | "closed">();
  let [position, action] = [0, 0];
  const base = (chapterId: string): GetEditorSessionResponse["base_snapshot"] => {
    const { revision, blocks } = chapters.get(chapterId)!;
    return { ...createBrowserScenario().session.base_snapshot, chapter_id: chapterId, project_activity_position: String(position),
      authoritative_head_revision_id: revision, target_refs: [`manuscript:${chapterId}`],
      materialized_revision: { revision_id: revision, body: flattenChapterBody(blocks), blocks } };
  };
  const sessions = new Map<string, GetEditorSessionResponse>();
  const newSession = (chapterId = CHAPTER) => {
    const editorSessionId = mint();
    const created = { ...createBrowserScenario().session, project_scope: scope, schema_id: "storyos.query.editor-session.response.v2",
      editor_session: { ...createBrowserScenario().session.editor_session, editor_session_id: editorSessionId },
      base_snapshot: base(chapterId) } as GetEditorSessionResponse;
    sessions.set(editorSessionId, created);
    return created;
  };
  let session = newSession();
  const write = (chapterId: string, blocks: ManuscriptBlock[]) => {
    position += 1;
    chapters.set(chapterId, { revision: mint(), blocks });
  };
  const effectOf = (request: ApplyAuthorEditRequest): Effect => {
    const chapter = chapters.get(request.chapter_id);
    const target = request.proposal_target;
    const primitives = request.author_edit_units.flatMap((unit) => unit.normalized_primitives) as AuthorEditPrimitive[];
    if (chapter === undefined) return { kind: "refused", reason: "target_mismatch" };
    const conflict = (reason: "stale_authoritative_head" | "proposal_head_present"): Effect =>
      ({ kind: "conflicted", reason, current_authoritative_revision_id: chapter.revision });
    if (chapter.revision !== request.expected_authoritative_revision_id) return conflict("stale_authoritative_head");
    // `load_chapter_proposal_heads`: an edit of a candidate names each open head, and an edit of the Chapter the ones of its Blocks.
    const heads = [...candidates.values()].filter((item) => target != null
      || request.expected_proposal_head_revision_ids.includes(item.target.revision_id)
      || JSON.stringify(primitives).includes(item.target.manuscript_block_id!)).map((item) => item.target.revision_id).sort();
    if (String(heads) !== String(request.expected_proposal_head_revision_ids)) return conflict("proposal_head_present");
    if (target != null) {
      const candidate = candidates.get(target.operation_id)!;
      const before = candidate.text;
      for (const { from, to, text } of primitives as { from: number; to: number; text: string }[]) {
        candidate.text = candidate.text.slice(0, from) + text + candidate.text.slice(to);
      }
      if (candidate.text === before) return { kind: "no_effect", reason: "content_unchanged" };
      candidate.target = { ...candidate.target, revision_id: mint() };
      return { kind: "proposal_revised", proposal_revision_id: candidate.target.revision_id, author_action_sequence: String(action += 1) };
    }
    const blocks = chapter.blocks.map((block) => ({ ...block }));
    for (const primitive of primitives) applyAuthorEditPrimitive(blocks, primitive);
    if (JSON.stringify(blocks) === JSON.stringify(chapter.blocks) && request.compensated_source_sequence == null) {
      return { kind: "no_effect", reason: "content_unchanged" };
    }
    write(request.chapter_id, blocks);
    return { kind: "authoritative_applied", authoritative_commit_id: mint(), author_action_sequence: String(action += 1),
      project_activity_position: String(position),
      authoritative_revision: { revision_id: chapters.get(request.chapter_id)!.revision, body: flattenChapterBody(blocks), blocks } };
  };
  const requests: { key: string; request: ApplyAuthorEditRequest }[] = [];
  const save = async (key: string, request: ApplyAuthorEditRequest): Promise<Response> => {
    const known = results.get(key);
    if (known === "closed") return problem("command_not_applied", 422)();
    if (known !== undefined) return jsonResponse(known);
    if (sessions.get(request.editor_session_id)?.base_snapshot.chapter_id !== request.chapter_id) return problem("resource_unavailable", 409)();
    const effect = server.gives ?? effectOf(request);
    server.gives = undefined;
    const applied = effect.kind === "authoritative_applied";
    const own = sessions.get(request.editor_session_id)!;
    const saved = applied ? { ...own, base_snapshot: base(request.chapter_id) } : own;
    sessions.set(request.editor_session_id, saved);
    if (session === own) session = saved;
    const heads = [request.expected_authoritative_revision_id];
    const next = applied ? [effect.authoritative_revision.revision_id] : [];
    const admission = mint();
    const response = { schema_id: "storyos.command.apply-author-edit.response.v3", correlation_id: request.correlation_id, project_scope: scope,
      command_id: mint(), author_command_admission_id: admission, completed_intent_record_id: request.completed_intent_record_id,
      local_intent_sequence: request.local_intent_sequence, effect,
      receipt: { receipt_id: mint(), project_scope: scope, command_kind: "applyAuthorEdit", command_digest: await digestApplyAuthorEdit(request),
        idempotency_key: key, producer_cause: "author_command_admission", author_command_admission_id: admission, expected_heads: heads,
        prior_heads: heads, resulting_heads: applied ? next : heads, authoritative_revision_ids: next,
        proposal_revision_ids: effect.kind === "proposal_revised" ? [effect.proposal_revision_id] : [],
        authoritative_commit_ids: applied ? [effect.authoritative_commit_id] : [],
        author_action_sequence: "author_action_sequence" in effect ? effect.author_action_sequence : null, draft_artifact_refs: [],
        artifact_lifecycle_event_refs: [], condition_refs: [], result: effect.kind, created_at: "2026-08-15T08:00:00.000Z" } } as ApplyAuthorEditResponse;
    results.set(key, response);
    // Only the first answer has the state of the Editor Session (ADR 0106).
    return jsonResponse({ ...response, ...applied || effect.kind === "proposal_revised"
      ? { editor_session_state: { editor_session: saved.editor_session, base_snapshot: saved.base_snapshot } } : {} });
  };
  const server = {
    scope, chapters, candidates, requests, newSession, write,
    /** The requests that this Server does not know. Each test expects none. */
    unknown: [] as string[],
    /** The Editor Session that an open gives: a new one when another browser or a decision changed the Chapter. */
    open(chapterId = CHAPTER): GetEditorSessionResponse {
      const { chapter_id: shown, authoritative_head_revision_id: revision } = session.base_snapshot;
      if (shown !== chapterId || revision !== chapters.get(chapterId)!.revision) session = newSession(chapterId);
      return session;
    },
    /** The effect of the next save, in place of the one that the Server finds. */
    gives: undefined as Effect | undefined,
    /** What the network does with a request. */
    on: (async (_kind, work) => work()) as (kind: Kind, work: () => Promise<Response>) => Promise<Response>,
    text: (chapterId = CHAPTER) => flattenChapterBody(chapters.get(chapterId)?.blocks ?? []),
    fetchImpl: (async (input, init) => {
      const route = `${init?.method ?? "GET"} ${new URL(String(input)).pathname.replace(`/api/v1/projects/${projectId}/`, "")}`;
      const key = /^POST manuscript\/author-edit-outcomes\/([^/]+)\/close$/.exec(route)?.[1];
      const read = sessions.get(/^GET editor-sessions\/([^/]+)$/.exec(route)?.[1] ?? "");
      const operation = /^GET test-candidate\/([^/]+)$/.exec(route)?.[1];
      if (route === "POST manuscript/author-edits") {
        return server.on("save", async () => {
          const sent = { key: new Headers(init?.headers).get("idempotency-key")!, request: JSON.parse(String(init?.body)) as ApplyAuthorEditRequest };
          requests.push(sent);
          return save(sent.key, sent.request);
        });
      }
      if (key !== undefined) {
        return server.on("close", async () => {
          const known = results.get(key) ?? "closed";
          results.set(key, known);
          return jsonResponse({ schema_id: "storyos.command.close-author-edit-key.response.v2", correlation_id: key, project_scope: scope,
            outcome: known === "closed" ? { outcome_kind: "rejected", reason: "key_closed" }
              : { outcome_kind: "committed", response: known } });
        });
      }
      if (read !== undefined) return server.on("session", async () => jsonResponse(sessions.get(read.editor_session.editor_session_id)));
      if (route === "GET test-blocks") {
        return server.on("blocks", async () => jsonResponse([...candidates.values()].map(({ target }) => target.manuscript_block_id)));
      }
      if (operation !== undefined) {
        return server.on("candidate", async () => {
          const item = candidates.get(operation);
          return jsonResponse(item === undefined ? null : { revision: item.target.revision_id, text: item.text,
            heads: [...candidates.values()].map(({ target }) => target.revision_id).sort() });
        });
      }
      if (route === "GET test-chapters") return server.on("chapters", async () => jsonResponse([...chapters.keys()]));
      const textOf = /^GET test-text\/([^/]+)$/.exec(route)?.[1];
      if (textOf !== undefined) return server.on("text", async () => jsonResponse(chapters.get(textOf)!.blocks));
      server.unknown.push(route);
      throw new Error(`The Server has no answer for ${route}`);
    }) as typeof fetch,
    reads: {
      openBlocks: async (_chapterId, fetchImpl) => new Set(await testRead(fetchImpl, "blocks") as string[]),
      candidate: async ({ operation_id: operation }, fetchImpl) => (await testRead(fetchImpl, `candidate/${operation}`) ?? undefined) as
        Awaited<ReturnType<TextReads["candidate"]>>,
      chapters: async (fetchImpl) => new Set(await testRead(fetchImpl, "chapters") as string[]),
      blocks: async (chapterId, fetchImpl) => await testRead(fetchImpl, `text/${chapterId}`) as ManuscriptParagraph[],
    } satisfies TextReads as TextReads,
  };
  /** A read of the page. An answer that is no success is the error of the client. */
  const testRead = async (fetchImpl: typeof fetch, name: string): Promise<unknown> => {
    const response = await fetchImpl(`http://localhost/api/v1/projects/${projectId}/test-${name}`);
    const body = await response.json();
    if (!response.ok) throw new Error(body.code);
    return body;
  };
  return server;
}
export type TextServer = ReturnType<typeof createTextServer>;
