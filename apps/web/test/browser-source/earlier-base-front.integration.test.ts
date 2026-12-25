// ADR 0107: a tab that comes to the front shows the later Revision of another tab, with its own input on it.
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import setCurrentChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/set-current-chapter.json";
import openProposalsFixture
  from "../../../../generated/golden-wire/storyos-public-release-1/list-chapter-open-proposals.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import statisticsFixture
  from "../../../../generated/golden-wire/storyos-public-release-1/get-statistics.json";
import { digestApplyAuthorEdit } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import type { ChallengeAdmissionTimers } from "../../src/challenge-admission-wait.ts";
import { clientRevisions, scanClosedTabs } from "../../src/closed-tab-work.ts";
import { releaseEditorSession } from "../../src/editor-session-lock.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd, manuscriptBody, manuscriptEditor, manuscriptIsEditable }
  from "../support/manuscript-surface.ts";
import {
  CHAPTER, OWNER, PROJECT, REVISION, SESSION, closeTrackedDatabases, createAppliedAuthorEditResponse,
  createBrowserScenario, deleteJournal, emptyActivityStream, jsonResponse, requestHeaders, requestResult,
  requireRequestBody, trackDatabase,
} from "./scenario.ts";
import { searchManuscriptFor } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";

const LATER_REVISION = "018f0000-0000-7001-8000-000000000a61";
const NEW_SESSION = "018f0000-0000-7001-8000-000000000a62";
const [FIRST, SECOND] = ["018f0000-0000-7001-8000-000000000a63", "018f0000-0000-7001-8000-000000000a64"];
const CHAPTER_B = "018f0000-0000-7001-8000-000000000a65";
const CHAPTER_C = "018f0000-0000-7001-8000-000000000a6b";
const ACTIVE_KEY = `active_session:${OWNER}:${PROJECT}`;
const AUTHOR_EDIT = `POST /api/v1/projects/${PROJECT}/manuscript/author-edits`;
const CHAPTER_READ = `GET /api/v1/projects/${PROJECT}/chapters/${CHAPTER}`;
const PROJECT_READ = `GET /api/v1/projects/${PROJECT}`;
// Each return to the front also reads the Project list, for a delete in another browser (ADR 0120).
const LIST_READ = "GET /api/v1/projects";
const CHAPTER_B_READ = `GET /api/v1/projects/${PROJECT}/chapters/${CHAPTER_B}`;
const CREATION = `POST /api/v1/projects/${PROJECT}/editor-sessions`;
const CHALLENGE = `POST /api/v1/projects/${PROJECT}/anti-forgery-challenges`;
const OUTCOME = `GET /api/v1/projects/${PROJECT}/manuscript/author-edit-outcomes/`;
const SWITCH = `PUT /api/v1/projects/${PROJECT}/current-chapter`;
const SESSION_READ = `GET /api/v1/projects/${PROJECT}/editor-sessions/${SESSION}`;
const scenario = createBrowserScenario();

const APPLIED_REVISION = "018f0000-0000-7001-8000-000000000a66";
type Revision = ReturnType<typeof revision>;
const revision = (revisionId: string, first: string, second = "渡口。") => ({ revision_id: revisionId,
  body: `${first}\n${second}`, blocks: [{ manuscript_block_id: FIRST, block_kind: "paragraph" as const, text: first },
    { manuscript_block_id: SECOND, block_kind: "paragraph" as const, text: second }] });
const BASE = revision(REVISION, "雨夜。");
const LATER = revision(LATER_REVISION, "雨夜，风起。");
const LATEST = revision("018f0000-0000-7001-8000-000000000a6a", "雨夜，风停。");
const REVISION_B = "018f0000-0000-7001-8000-000000000a68";
const BLOCK_B = "018f0000-0000-7001-8000-000000000a69";
const IN_B: Revision = { revision_id: REVISION_B, body: "乙章。",
  blocks: [{ manuscript_block_id: BLOCK_B, block_kind: "paragraph", text: "乙章。" }] };

afterEach(async () => {
  document.body.replaceChildren();
  sessionStorage.removeItem(ACTIVE_KEY);
  await deleteJournal(scenario.journalName);
});

async function sha256(text: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** A gate that holds a response until the test opens it. */
function gate() {
  let open = () => {};
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return { opened, open: () => { open(); } };
}

/** The answer of the fake Server to an outcome Query. */
type Outcome = "committed" | "rejected" | "still_unknown" | "unavailable";

/**
 * A fake Server of one Project. The Chapter starts at the base Revision, and `writeInOtherTab` gives it a later
 * Revision of another tab. An Author Edit on an earlier Revision gets `stale_authoritative_head`. With `applies`, an
 * Author Edit on the current Revision of this tab (the base, or a Revision of `applies`) applies and gives the next
 * Revision of `applies`; else it gets no response, so the test sees that it went out. A Command Challenge waits for
 * `gates.challenge`, when the test gives it. With `readHeadAtRequest`, a
 * Chapter read gives the head at its request, before its gate. The first creation gives the Editor Session on the base, the second one a new Editor Session on the
 * current Revision. A Chapter read waits for `gates.chapter`, a Project read for `gates.project`, an Author Edit on
 * the base for `gates.edit`, and a creation after the first for `gates.creation`, when the test gives them.
 * Each Set Current Chapter first runs the next action of `beforeSwitch`, and each Project read the next action of
 *  `beforeProjectRead`. With `conflict`, an Author Edit on the current Revision gets that conflict. With `lostResponse`,
 * an Author Edit that applies gets no response. The outcome Query of an Author Edit that went out gets the answer of
 * `outcome`: the applied response, no Admission, a result that is still unknown, or a 503; with no `outcome`, it gets
 * no response. It records each request, and the body and the idempotency key of each Author Edit. It records and throws
 * on each request that it does not serve.
 */
function fakeServer(applies?: Revision | Revision[]) {
  const own = applies === undefined ? [] : Array.isArray(applies) ? [...applies] : [applies];
  const chain = new Set([REVISION, ...own.map((applied) => applied.revision_id)]);
  const requests: string[] = [];
  const unexpected: string[] = [];
  const switches: unknown[] = [];
  const edits: Record<string, unknown>[] = [];
  const keys: string[] = [];
  // `unavailable` names the exact requests that the Server answers with 503, and `refused` those that it answers with
  // 404, one time for each entry.
  const hooks: { beforeSwitch: (() => void)[]; beforeProjectRead: (() => void)[]; readHeadAtRequest?: boolean;
    conflict?: "ownership_changed" | "proposal_head_present"; refusal?: "target_mismatch"; lostResponse?: boolean; outcome?: Outcome; unavailable: string[];
    refused: string[] } = { beforeSwitch: [], beforeProjectRead: [], unavailable: [], refused: [] };
  // The response of the applied Author Edit that did not come back, for the outcome Query.
  let lost: unknown;
  const gates: { chapter?: Promise<void>; project?: Promise<void>; edit?: Promise<void>; creation?: Promise<void>;
    challenge?: Promise<void> } = {};
  // The head of the Chapter and the base of the stored Editor Session, with their activity positions.
  // `storedChapter` is the Chapter of the base of the stored Editor Session on the Server.
  const world = { head: BASE, position: 0, stored: BASE, storedPosition: 0, current: CHAPTER,
    storedChapter: CHAPTER as string };
  // One Editor Session response for each Editor Session and base, so a read gives the response of the creation. Each
  // move of a base gives a new Snapshot, also on the same Revision, as the Server does.
  const sessions = new Map<string, Promise<unknown>>();
  const session = (editorSessionId: string, at: Revision, position: number, chapterId = CHAPTER) => {
    const key = `${editorSessionId}:${at.revision_id}:${position}`;
    if (!sessions.has(key)) {
      sessions.set(key, sha256(at.body).then((digest) => ({ ...scenario.session,
        editor_session: { ...scenario.session.editor_session, editor_session_id: editorSessionId },
        base_snapshot: { ...scenario.session.base_snapshot, snapshot_id: crypto.randomUUID(), chapter_id: chapterId,
          target_refs: [`manuscript:${chapterId}`],
          project_activity_position: String(position), authoritative_head_revision_id: at.revision_id,
          materialized_revision: at, materialized_payload_digest: {
            ...scenario.session.base_snapshot.materialized_payload_digest, value_hex_lowercase: digest } } })));
    }
    return sessions.get(key)! as Promise<typeof scenario.session>;
  };
  // Each step of the fake Project is a Forward Author Action, so the Author Undo frontier is the latest position.
  const frontier = (position: number) => position > 0 ? { author_undo_frontier_sequence: String(position) } : {};
  let creations = 0;
  // A Project whose last Chapter went has no Current Chapter.
  const openState = () => world.current === "" ? { kind: "empty" as const }
    : { kind: "current_chapter" as const, current_chapter_id: world.current };
  const fetchImpl: typeof fetch = async (input, init) => {
    const route = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(route);
    if (hooks.unavailable.includes(route)) {
      hooks.unavailable.splice(hooks.unavailable.indexOf(route), 1);
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "service_unavailable", message: "Unavailable." }, 503);
    }
    if (hooks.refused.includes(route)) {
      hooks.refused.splice(hooks.refused.indexOf(route), 1);
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Unavailable." },
        404);
    }
    const project = `/api/v1/projects/${PROJECT}`;
    if (route === "GET /api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (route === "GET /api/v1/projects") {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000013", owner_user_id: OWNER,
        projects: [{ project_scope: { owner_user_id: OWNER, project_id: PROJECT }, title: "Project A", revision: "1",
          open: openState() }] });
    }
    if (route === PROJECT_READ) {
      await gates.project;
      hooks.beforeProjectRead.shift()?.();
      return jsonResponse({ ...scenario.project, project: { ...scenario.project.project, open: openState() } });
    }
    if (route === `GET ${project}/chapters/${CHAPTER_B}`) {
      return jsonResponse({ ...scenario.chapter, project_activity_position: String(world.position),
        chapter: { ...scenario.chapter.chapter, chapter_id: CHAPTER_B, title: "Chapter B", current_revision: IN_B } });
    }
    if (route === `PUT ${project}/current-chapter`) {
      const input = requireRequestBody(init).set_current_chapter_input as Record<string, unknown>;
      switches.push({ chapter_id: input.chapter_id, expected_current_chapter_id: input.expected_current_chapter_id,
        expected_target_revision_id: input.expected_target_revision_id, editor_session_id: input.editor_session_id });
      hooks.beforeSwitch.shift()?.();
      const reply = (effect: Record<string, unknown>) => jsonResponse({ ...setCurrentChapterFixture,
        project_scope: scenario.project.project_scope, effect, receipt: { ...setCurrentChapterFixture.receipt,
          result: effect.kind }, project: { ...setCurrentChapterFixture.project, project_id: PROJECT,
          open: { kind: "current_chapter", current_chapter_id: world.current } } });
      // The Server checks the Current Chapter, then the head of the target (`set_current_chapter.rs`).
      const target = input.chapter_id === CHAPTER ? world.head : IN_B;
      if (input.expected_current_chapter_id !== world.current) {
        return reply({ kind: "conflicted", reason: "stale_current_chapter" });
      }
      if (input.expected_target_revision_id !== target.revision_id) {
        return reply({ kind: "conflicted", reason: "wrong_target_head" });
      }
      world.current = input.chapter_id as string;
      world.position += 1;
      // The Server moves the base of the named Editor Session to the head of the Chapter (`chapter_selection.rs`), and
      // the effect names that base, as the read of the Editor Session does.
      if (input.editor_session_id !== SESSION || world.current !== CHAPTER) {
        throw new Error("the fake moves only the base of the stored Editor Session to Chapter A");
      }
      world.stored = world.head;
      world.storedPosition = world.position;
      const installed = (await session(SESSION, world.stored, world.storedPosition)).base_snapshot;
      return reply({ ...setCurrentChapterFixture.effect, current_chapter_id: world.current,
        base_snapshot_id: installed.snapshot_id, project_activity_position: installed.project_activity_position });
    }
    if (route === CHAPTER_READ) {
      const atRequest = hooks.readHeadAtRequest === true ? { head: world.head, position: world.position } : undefined;
      await gates.chapter;
      const { head, position } = atRequest ?? world;
      return jsonResponse({ ...scenario.chapter, project_activity_position: String(position),
        chapter: { ...scenario.chapter.chapter, current_revision: head } });
    }
    if (route === CHALLENGE) {
      await gates.challenge;
      return jsonResponse({ nonce: "a".repeat(64), expires_at: new Date(Date.now() + 60_000).toISOString(),
        limit_profile_revision: scenario.profile.limit_profile_revision });
    }
    if (route === CREATION) {
      creations += 1;
      if (creations > 1) await gates.creation;
      return jsonResponse({ ...creations === 1 ? await session(SESSION, BASE, 0)
        : world.current === CHAPTER_B ? await session(NEW_SESSION, IN_B, world.position, CHAPTER_B)
          : await session(NEW_SESSION, world.head, world.position), ...frontier(world.position) });
    }
    if (route === `GET ${project}/editor-sessions/${SESSION}`) {
      return jsonResponse({ ...await (world.storedChapter === CHAPTER
        ? session(SESSION, world.stored, world.storedPosition)
        : session(SESSION, IN_B, world.storedPosition, world.storedChapter)),
      schema_id: "storyos.query.editor-session.response.v2", ...frontier(world.position) });
    }
    if (route === `GET ${project}/activity`) return emptyActivityStream();
    // The page also reads the statistics, the open Proposals, the assistance settings, the Skills, and the tree.
    const scope = scenario.project.project_scope;
    if (route === `GET ${project}/manuscript/statistics`) {
      const position = String(world.position);
      const count = { word_count: "1", character_count: "1" };
      const manuscript = { chapter_count: "1", ...count };
      return jsonResponse({ ...statisticsFixture, project_scope: scope, manuscript,
        page_bytes: String(JSON.stringify(manuscript).length), current_chapter: { chapter_id: CHAPTER, ...count },
        projection_generation: position, projection_watermark: position,
        source_snapshot: { ...statisticsFixture.source_snapshot, project_scope: scope,
          project_activity_position: position } });
    }
    for (const chapterId of [CHAPTER, CHAPTER_B]) {
      if (route === `GET ${project}/chapters/${chapterId}/open-proposals`) {
        return jsonResponse({ ...openProposalsFixture, project_scope: scope, chapter_id: chapterId, proposals: [] });
      }
    }
    if (route === `GET ${project}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (route === `GET ${project}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] });
    if (route === `GET ${project}/manuscript/tree`) {
      return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000014", project_scope: scope, tree_revision: "1",
        snapshot: { ...treeFixture.snapshot, snapshot_id: "018f0000-0000-7001-8000-000000000032",
          project_scope: scope },
        volumes: [{ volume_id: "018f0000-0000-7001-8000-000000000815", title: "Volume A", order: "1",
          chapters: [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" },
            { chapter_id: CHAPTER_B, title: "Chapter B", order: "2" }] }] });
    }
    if (route === AUTHOR_EDIT) {
      const request = requireRequestBody(init);
      edits.push(request);
      keys.push(requestHeaders(init).get("idempotency-key")!);
      const expected = request.expected_authoritative_revision_id;
      const next = chain.has(expected as string) ? own[0] : undefined;
      if (expected === world.head.revision_id && next === undefined && hooks.conflict === undefined
        && hooks.refusal === undefined) {
        return new Promise<Response>(() => {});
      }
      const applied = next !== undefined && expected === world.head.revision_id;
      if (applied) {
        // The Server applies the edit before it answers, so a read gives the applied Revision.
        own.shift();
        world.head = next;
        world.position += 1;
        world.stored = next;
        world.storedPosition = world.position;
      }
      // The answer has the state at the time when the Server classified the edit.
      const [position, head] = [world.position, world.head.revision_id];
      await gates.edit;
      const answer = { ...createAppliedAuthorEditResponse({ request,
        commandDigest: await digestApplyAuthorEdit(request as never),
        idempotencyKey: requestHeaders(init).get("idempotency-key")!, priorRevisionId: expected as string,
        ...next === undefined ? {} : { authoritativeRevisionId: next.revision_id },
        projectActivityPosition: String(position) }), schema_id: "storyos.command.apply-author-edit.response.v3" };
      if (applied && hooks.lostResponse === true) {
        lost = { ...answer, effect: { ...answer.effect, authoritative_revision: next } };
        return new Promise<Response>(() => {});
      }
      if (applied) {
        // The first run of an applied edit gives the Editor Session state that a read right after it gives.
        const { schema_id: _schema, correlation_id: _correlation, project_scope: _scope, ...state } =
          await session(request.editor_session_id as string, next, position);
        return jsonResponse({ ...answer, effect: { ...answer.effect, authoritative_revision: next },
          editor_session_state: { ...state, ...frontier(position) } });
      }
      const effect = hooks.refusal !== undefined ? { kind: "refused", reason: hooks.refusal }
        : { kind: "conflicted", reason: hooks.conflict ?? "stale_authoritative_head",
          current_authoritative_revision_id: head };
      return jsonResponse({ ...answer, effect, receipt: { ...answer.receipt, result: effect.kind,
        prior_heads: [head], resulting_heads: [head], proposal_revision_ids: [], authoritative_revision_ids: [],
        authoritative_commit_ids: [], author_action_sequence: null } });
    }
    if (keys.some((key) => route === `${OUTCOME}${key}`)) {
      if (hooks.outcome === undefined) return new Promise<Response>(() => {});
      if (hooks.outcome === "unavailable") return jsonResponse({}, 503);
      const answers: Record<Exclude<Outcome, "unavailable">, unknown> = {
        committed: { outcome_kind: "committed", response: lost },
        rejected: { outcome_kind: "rejected", reason: "challenge_expired_unconsumed" },
        still_unknown: { outcome_kind: "still_unknown", observation: { observation_kind: "admission_committed",
          command_id: "018f0000-0000-7001-8000-000000000a71", reconciliation_required: true,
          author_command_admission_id: "018f0000-0000-7001-8000-000000000a72" } },
      };
      return jsonResponse({ schema_id: "storyos.query.apply-author-edit-outcome.response.v2",
        correlation_id: "018f0000-0000-7001-8000-000000000a73", project_scope: scenario.project.project_scope,
        outcome: answers[hooks.outcome] });
    }
    if (route === `POST ${project}/queries/manuscript-search`) {
      // The match `渡口` of the second Block.
      return jsonResponse({ schema_id: "storyos.query.manuscript-search.response.v1", completeness: "complete",
        lag: "0", items: [{ chapter_id: CHAPTER, manuscript_block_id: SECOND, start: "0", end: "2", before_text: "",
          before_truncated: false, after_text: "。", after_truncated: false }], projection_watermark: "1",
        source_snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000000a74",
          project_scope: scenario.project.project_scope } });
    }
    unexpected.push(route);
    throw new Error(`unexpected request: ${route}`);
  };
  const writeInOtherTab = (later = LATER) => {
    world.head = later;
    world.position += 1;
  };
  const setCurrentInOtherTab = (chapterId: string) => {
    world.current = chapterId;
    world.position += 1;
  };
  return { fetchImpl, requests, unexpected, switches, edits, keys, gates, hooks, world, writeInOtherTab,
    setCurrentInOtherTab };
}

const clock = { time: Date.now() };
// The timers never fire, so the input stays unsent; the clock adds 1 ms at each read, so a slow machine splits no group.
const heldTimers: ChallengeAdmissionTimers & { now: () => number } = {
  setTimeoutImpl: () => 0, clearTimeoutImpl: () => {}, now: () => { clock.time += 1; return clock.time; } };

/** Timers that fire only when the test calls `fire`, so the test starts the save of the input. */
function manualTimers() {
  const due = new Map<number, () => void>();
  let next = 0;
  const timers: ChallengeAdmissionTimers = {
    setTimeoutImpl: (callback) => { next += 1; due.set(next, callback); return next; },
    clearTimeoutImpl: (timer) => { due.delete(timer as number); },
  };
  const fire = () => {
    const callbacks = [...due.values()];
    due.clear();
    for (const callback of callbacks) callback();
  };
  return { timers, fire, due: () => due.size };
}

/** Records each Journal connection that the page opens, so the test can close them as a page close does. */
function trackOpens() {
  const databases = new Set<IDBDatabase>();
  const open = IDBFactory.prototype.open;
  const openSpy = vi.spyOn(indexedDB, "open").mockImplementation((name, version) => {
    const request = open.call(indexedDB, name, version);
    request.addEventListener("success", () => trackDatabase(request.result, databases));
    return request;
  });
  return { databases, openSpy };
}

const load = (server: ReturnType<typeof fakeServer>) => {
  document.body.innerHTML = '<main id="app"></main>';
  return loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
    fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
};

const ACTIVITY_READ = `GET /api/v1/projects/${PROJECT}/activity`;

/** Waits for an Activity read after the first `reads`. A view sends it after it shows a writable editor. */
const activityRead = (server: ReturnType<typeof fakeServer>, reads: number) =>
  expect.poll(() => count(server, ACTIVITY_READ)).toBeGreaterThan(reads);

/** Starts a load with the stored Editor Session, and closes the page when `stopped` is true. */
async function closeDuringLoad(server: ReturnType<typeof fakeServer>, stopped: () => boolean) {
  const { databases, openSpy } = trackOpens();
  try {
    void load(server).catch(() => undefined);
    await expect.poll(stopped).toBe(true);
  } finally {
    closeTrackedDatabases(databases);
    openSpy.mockRestore();
  }
}

/**
 * Mounts the view on the base Revision, runs `act`, and unmounts the view. A reopen opens the Journal again in the view,
 * so the cleanup closes each connection, and the deletion of the Journal is not blocked.
 */
async function withView(server: ReturnType<typeof fakeServer>, act: (root: HTMLElement) => Promise<void>,
  writingTimers: ChallengeAdmissionTimers = heldTimers, reload = false) {
  if (!reload) sessionStorage.removeItem(ACTIVE_KEY);
  const { databases, openSpy } = trackOpens();
  const reads = count(server, ACTIVITY_READ);
  try {
    const loaded = await load(server);
    const view = mountStage1View(loaded.root, { ...loaded, writingTimers });
    try {
      await expect.poll(() => loaded.root.querySelector("[contenteditable='true']") !== null).toBe(true);
      await activityRead(server, reads);
      await act(loaded.root);
    } finally {
      view.unmount();
    }
  } finally {
    closeTrackedDatabases(databases);
    openSpy.mockRestore();
  }
}

const type = async (root: HTMLElement, text: string) => {
  focusManuscriptEnd(manuscriptEditor(root, window), window);
  await applyTrustedInput({ operation: "insert_text", text });
};

const unsettled = (root: HTMLElement) =>
  root.querySelector("[data-save-state]")?.getAttribute("data-unsettled-intent-count");
const count = (server: ReturnType<typeof fakeServer>, route: string) =>
  server.requests.filter((request) => request === route).length;

const shown = (root: HTMLElement) => {
  const editor = manuscriptEditor(root, window);
  const status = root.querySelector("[data-save-state]");
  return { text: manuscriptBody(editor), editable: manuscriptIsEditable(editor),
    save: status?.getAttribute("data-save-state"), failure: status?.getAttribute("data-editor-failure"),
    stored: sessionStorage.getItem(ACTIVE_KEY) };
};

it("reads the Chapter one time and shows the later Revision when the tab with no input comes to the front", async () => {
  const server = fakeServer();
  await withView(server, async (root) => {
    server.writeInOtherTab();
    server.requests.length = 0;

    document.dispatchEvent(new Event("visibilitychange"));

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。", editable: true,
      save: "saved", failure: "", stored: NEW_SESSION });
    expect({ chapterReads: server.requests.filter((request) => request === CHAPTER_READ).length,
      edits: server.requests.filter((request) => request === AUTHOR_EDIT).length, unexpected: server.unexpected })
      .toEqual({ chapterReads: 1, edits: 0, unexpected: [] });
  });
});

it("keeps its Chapter and shows the later Revision when the tab with no input comes to the front after another tab set "
  + "another Chapter current", async () => {
  const server = fakeServer();
  await withView(server, async (root) => {
    server.writeInOtherTab();
    server.setCurrentInOtherTab(CHAPTER_B);
    server.requests.length = 0;

    document.dispatchEvent(new Event("visibilitychange"));

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。", editable: true,
      save: "saved", failure: "", stored: NEW_SESSION });
    await type(root, "无人");
    await expect.poll(() => shown(root).text).toBe("雨夜，风起。\n渡口。无人");
    expect({ chapterReads: count(server, CHAPTER_READ) + count(server, CHAPTER_B_READ), switches: server.switches,
      unexpected: server.unexpected }).toEqual({ chapterReads: 1, switches: [{ chapter_id: CHAPTER,
      expected_current_chapter_id: CHAPTER_B, expected_target_revision_id: LATER_REVISION, editor_session_id: SESSION }],
      unexpected: [] });
  });
});

it("reads again and sets its Chapter current when other tabs save it and set another Chapter current after each read",
  async () => {
    const server = fakeServer();
    await withView(server, async (root) => {
      server.writeInOtherTab();
      server.setCurrentInOtherTab(CHAPTER_B);
      server.hooks.beforeSwitch.push(() => { server.writeInOtherTab(LATEST); },
        () => { server.setCurrentInOtherTab(CHAPTER_C); });
      server.requests.length = 0;

      document.dispatchEvent(new Event("visibilitychange"));

      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风停。\n渡口。", editable: true,
        save: "saved", failure: "", stored: NEW_SESSION });
      const switched = { chapter_id: CHAPTER, expected_current_chapter_id: CHAPTER_B, editor_session_id: SESSION };
      // The first command gets `wrong_target_head`, the second one `stale_current_chapter`, and the third one applies.
      expect({ chapterReads: count(server, CHAPTER_READ), otherReads: count(server, CHAPTER_B_READ),
        switches: server.switches, unexpected: server.unexpected }).toEqual({ chapterReads: 3, otherReads: 0,
        switches: [{ ...switched, expected_target_revision_id: LATER_REVISION },
          { ...switched, expected_target_revision_id: LATEST.revision_id },
          { ...switched, expected_current_chapter_id: CHAPTER_C, expected_target_revision_id: LATEST.revision_id }],
        unexpected: [] });
    });
  });

it("keeps its Chapter, reads no other Chapter, and sends nothing more when each Set Current Chapter of the front "
  + "conflicts, and tries again at the next return to the front", async () => {
  const server = fakeServer();
  await withView(server, async (root) => {
    server.writeInOtherTab();
    server.setCurrentInOtherTab(CHAPTER_B);
    // Before each of 8 commands, another tab saves Chapter A again, so each command gets `wrong_target_head`.
    for (let index = 0; index < 8; index += 1) {
      server.hooks.beforeSwitch.push(() => { server.writeInOtherTab(index % 2 === 0 ? LATEST : LATER); });
    }
    server.requests.length = 0;
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => server.switches.length, { timeout: 10_000 }).toBe(8);
    const atLimit = server.requests.length;

    // A return to the front starts a new check only after the reopen ended, so the ninth command proves that end.
    await expect.poll(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      return server.switches.length;
    }, { timeout: 10_000 }).toBe(9);
    const afterLimit = server.requests.slice(atLimit);

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。", editable: true,
      save: "saved", failure: "", stored: NEW_SESSION });
    expect({ otherReads: count(server, CHAPTER_B_READ),
      nextRequests: afterLimit.filter((request) => request !== LIST_READ).slice(0, 2),
      unexpected: server.unexpected }).toEqual({ otherReads: 0,
      nextRequests: [CHAPTER_READ, PROJECT_READ], unexpected: [] });
  });
});

it("sets its Chapter current again when another tab sets another Chapter current after Set Current Chapter of the "
  + "front applied", async () => {
  const server = fakeServer();
  await withView(server, async (root) => {
    server.writeInOtherTab();
    server.setCurrentInOtherTab(CHAPTER_B);
    // The first Project read is of the reopen. The second one comes after the command applied.
    server.hooks.beforeProjectRead.push(() => {}, () => { server.setCurrentInOtherTab(CHAPTER_C); });
    server.requests.length = 0;

    document.dispatchEvent(new Event("visibilitychange"));

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。", editable: true,
      save: "saved", failure: "", stored: NEW_SESSION });
    const switched = { chapter_id: CHAPTER, expected_target_revision_id: LATER_REVISION, editor_session_id: SESSION };
    expect({ otherReads: count(server, CHAPTER_B_READ), switches: server.switches, unexpected: server.unexpected })
      .toEqual({ otherReads: 0, switches: [{ ...switched, expected_current_chapter_id: CHAPTER_B },
        { ...switched, expected_current_chapter_id: CHAPTER_C }], unexpected: [] });
  });
});

it("puts the unsent input on the later Revision when the save at the front finds it", async () => {
  const server = fakeServer();
  await withView(server, async (root) => {
    await type(root, "无人");
    await expect.poll(() => root.querySelector("[data-save-state]")?.getAttribute("data-unsettled-intent-count"))
      .toBe("1");
    server.writeInOtherTab();

    document.dispatchEvent(new Event("visibilitychange"));

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。无人", editable: true,
      save: "saving", failure: "", stored: NEW_SESSION });
    expect({ edits: server.requests.filter((request) => request === AUTHOR_EDIT).length,
      unexpected: server.unexpected }).toEqual({ edits: 1, unexpected: [] });
  });
});

it("accepts no input after the front found the later Revision and before the tab opens again on it", async () => {
  const server = fakeServer();
  const project = gate();
  await withView(server, async (root) => {
    server.writeInOtherTab();
    server.gates.project = project.opened;
    server.requests.length = 0;
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => server.requests.includes(PROJECT_READ)).toBe(true);

    // The catch-up started: the editor is read-only until the tab opens again on the later Revision.
    await expect.poll(() => manuscriptIsEditable(manuscriptEditor(root, window))).toBe(false);
    project.open();

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。", editable: true,
      save: "saved", failure: "", stored: NEW_SESSION });
    expect({ edits: server.requests.filter((request) => request === AUTHOR_EDIT).length,
      unexpected: server.unexpected }).toEqual({ edits: 0, unexpected: [] });
  });
});

it("sends nothing and stays writable when the tab comes to the front and the Chapter has no later Revision",
  async () => {
    const server = fakeServer();
    await withView(server, async (root) => {
      server.requests.length = 0;
      document.dispatchEvent(new Event("visibilitychange"));
      await expect.poll(() => count(server, CHAPTER_READ)).toBe(1);
      // A second return to the front reads again only after the first check ended with no catch-up.
      document.dispatchEvent(new Event("visibilitychange"));
      await expect.poll(() => count(server, CHAPTER_READ)).toBe(2);

      await type(root, "无人");
      expect({ ...shown(root), lists: count(server, LIST_READ),
        requests: server.requests.filter((request) => request !== AUTHOR_EDIT && request !== LIST_READ),
        unexpected: server.unexpected }).toEqual({ text: "雨夜。\n渡口。无人", editable: true, save: "saving",
        failure: "", stored: SESSION, lists: 2, requests: [CHAPTER_READ, CHAPTER_READ], unexpected: [] });
    });
  });

it("checks again after input during the quiet step of the front check, and catches up", async () => {
  const server = fakeServer(revision(APPLIED_REVISION, "雨夜。", "渡口。无"));
  const edit = gate();
  // No idle timer fires, so only the front check sends the input.
  const { timers } = manualTimers();
  await withView(server, async (root) => {
    await type(root, "无");
    await expect.poll(() => unsettled(root)).toBe("1");
    server.gates.edit = edit.opened;
    server.requests.length = 0;
    // The quiet step of the front check sends "无", and "人" comes while the save waits for its response.
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => count(server, AUTHOR_EDIT)).toBe(1);
    await type(root, "人");
    server.writeInOtherTab();
    edit.open();

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。无人", editable: true,
      save: "saving", failure: "", stored: NEW_SESSION });
    expect(server.unexpected).toEqual([]);
  }, timers);
});

it("checks again after input during each of five quiet steps of the front check, and catches up", async () => {
  const chars = ["一", "二", "三", "四", "五", "六"];
  const typed = (end: number) => `渡口。${chars.slice(0, end).join("")}`;
  const server = fakeServer(chars.map((_, index) =>
    revision(`018f0000-0000-7001-8000-000000000a7${index}`, "雨夜。", typed(index + 1))));
  const { timers } = manualTimers();
  await withView(server, async (root) => {
    await type(root, chars[0]!);
    await expect.poll(() => unsettled(root)).toBe("1");
    let held = gate();
    server.gates.edit = held.opened;
    server.requests.length = 0;
    document.dispatchEvent(new Event("visibilitychange"));
    // Each quiet step sends the last character, and the next character comes while that save waits for its response.
    for (let index = 1; index < chars.length; index += 1) {
      await expect.poll(() => count(server, AUTHOR_EDIT)).toBe(index);
      const next = gate();
      server.gates.edit = next.opened;
      await type(root, chars[index]!);
      held.open();
      held = next;
    }
    await expect.poll(() => count(server, AUTHOR_EDIT)).toBe(chars.length);
    server.writeInOtherTab(revision(LATER_REVISION, "雨夜，风起。", typed(chars.length)));
    held.open();

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: `雨夜，风起。\n${typed(chars.length)}`,
      editable: true, save: "saved", failure: "", stored: NEW_SESSION });
    expect({ chapterReads: count(server, CHAPTER_READ), unexpected: server.unexpected })
      .toEqual({ chapterReads: 1, unexpected: [] });
  }, timers);
});

it("ends the front check when the tab goes to the background during its quiet step, and checks again at the next "
  + "return to the front", async () => {
  const server = fakeServer([revision(APPLIED_REVISION, "雨夜。", "渡口。无"),
    revision("018f0000-0000-7001-8000-000000000a76", "雨夜。", "渡口。无人"),
    revision("018f0000-0000-7001-8000-000000000a77", "雨夜。", "渡口。无人了")]);
  const edit = gate();
  const { timers, fire } = manualTimers();
  const visibility = vi.spyOn(document, "visibilityState", "get");
  try {
    await withView(server, async (root) => {
      await type(root, "无");
      await expect.poll(() => unsettled(root)).toBe("1");
      server.gates.edit = edit.opened;
      server.requests.length = 0;
      document.dispatchEvent(new Event("visibilitychange"));
      await expect.poll(() => count(server, AUTHOR_EDIT)).toBe(1);
      await type(root, "人");
      visibility.mockReturnValue("hidden");
      edit.open();
      // In the background, the idle timer sends each save, and the front check reads nothing.
      const saved = (edits: number) => {
        fire();
        return count(server, AUTHOR_EDIT) === edits && unsettled(root) === "0";
      };
      await expect.poll(() => saved(2)).toBe(true);
      await type(root, "了");
      await expect.poll(() => saved(3)).toBe(true);
      expect(count(server, CHAPTER_READ)).toBe(0);

      visibility.mockReturnValue("visible");
      server.writeInOtherTab(revision(LATER_REVISION, "雨夜，风起。", "渡口。无人了"));
      document.dispatchEvent(new Event("visibilitychange"));

      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。无人了",
        editable: true, save: "saved", failure: "", stored: NEW_SESSION });
      expect({ chapterReads: count(server, CHAPTER_READ), unexpected: server.unexpected })
        .toEqual({ chapterReads: 1, unexpected: [] });
    }, timers);
  } finally {
    visibility.mockRestore();
  }
});

it("reads the Chapter when an IME composition that is open when the tab comes to the front ends", async () => {
  const server = fakeServer();
  await withView(server, async (root) => {
    focusManuscriptEnd(manuscriptEditor(root, window), window);
    // The offsets are positions of the editor, and 8 is the end of the second block.
    await applyImeComposition({ text: "zhong", replacementStart: 8, replacementEnd: 8, selectionStart: 5,
      selectionEnd: 5 });
    await expect.poll(() => manuscriptBody(manuscriptEditor(root, window))).toBe("雨夜。\n渡口。zhong");
    server.writeInOtherTab();
    server.requests.length = 0;
    document.dispatchEvent(new Event("visibilitychange"));

    await applyImeComposition({ operation: "cancel" });

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。", editable: true,
      save: "saved", failure: "", stored: NEW_SESSION });
    expect({ chapterReads: count(server, CHAPTER_READ), edits: count(server, AUTHOR_EDIT),
      unexpected: server.unexpected }).toEqual({ chapterReads: 1, edits: 0, unexpected: [] });
  });
});

/**
 * Starts a save of "无" while the front check reads the Chapter, and types "人" while the save waits for its response.
 * `settle` then gives the response of the save and the response of the Chapter read in one of the two orders.
 */
async function saveDuringFrontRead(settle: (root: HTMLElement, open: { edit: () => void; chapter: () => void })
  => Promise<void>, applies?: Revision, end = { text: "雨夜，风起。\n渡口。无人", stored: NEW_SESSION }) {
  const server = fakeServer(applies);
  const [chapter, edit] = [gate(), gate()];
  const { timers, fire } = manualTimers();
  await withView(server, async (root) => {
    if (applies === undefined) server.writeInOtherTab();
    server.gates.chapter = chapter.opened;
    server.gates.edit = edit.opened;
    server.requests.length = 0;
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => server.requests.includes(CHAPTER_READ)).toBe(true);
    await type(root, "无");
    await expect.poll(() => unsettled(root)).toBe("1");
    fire();
    await expect.poll(() => server.requests.includes(AUTHOR_EDIT)).toBe(true);
    // The keystroke waits in the queue behind the save, and the editor shows it.
    await type(root, "人");
    await expect.poll(() => manuscriptBody(manuscriptEditor(root, window))).toBe("雨夜。\n渡口。无人");

    await settle(root, { edit: edit.open, chapter: chapter.open });

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ ...end, editable: true, save: "saving",
      failure: "" });
    expect({ chapterReads: count(server, CHAPTER_READ), edits: count(server, AUTHOR_EDIT),
      unexpected: server.unexpected }).toEqual({ chapterReads: 1, edits: 1, unexpected: [] });
  }, timers);
}

it("reads the Chapter one time when a save during the front read finds the later Revision before the read ends",
  async () => {
    await saveDuringFrontRead(async (root, open) => {
      open.edit();
      // The catch-up starts: the editor is read-only while the front read waits for its response.
      await expect.poll(() => manuscriptIsEditable(manuscriptEditor(root, window))).toBe(false);
      open.chapter();
    });
  });

it("reads the Chapter one time when the front read ends before a save during it finds the later Revision",
  async () => {
    await saveDuringFrontRead(async (root, open) => {
      open.chapter();
      // The catch-up starts: the editor is read-only while the save waits for its response.
      await expect.poll(() => manuscriptIsEditable(manuscriptEditor(root, window))).toBe(false);
      open.edit();
    });
  });

// The save applies, so the front read finds the Revision of that save, and the keystroke enters the Journal.
it("keeps a keystroke behind a save that applies when the front read finds the Revision of that save first",
  async () => {
    await saveDuringFrontRead(async (root, open) => {
      open.chapter();
      await expect.poll(() => manuscriptIsEditable(manuscriptEditor(root, window))).toBe(false);
      open.edit();
    }, revision(APPLIED_REVISION, "雨夜。", "渡口。无"), { text: "雨夜。\n渡口。无人", stored: SESSION });
  });

// The response of the save comes first, so the front read finds the Revision of the editor and starts no catch-up.
it("keeps a keystroke behind a save that applies when the save answers before the front read", async () => {
  const server = fakeServer(revision(APPLIED_REVISION, "雨夜。", "渡口。无"));
  const [chapter, edit] = [gate(), gate()];
  const { timers, fire } = manualTimers();
  await withView(server, async (root) => {
    server.gates.chapter = chapter.opened;
    server.gates.edit = edit.opened;
    server.requests.length = 0;
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => server.requests.includes(CHAPTER_READ)).toBe(true);
    await type(root, "无");
    await expect.poll(() => unsettled(root)).toBe("1");
    fire();
    await expect.poll(() => server.requests.includes(AUTHOR_EDIT)).toBe(true);
    await type(root, "人");

    edit.open();
    await expect.poll(() => root.querySelector("[data-save-state]")?.getAttribute("data-authoritative-revision-id"))
      .toBe(APPLIED_REVISION);
    chapter.open();
    // A later front check saves the keystroke only when the first check ended with no catch-up.
    await expect.poll(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      return count(server, AUTHOR_EDIT);
    }).toBe(2);

    expect({ ...shown(root), chapterReads: count(server, CHAPTER_READ), reopens: count(server, PROJECT_READ),
      unexpected: server.unexpected }).toEqual({ text: "雨夜。\n渡口。无人", editable: true, save: "saving",
      failure: "", stored: SESSION, chapterReads: 1, reopens: 0, unexpected: [] });
  }, timers);
});

it("starts no catch-up when the front read gives a Revision earlier than the Revision that a save installed during "
  + "the read", async () => {
  const server = fakeServer(revision(APPLIED_REVISION, "雨夜。", "渡口。无"));
  const chapter = gate();
  const { timers, fire } = manualTimers();
  await withView(server, async (root) => {
    // The read takes the base Revision at its request, and its response comes after the save installed a later one.
    server.hooks.readHeadAtRequest = true;
    server.gates.chapter = chapter.opened;
    server.requests.length = 0;
    document.dispatchEvent(new Event("visibilitychange"));
    await expect.poll(() => server.requests.includes(CHAPTER_READ)).toBe(true);
    await type(root, "无");
    await expect.poll(() => unsettled(root)).toBe("1");
    fire();
    await expect.poll(() => root.querySelector("[data-save-state]")?.getAttribute("data-authoritative-revision-id"))
      .toBe(APPLIED_REVISION);

    chapter.open();
    // A later front check reads again only when the first check ended with no catch-up.
    await expect.poll(() => {
      document.dispatchEvent(new Event("visibilitychange"));
      return count(server, CHAPTER_READ);
    }).toBe(2);

    expect({ ...shown(root), reopens: count(server, PROJECT_READ), creations: count(server, CREATION),
      unexpected: server.unexpected }).toEqual({ text: "雨夜。\n渡口。无", editable: true, save: "saved", failure: "",
      stored: SESSION, reopens: 0, creations: 0, unexpected: [] });
  }, timers);
});

/** Types "无人" in Chapter A and leaves it unsent, then another tab saves Chapter A and sets Chapter B current. */
async function leaveTextAndSetB(server: ReturnType<typeof fakeServer>, text: string) {
  await withView(server, async (root) => {
    if (text === "") return;
    await type(root, text);
    await expect.poll(() => unsettled(root)).toBe("1");
  });
  server.writeInOtherTab();
  server.setCurrentInOtherTab(CHAPTER_B);
  server.requests.length = 0;
}

it("sets its Chapter current again at a load and keeps its unsent text when another tab set another Chapter current",
  async () => {
    const server = fakeServer();
    await leaveTextAndSetB(server, "无人");

    await withView(server, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。无人", editable: true,
        save: "saving", failure: "", stored: NEW_SESSION });
      expect({ switches: server.switches, unexpected: server.unexpected }).toEqual({ switches: [{ chapter_id: CHAPTER,
        expected_current_chapter_id: CHAPTER_B, expected_target_revision_id: LATER_REVISION,
        editor_session_id: SESSION }], unexpected: [] });
    }, heldTimers, true);
  });

// #2261: the browser discarded the tab, and the scan of a new tab kept its text in local recovery. The reload removes
// what the scan wrote before its decisions, so it does what it does with no scan.
it("sets its Chapter current again at a load and keeps its unsent text after a scan of a new tab", async () => {
  const server = fakeServer();
  await leaveTextAndSetB(server, "无人");
  releaseEditorSession(SESSION);
  const journal = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  // A scan of a client of another limit profile cannot take the partition over, so it keeps the text (ADR 0122).
  await scanClosedTabs(journal, crypto, RELEASE_1_PROTOCOL_PROFILE.max_json_string_utf8_bytes, { choose: true,
    chapterId: CHAPTER, revisions: { ...clientRevisions(RELEASE_1_PROTOCOL_PROFILE), limit_profile_revision: "another" } });
  const scanned = (await requestResult(journal.transaction("metadata").objectStore("metadata").getAll()) as
    { key: string; value: { by?: string } }[]).filter(({ key }) => key.startsWith("partition_closed:"))
    .map(({ value }) => value.by);
  journal.close();

  await withView(server, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。无人", editable: true,
      save: "saving", failure: "", stored: NEW_SESSION });
    expect({ scanned, switches: server.switches.length, unexpected: server.unexpected }).toEqual({
      scanned: ["scanned"], switches: 1, unexpected: [] });
  }, heldTimers, true);
});

it("continues the catch-up with the unsent text at the next load when the page closed after Set Current Chapter",
  async () => {
    const server = fakeServer();
    await leaveTextAndSetB(server, "无人");
    // The page closes after Set Current Chapter moved the base of the stored Editor Session and before the copy.
    server.gates.creation = new Promise(() => {});
    await closeDuringLoad(server, () => count(server, CREATION) === 1);
    expect(server.switches).toHaveLength(1);
    delete server.gates.creation;
    server.requests.length = 0;

    const { timers, fire } = manualTimers();
    await withView(server, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。无人", editable: true,
        save: "saving", failure: "", stored: NEW_SESSION });
      // The save of the text goes out on the later Revision, and the fake gives it no response.
      fire();
      await expect.poll(() => count(server, AUTHOR_EDIT)).toBe(1);
      expect({ expected: server.edits[0]!.expected_authoritative_revision_id,
        text: JSON.stringify(server.edits[0]).includes("无人") }).toEqual({ expected: LATER_REVISION, text: true });
      expect({ switches: server.switches.length, unexpected: server.unexpected }).toEqual({ switches: 1, unexpected: [] });
    }, timers, true);
  });

it("reads only its Chapter when a save finds that another tab saved it and set another Chapter current", async () => {
  const server = fakeServer();
  const { timers, fire } = manualTimers();
  await withView(server, async (root) => {
    await type(root, "无人");
    await expect.poll(() => unsettled(root)).toBe("1");
    server.writeInOtherTab();
    server.setCurrentInOtherTab(CHAPTER_B);
    server.requests.length = 0;

    fire();

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。无人", editable: true,
      save: "saving", failure: "", stored: NEW_SESSION });
    expect({ chapterReads: count(server, CHAPTER_READ), otherReads: count(server, CHAPTER_B_READ),
      switches: server.switches.length, unexpected: server.unexpected }).toEqual({ chapterReads: 1, otherReads: 0,
      switches: 1, unexpected: [] });
  }, timers);
});

it("opens the Chapter that another tab set current at a load when the unsent text of the tab has no change",
  async () => {
    const server = fakeServer();
    await withView(server, async (root) => {
      await type(root, "无");
      await expect.poll(() => unsettled(root)).toBe("1");
      await applyTrustedInput({ operation: "backspace" });
      await expect.poll(() => manuscriptBody(manuscriptEditor(root, window))).toBe("雨夜。\n渡口。");
      await expect.poll(() => unsettled(root)).toBe("2");
    });
    server.setCurrentInOtherTab(CHAPTER_B);
    server.requests.length = 0;

    await withView(server, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "乙章。", editable: true,
        save: "saved", failure: "", stored: NEW_SESSION });
      expect({ switches: server.switches, unexpected: server.unexpected }).toEqual({ switches: [], unexpected: [] });
    }, heldTimers, true);
  });

it("opens the Chapter that another tab set current at a load when the tab has no text to send", async () => {
  const server = fakeServer();
  await leaveTextAndSetB(server, "");

  await withView(server, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "乙章。", editable: true, save: "saved",
      failure: "", stored: NEW_SESSION });
    expect({ switches: server.switches, unexpected: server.unexpected }).toEqual({ switches: [], unexpected: [] });
  }, heldTimers, true);
});

/**
 * Types "无人" in Chapter A and starts its save. `held` holds the Command Challenge of the save, or else the save, and
 * the page closes. The request log stays, so each count covers each page.
 */
async function closeDuringSave(server: ReturnType<typeof fakeServer>, held: "challenge" | "edit", after?: string) {
  const { timers, fire } = manualTimers();
  await withView(server, async (root) => {
    await type(root, "无人");
    await expect.poll(() => unsettled(root)).toBe("1");
    const challenges = count(server, CHALLENGE);
    if (held === "challenge") server.gates.challenge = new Promise(() => {});
    fire();
    await expect.poll(() => held === "challenge" ? count(server, CHALLENGE) : count(server, AUTHOR_EDIT))
      .toBe(held === "challenge" ? challenges + 1 : 1);
    // Input after the send is a record that follows the group in the Journal.
    if (after !== undefined) {
      await type(root, after);
      await expect.poll(() => unsettled(root)).toBe("2");
    }
  }, timers);
  delete server.gates.challenge;
  // The page closed, so the browser ended its lock of the Editor Session.
  releaseEditorSession(SESSION);
}

/** Runs `closeDuringSave`, and then another tab sets Chapter B current. */
async function closeDuringSaveAndSetB(server: ReturnType<typeof fakeServer>, held: "challenge" | "edit") {
  await closeDuringSave(server, held);
  server.setCurrentInOtherTab(CHAPTER_B);
}

/** Loads the page with the stored Editor Session (`begin`), mounts the view, runs `act`, and closes the page. */
async function withReload(server: ReturnType<typeof fakeServer>, timers: ChallengeAdmissionTimers,
  act: (root: HTMLElement) => Promise<void>, begin = () => load(server)) {
  const { databases, openSpy } = trackOpens();
  const reads = count(server, ACTIVITY_READ);
  try {
    const loaded = await begin();
    const view = mountStage1View(loaded.root, { ...loaded, writingTimers: timers });
    try {
      await act(loaded.root);
      if (shown(loaded.root).editable) await activityRead(server, reads);
    } finally {
      view.unmount();
    }
  } finally {
    closeTrackedDatabases(databases);
    openSpy.mockRestore();
  }
}

// The real-Server journey `chapter_switch_load_challenge` proves the stored text after a new load.
it("sets its Chapter current again at a load and sends the group that never went to the Server when the page closed "
  + "before the Challenge answered", async () => {
  const server = fakeServer(revision(APPLIED_REVISION, "雨夜。", "渡口。无人"));
  await closeDuringSaveAndSetB(server, "challenge");
  expect(count(server, AUTHOR_EDIT)).toBe(0);

  const { timers, fire } = manualTimers();
  await withView(server, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
      save: "saving", failure: "", stored: SESSION });
    fire();
    await expect.poll(() => root.querySelector("[data-save-state]")?.getAttribute("data-authoritative-revision-id"))
      .toBe(APPLIED_REVISION);
  }, timers, true);
  expect({ edits: count(server, AUTHOR_EDIT), switches: server.switches, unexpected: server.unexpected }).toEqual({
    edits: 1, switches: [{ chapter_id: CHAPTER, expected_current_chapter_id: CHAPTER_B, expected_target_revision_id: REVISION,
      editor_session_id: SESSION }], unexpected: [] });
});

it("puts the text of the group that never went to the Server on the later Revision of its Chapter at a load", async () => {
  const server = fakeServer();
  await closeDuringSaveAndSetB(server, "challenge");
  server.writeInOtherTab();

  const { timers, fire } = manualTimers();
  await withView(server, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。无人", editable: true,
      save: "saving", failure: "", stored: NEW_SESSION });
    // The save of the text goes out one time, in the new Editor Session on the later Revision.
    fire();
    await expect.poll(() => count(server, AUTHOR_EDIT)).toBe(1);
  }, timers, true);
  expect({ requests: count(server, AUTHOR_EDIT),
    editors: server.edits.map((edit) => [edit.editor_session_id, edit.expected_authoritative_revision_id]),
    switches: server.switches.length, unexpected: server.unexpected }).toEqual({
    requests: 1, editors: [[NEW_SESSION, LATER_REVISION]], switches: 1, unexpected: [] });
});

// #1972: after a load, the contract permits only the protected outcome Query of a group with an unknown result before
// each command of its Editor Session. The load sends that Query before the Chapter choice.
const LOAD_READS = ["GET /api/v1/protocol", PROJECT_READ, "GET /api/v1/projects", `${PROJECT_READ}/manuscript/tree`,
  `${PROJECT_READ}/manuscript/statistics`, `${PROJECT_READ}/assistance`, `${PROJECT_READ}/skills`,
  `${PROJECT_READ}/editor-sessions/${SESSION}`, ACTIVITY_READ];

for (const outcome of ["still_unknown", "unavailable", undefined] as const) {
  // While the result is not known, the Session sends no command, so the load opens Chapter A with no Set Current
  // Chapter, and the Current Chapter of the Project stays B. A Query with no answer stops after a time limit.
  it(`opens the Chapter of a group with an unknown result at a load with no command when the outcome Query gives `
    + `${{ still_unknown: "no result", unavailable: "an error", none: "no answer in time" }[outcome ?? "none"]} and `
    + "another tab set another Chapter current", async () => {
    const server = fakeServer();
    await closeDuringSaveAndSetB(server, "edit");
    if (outcome !== undefined) server.hooks.outcome = outcome;
    const before = server.requests.length;
    const query = `${OUTCOME}${server.keys[0]}`;

    await withReload(server, heldTimers, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
        save: "saving", failure: "", stored: SESSION });
    });
    const requests = server.requests.slice(before);
    // The outcome Query comes before the read of Chapter A, which the Chapter choice reads.
    expect(requests.indexOf(query) < requests.indexOf(CHAPTER_READ)).toBe(true);
    expect({ requests: [...requests].sort(), switches: server.switches, unexpected: server.unexpected }).toEqual({
      requests: [...LOAD_READS, query, CHAPTER_B_READ, CHAPTER_READ, `${CHAPTER_READ}/open-proposals`].sort(),
      switches: [], unexpected: [] });
  });
}

// #1972, the other order: another tab sets Chapter B current after the Project read of the load named Chapter A. The
// load opens Chapter A, and it sends no command.
it("opens the Chapter of a group with an unknown result with no command when another tab sets another Chapter "
  + "current after the Project read of the load", async () => {
  const server = fakeServer();
  await closeDuringSave(server, "edit");
  server.hooks.outcome = "still_unknown";
  const before = server.requests.length;
  const query = `${OUTCOME}${server.keys[0]}`;
  const chapter = gate();
  server.gates.chapter = chapter.opened;

  await withReload(server, heldTimers, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人",
      editable: true, save: "saving", failure: "", stored: SESSION });
  }, async () => {
    const loading = load(server);
    await expect.poll(() => server.requests.slice(before).includes(CHAPTER_READ)).toBe(true);
    await expect.poll(() => server.requests.slice(before).includes(PROJECT_READ)).toBe(true);
    server.setCurrentInOtherTab(CHAPTER_B);
    chapter.open();
    return loading;
  });
  expect({ requests: server.requests.slice(before).sort(), switches: server.switches,
    unexpected: server.unexpected }).toEqual({
    requests: [...LOAD_READS, query, CHAPTER_READ, `${CHAPTER_READ}/open-proposals`].sort(), switches: [],
    unexpected: [] });
});

/** The requests of the page after the request `before` that are commands: a POST or a PUT. */
const commandsAfter = (server: ReturnType<typeof fakeServer>, before: number) =>
  server.requests.slice(before).filter((request) => request.startsWith("POST ") || request.startsWith("PUT "));

// #1972: another tab also wrote a later Revision of Chapter A. A Set Current Chapter would move the base of the Session
// past the group, so the load opens A at the base of its Session, as a tab that stayed open does, with no command.
it("opens the Chapter of a group with an unknown result at the base of its Session with no command when another tab "
  + "wrote a later Revision of that Chapter and set another Chapter current", async () => {
  const server = fakeServer();
  await closeDuringSaveAndSetB(server, "edit");
  server.hooks.outcome = "still_unknown";
  server.writeInOtherTab();
  const before = server.requests.length;

  await withReload(server, heldTimers, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
      save: "saving", failure: "", stored: SESSION });
  });
  expect({ commands: commandsAfter(server, before), switches: server.switches, unexpected: server.unexpected })
    .toEqual({ commands: [], switches: [], unexpected: [] });
});

// #1972: the capsule of a group that went out is not available, so no outcome Query can go out. The contract then
// blocks a fresh Command Challenge and a replay, so the save after the load sends no command for the group.
it("sends no Command Challenge and no Author Edit after a load for a group that went out with no available capsule",
  async () => {
    const server = fakeServer();
    await closeDuringSaveAndSetB(server, "edit");
    const journal = await requestResult(indexedDB.open(scenario.journalName));
    const clear = journal.transaction("transport_capsules", "readwrite");
    clear.objectStore("transport_capsules").clear();
    await new Promise((resolve) => { clear.oncomplete = resolve; });
    journal.close();
    const before = server.requests.length;

    const { timers, fire, due } = manualTimers();
    await withReload(server, timers, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
        save: "saving", failure: "", stored: SESSION });
      // The open sets the timer of the save of the group.
      await expect.poll(() => due()).toBe(1);
      fire();
      expect(due()).toBe(0);
      // A save attempt that leaves the group saving ends when it sets the timer of the next attempt. Before the fix,
      // the attempt sent a Challenge and the Author Edit again.
      await expect.poll(() => due()).toBe(1);
    });
    expect({ commands: commandsAfter(server, before), queries: server.requests.slice(before)
      .filter((request) => request.startsWith(OUTCOME)), switches: server.switches, unexpected: server.unexpected })
      .toEqual({ commands: [], queries: [], switches: [], unexpected: [] });
  });

// #1972: a group with no Admission never applied. The load sets its Chapter current again, as for the text of #1953,
// and shows its text in the recovery state of today. It does not send the group again.
it("sets its Chapter current again at a load and shows the text of a group with no Admission in the recovery state "
  + "when another tab set another Chapter current", async () => {
  const server = fakeServer();
  await closeDuringSaveAndSetB(server, "edit");
  server.hooks.outcome = "rejected";
  const before = server.requests.length;
  const query = `${OUTCOME}${server.keys[0]}`;

  await withReload(server, heldTimers, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
      save: "needs_attention", failure: "", stored: SESSION });
  });
  const requests = server.requests.slice(before);
  expect(requests.indexOf(query) < requests.indexOf(CHALLENGE) && requests.indexOf(CHALLENGE) < requests.indexOf(SWITCH))
    .toBe(true);
  expect({ requests: [...requests].sort(), edits: count(server, AUTHOR_EDIT), switches: server.switches,
    unexpected: server.unexpected }).toEqual({
    requests: [...LOAD_READS, query, CHAPTER_B_READ, CHAPTER_READ, CHALLENGE, SWITCH, PROJECT_READ,
      "GET /api/v1/projects", `${CHAPTER_READ}/open-proposals`].sort(),
    edits: 1, switches: [{ chapter_id: CHAPTER, expected_current_chapter_id: CHAPTER_B,
      expected_target_revision_id: REVISION, editor_session_id: SESSION }], unexpected: [] });
});

/** Types "无人" in Chapter A, and the Server applies its save, but the response does not come back. The page closes. */
async function closeAfterLostResponse(server: ReturnType<typeof fakeServer>, after?: string) {
  server.hooks.lostResponse = true;
  await closeDuringSave(server, "edit", after);
  delete server.hooks.lostResponse;
  server.hooks.outcome = "committed";
}

// #1972: the Server applied the group, so its text is on the Server. The load settles the group and then opens the
// Chapter that the other tab set, by the rules of today. It sends no command on the Session of the group.
it("settles an applied group with a lost response at a load and opens the Chapter that another tab set current",
  async () => {
    const server = fakeServer(revision(APPLIED_REVISION, "雨夜。", "渡口。无人"));
    await closeAfterLostResponse(server);
    server.setCurrentInOtherTab(CHAPTER_B);
    const before = server.requests.length;
    const query = `${OUTCOME}${server.keys[0]}`;

    await withReload(server, heldTimers, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "乙章。", editable: true,
        save: "saved", failure: "", stored: NEW_SESSION });
    });
    const requests = server.requests.slice(before);
    expect(requests.indexOf(query) < requests.indexOf(CREATION)).toBe(true);
    expect({ requests: [...requests].sort(), edits: count(server, AUTHOR_EDIT), switches: server.switches,
      unexpected: server.unexpected }).toEqual({
      // The settlement reads the Editor Session of the group again for its base.
      requests: [...LOAD_READS, `${PROJECT_READ}/editor-sessions/${SESSION}`, query, CHAPTER_B_READ, CHALLENGE,
        CREATION, `${CHAPTER_B_READ}/open-proposals`].sort(),
      edits: 1, switches: [], unexpected: [] });
  });

// #1972: the Server applied the group, but the outcome Query of the load fails, so the result stays unknown. The Server
// base of the Session moved to the applied Revision, and that base would drop the records of the group: the page would
// show them as saved. The load keeps the Journal base, so the group stays in its recovery. Both orders of the Set
// Current Chapter of the other tab go through the same load step.
for (const order of ["before the load", "after the Project read of the load"] as const) {
  it(`keeps the Journal base and shows the text of an applied group with a lost response in its recovery when the `
    + `outcome Query of the load fails and another tab sets another Chapter current ${order}`, async () => {
    const server = fakeServer(revision(APPLIED_REVISION, "雨夜。", "渡口。无人"));
    await closeAfterLostResponse(server);
    server.hooks.outcome = "unavailable";
    if (order === "before the load") server.setCurrentInOtherTab(CHAPTER_B);
    const before = server.requests.length;
    const chapter = gate();
    if (order !== "before the load") server.gates.chapter = chapter.opened;

    await withReload(server, heldTimers, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
        save: "saving", failure: "", stored: SESSION });
    }, order === "before the load" ? undefined : async () => {
      const loading = load(server);
      await expect.poll(() => server.requests.slice(before).includes(CHAPTER_READ)).toBe(true);
      await expect.poll(() => server.requests.slice(before).includes(PROJECT_READ)).toBe(true);
      server.setCurrentInOtherTab(CHAPTER_B);
      chapter.open();
      return loading;
    });
    expect({ commands: commandsAfter(server, before), switches: server.switches, unexpected: server.unexpected })
      .toEqual({ commands: [], switches: [], unexpected: [] });
  });
}

// #1972: the same load step with no Chapter switch. Before it, the load showed the text as saved, sent no outcome
// Query, and the next input failed with "Author Edit acknowledgement does not converge".
it("settles an applied group with a lost response at a load, so the next input saves on the applied Revision",
  async () => {
    const NEXT = revision("018f0000-0000-7001-8000-000000000a74", "雨夜。", "渡口。无人。");
    const server = fakeServer([revision(APPLIED_REVISION, "雨夜。", "渡口。无人"), NEXT]);
    await closeAfterLostResponse(server);
    const query = `${OUTCOME}${server.keys[0]}`;

    const { timers, fire } = manualTimers();
    await withReload(server, timers, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
        save: "saved", failure: "", stored: SESSION });
      await type(root, "。");
      await expect.poll(() => unsettled(root)).toBe("1");
      fire();
      await expect.poll(() => root.querySelector("[data-save-state]")?.getAttribute("data-authoritative-revision-id"))
        .toBe(NEXT.revision_id);
      expect(shown(root)).toEqual({ text: "雨夜。\n渡口。无人。", editable: true, save: "saved", failure: "",
        stored: SESSION });
    });
    expect({ queries: server.requests.filter((request) => request.startsWith(OUTCOME)),
      editors: server.edits.map((edit) => [edit.editor_session_id, edit.expected_authoritative_revision_id]),
      switches: server.switches, unexpected: server.unexpected }).toEqual({ queries: [query],
      editors: [[SESSION, REVISION], [SESSION, APPLIED_REVISION]], switches: [], unexpected: [] });
  });

// #2261: a new tab takes over the open work of a closed tab, as a reload of that tab does.
it("takes over the unsent text of a closed tab in a new tab, and sends it one time", async () => {
  const server = fakeServer(revision(APPLIED_REVISION, "雨夜。", "渡口。无人"));
  await withView(server, async (root) => {
    await type(root, "无人");
    await expect.poll(() => unsettled(root)).toBe("1");
  });
  // The tab closed: the browser ended its lock, and its session storage went.
  releaseEditorSession(SESSION);
  server.requests.length = 0;

  const { timers, fire } = manualTimers();
  await withView(server, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
      save: "saving", failure: "", stored: SESSION });
    fire();
    await expect.poll(() => shown(root).save).toBe("saved");
  }, timers);
  expect({ edits: count(server, AUTHOR_EDIT), creations: count(server, CREATION), unexpected: server.unexpected })
    .toEqual({ edits: 1, creations: 0, unexpected: [] });
});

// The main case of #2261: the Server applied the group of the closed tab, its answer was lost, and input followed in
// the Journal before the tab closed. A reload of that tab and a new tab do the same: the outcome Query first, then one
// Author Edit of only the input that followed.
it.each([["a reload of that tab", true], ["a new tab", false]] as const)(
  "settles an applied group with a lost response and sends only the input that followed it, in %s",
  async (_name, reload) => {
    const NEXT = revision("018f0000-0000-7001-8000-000000000a74", "雨夜。", "渡口。无人。");
    const server = fakeServer([revision(APPLIED_REVISION, "雨夜。", "渡口。无人"), NEXT]);
    await closeAfterLostResponse(server, "。");
    if (!reload) sessionStorage.removeItem(ACTIVE_KEY);
    const before = server.requests.length;

    const { timers, fire } = manualTimers();
    await withReload(server, timers, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人。", editable: true,
        save: "saving", failure: "", stored: SESSION });
      fire();
      await expect.poll(() => root.querySelector("[data-save-state]")?.getAttribute("data-authoritative-revision-id"))
        .toBe(NEXT.revision_id);
    });
    const requests = server.requests.slice(before);
    const query = requests.indexOf(`${OUTCOME}${server.keys[0]}`);
    expect({ queryFirst: query >= 0 && query < requests.indexOf(AUTHOR_EDIT),
      editors: server.edits.map((edit) => [edit.editor_session_id, edit.expected_authoritative_revision_id]),
      creations: requests.filter((request) => request === CREATION).length, unexpected: server.unexpected }).toEqual({
      queryFirst: true, editors: [[SESSION, REVISION], [SESSION, APPLIED_REVISION]], creations: 0, unexpected: [] });
  });

// Rows 2 and 7 of #2261: the group of the closed tab went out with no answer. The take-over asks its outcome before
// each command, as a reload of that tab does (#1972), and sends no command for the group. The one Challenge is the
// Challenge that a new tab asks for with its Chapter read (#1899).
it.each([["has an unknown result", "still_unknown", "saving"], ["has no Admission", "rejected", "needs_attention"]] as
  const)("takes over a closed tab whose group %s, and asks its outcome first", async (_name, outcome, save) => {
  const server = fakeServer();
  await closeDuringSave(server, "edit");
  sessionStorage.removeItem(ACTIVE_KEY);
  server.hooks.outcome = outcome;
  const before = server.requests.length;

  await withReload(server, heldTimers, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
      save, failure: "", stored: SESSION });
  });
  expect({ queries: server.requests.slice(before).filter((request) => request.startsWith(OUTCOME)),
    commands: commandsAfter(server, before), unexpected: server.unexpected }).toEqual({
    queries: [`${OUTCOME}${server.keys[0]}`], commands: [CHALLENGE], unexpected: [] });
});

/** The text of a closed tab of Chapter A that types "无人" and closes. */
const RETAINED_TEXT = "雨夜。\n渡口。无人";

/** The texts of the closed tabs in local recovery. */
async function retained() {
  const journal = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  const rows = await requestResult(journal.transaction("metadata").objectStore("metadata").getAll()) as
    { key: string; value: { text: string } }[];
  journal.close();
  return rows.filter(({ key }) => key.endsWith(":earlier_journal")).map(({ value }) => value.text);
}

/** The marks of the partitions of the Journal, by Editor Session. */
async function marks() {
  const journal = await requestResult(indexedDB.open(scenario.journalName)) as IDBDatabase;
  const rows = await requestResult(journal.transaction("metadata").objectStore("metadata").getAll()) as
    { key: string; value: { by: string } }[];
  journal.close();
  return Object.fromEntries(rows.filter(({ key }) => key.startsWith("partition_closed:"))
    .map(({ key, value }) => [key.split(":")[3], value.by]));
}

// Item 2 of the examination of #2261: the taken Session is on the Current Chapter, and the read of the Current Chapter
// fails with 404. That read is not a step of the taken Session, so nothing is written, and the next new tab takes it.
it("writes nothing at a take-over when the read of the Current Chapter fails", async () => {
  const server = fakeServer();
  await closeDuringSave(server, "edit");
  server.hooks.outcome = "rejected";
  server.hooks.refused.push(CHAPTER_READ);

  await withView(server, async (root) => {
    await expect.poll(() => shown(root).stored, { timeout: 10_000 }).toBe(NEW_SESSION);
  });
  expect({ marks: await marks(), refused: server.hooks.refused, unexpected: server.unexpected }).toEqual({
    marks: {}, refused: [], unexpected: [] });
});

// Each end of a take-over: ready, transient (503), and repeat (404 \`resource_unavailable\`). The tab of Chapter A
// closed with a group whose answer did not come, and Chapter A is current.
it.each([["opens it", undefined, SESSION, {}], ["writes nothing when the Server is unavailable", "unavailable",
  NEW_SESSION, {}], ["marks it when the Server does not have the Session", "refused", NEW_SESSION,
  { [SESSION]: "scanned" }]] as const)("takes over a closed tab of the Current Chapter and %s",
  async (_name, failure, stored, mark) => {
    const server = fakeServer();
    await closeDuringSave(server, "edit");
    sessionStorage.removeItem(ACTIVE_KEY);
    server.hooks.outcome = "rejected";
    if (failure !== undefined) server.hooks[failure].push(SESSION_READ);

    await withView(server, async (root) => {
      await expect.poll(() => shown(root).stored, { timeout: 10_000 }).toBe(stored);
    });
    expect({ marks: await marks(), unexpected: server.unexpected }).toEqual({ marks: mark, unexpected: [] });
  });

// T12 of #2261: another tab set Chapter B current after the tab of Chapter A closed with text. A take-over sends no Set
// Current Chapter, so the partition of Chapter A is not a candidate: its text goes to local recovery one time, and the
// new tab opens a new Session on Chapter B.
it("takes over no closed tab of a Chapter that is not current, and retains its text", async () => {
  const server = fakeServer();
  await leaveTextAndSetB(server, "无人");
  releaseEditorSession(SESSION);
  server.requests.length = 0;

  await withView(server, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "乙章。", editable: true, save: "saved",
      failure: "", stored: NEW_SESSION });
  });
  // The partition is not a candidate, so the load reads nothing of its Session.
  expect({ switches: server.switches, sessionReads: count(server, SESSION_READ), marks: await marks(),
    retained: await retained(), unexpected: server.unexpected }).toEqual({ switches: [], sessionReads: 0,
    marks: { [SESSION]: "scanned" }, retained: [RETAINED_TEXT], unexpected: [] });
});

// Item 1 of the last examination of #2261: tab X on Chapter A sent Set Current Chapter B with its Session, the Server
// moved the base of that Session to B, and X closed before it wrote that base; another tab set A current again. The
// Journal base is on A, so a new tab takes the Session, and the Server base on B tells another Chapter at each load:
// the repeat class. The text goes to local recovery, and the load opens a new Session on A with no Set Current Chapter.
it("retains the text of a taken Session whose base on the Server is on another Chapter", async () => {
  const server = fakeServer();
  await closeDuringSave(server, "edit");
  sessionStorage.removeItem(ACTIVE_KEY);
  server.hooks.outcome = "rejected";
  // The command moved the base at a later activity position.
  server.world.storedChapter = CHAPTER_B;
  server.world.position += 1;
  server.world.storedPosition = server.world.position;

  await withView(server, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。", editable: true,
      save: "saved", failure: "", stored: NEW_SESSION });
  });
  expect({ switches: server.switches, marks: await marks(), retained: await retained(),
    unexpected: server.unexpected }).toEqual({ switches: [], marks: { [SESSION]: "scanned" },
    retained: [RETAINED_TEXT], unexpected: [] });
});

// The fallback of a take-over opens the Project as a load with no take-over does: the last Chapter went in another tab,
// so the Project read again is empty. No editor can show the text of the closed tab, so it goes to local recovery (#2606).
it("opens the empty Project when a take-over does not open and the Project has no Chapter now", async () => {
  const server = fakeServer();
  await closeDuringSave(server, "edit");
  sessionStorage.removeItem(ACTIVE_KEY);
  server.hooks.outcome = "rejected";
  server.hooks.unavailable.push(SESSION_READ);
  // The first Project read of the load names Chapter A; the read of the fallback finds no Chapter.
  server.hooks.beforeProjectRead.push(() => undefined, () => { server.world.current = ""; });

  const { databases, openSpy } = trackOpens();
  try {
    const { state } = await load(server);
    expect({ state: state.kind, marks: await marks(), retained: await retained(), held: (await navigator.locks.query()).held?.map(
      (lock) => lock.name), unexpected: server.unexpected }).toEqual({ state: "empty-project-ready",
      marks: { [SESSION]: "scanned" }, retained: [RETAINED_TEXT], held: [], unexpected: [] });
  } finally {
    closeTrackedDatabases(databases);
    openSpy.mockRestore();
  }
});

// #1972 covers only a group with no known result or no Admission. A group with a known conflict keeps the Chapter that
// the other tab set, as before. A change of ownership and a refused effect have no catch-up (ADR 0135). The text of a
// `target_mismatch` is of a Chapter that was deleted, so it goes to local recovery, and a new Session goes on (#2606).
it.each([
  ["a change of ownership", { conflict: "ownership_changed" }, { editable: false, save: "needs_attention", stored: SESSION }, [], []],
  ["a refused effect", { refusal: "target_mismatch" }, { editable: true, save: "saved", stored: NEW_SESSION },
    ["雨夜。\n渡口。无人"], [CHALLENGE, CREATION, ACTIVITY_READ]],
] as const)("opens the Chapter that another tab set current at a load when the group of the tab has %s",
  async (_, hooks, opened, kept, creates) => {
    const server = fakeServer();
    Object.assign(server.hooks, hooks);
    const { timers, fire } = manualTimers();
    await withView(server, async (root) => {
      await type(root, "无人");
      await expect.poll(() => unsettled(root)).toBe("1");
      fire();
      await expect.poll(() => shown(root).save).toBe("needs_attention");
    }, timers);
    releaseEditorSession(SESSION);
    server.setCurrentInOtherTab(CHAPTER_B);
    const before = server.requests.length;

    await withReload(server, heldTimers, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "乙章。", failure: "", ...opened });
      await expect.poll(() => [...root.querySelectorAll("[data-local-recovery-text]")].map((text) => text.textContent))
        .toEqual(kept);
    });
    expect({ requests: server.requests.slice(before).sort(), switches: server.switches,
      unexpected: server.unexpected }).toEqual({ requests: [...creates, "GET /api/v1/protocol", PROJECT_READ, "GET /api/v1/projects",
      `${PROJECT_READ}/manuscript/tree`, `${PROJECT_READ}/manuscript/statistics`, `${PROJECT_READ}/assistance`,
      `${PROJECT_READ}/skills`, CHAPTER_B_READ, `${CHAPTER_B_READ}/open-proposals`,
      `${PROJECT_READ}/editor-sessions/${SESSION}`].sort(), switches: [], unexpected: [] });
  });


// ADR 0135: the page closed before the catch-up after an open candidate stopped the group, so the load keeps the text
// of its Block in local recovery.
it("opens the Chapter that another tab set current at a load, and keeps the text of the group in local recovery, when "
  + "an open candidate stopped the group", async () => {
  const server = fakeServer();
  server.hooks.conflict = "proposal_head_present";
  const { timers, fire } = manualTimers();
  await withView(server, async (root) => {
    // The catch-up waits at its Project read, and the page closes.
    server.gates.project = new Promise(() => {});
    await type(root, "无人");
    await expect.poll(() => unsettled(root)).toBe("1");
    fire();
    await expect.poll(() => shown(root).editable).toBe(false);
    // The closed page still runs here. After this read it does not take the lock of its Session again, so the load gets it.
    await expect.poll(() => count(server, SESSION_READ)).toBe(1);
  }, timers);
  delete server.gates.project;
  releaseEditorSession(SESSION);
  server.setCurrentInOtherTab(CHAPTER_B);
  const before = server.requests.length;

  await withReload(server, heldTimers, async (root) => {
    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "乙章。", editable: true,
      save: "saved", failure: "", stored: NEW_SESSION });
    await expect.poll(() => [...root.querySelectorAll("[data-local-recovery-text]")].map((row) => row.textContent))
      .toEqual(["渡口。无人"]);
  });
  expect({ edits: server.requests.slice(before).filter((request) => request === AUTHOR_EDIT).length,
    switches: server.switches, unexpected: server.unexpected }).toEqual({ edits: 0, switches: [], unexpected: [] });
});

// #1972: a Set Current Chapter moves the Server base of the Session to the head of the Chapter. On a later Revision of
// another tab, the records of the group would not bind that base, and a later load would show them as saved. So the
// load opens the Chapter of the group at the base of its Session with no command, and each load shows the same
// recovery state.
it("shows the text of a group with no Admission on its Chapter at each load, with no Set Current Chapter, when another "
  + "tab also wrote a later Revision of that Chapter and set another Chapter current", async () => {
  const server = fakeServer();
  await closeDuringSaveAndSetB(server, "edit");
  server.hooks.outcome = "rejected";
  server.writeInOtherTab();
  const before = server.requests.length;
  for (let reload = 0; reload < 2; reload += 1) {
    await withReload(server, heldTimers, async (root) => {
      await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜。\n渡口。无人", editable: true,
        save: "needs_attention", failure: "", stored: SESSION });
    });
    releaseEditorSession(SESSION);
  }
  const load = [...LOAD_READS, CHAPTER_B_READ, CHAPTER_READ, `${CHAPTER_READ}/open-proposals`];
  // Only the first load asks the outcome: the answer settles the group.
  expect({ requests: server.requests.slice(before).sort(), switches: server.switches, unexpected: server.unexpected })
    .toEqual({ requests: [...load, ...load, `${OUTCOME}${server.keys[0]}`].sort(), switches: [], unexpected: [] });
});

it.each([
  { action: "no action", press: false },
  { action: "a pointer press", press: true },
])("gives the place of a search result clicked while the tab catches up to the editor of the later Revision, with "
  + "$action in the editor after the click", async ({ press }) => {
  const server = fakeServer();
  await withView(server, async (root) => {
    server.writeInOtherTab();
    const creation = gate();
    server.gates.creation = creation.opened;
    document.dispatchEvent(new Event("visibilitychange"));
    // The catch-up makes the editor read-only, and the new Editor Session of the later Revision waits.
    await expect.poll(() => server.requests.includes(CREATION)
      && !manuscriptIsEditable(manuscriptEditor(root, window))).toBe(true);
    await searchManuscriptFor(root, "渡口");
    await expect.poll(() => root.querySelector<HTMLElement>("[data-search-match]")).not.toBeNull();

    root.querySelector<HTMLElement>("[data-search-match]")!.click();
    // The read-only editor holds the place in its state until the new editor takes it.
    if (press) await userEvent.click(manuscriptEditor(root, window).querySelector("p")!);
    creation.open();

    await expect.poll(() => shown(root), { timeout: 10_000 }).toEqual({ text: "雨夜，风起。\n渡口。", editable: true,
      save: "saved", failure: "", stored: NEW_SESSION });
    for (let frame = 0; frame < 5; frame += 1) await new Promise(requestAnimationFrame);
    await expect.poll(() => getSelection()!.toString()).toBe(press ? "" : "渡口");
    expect(server.unexpected).toEqual([]);
  });
});
