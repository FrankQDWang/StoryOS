import { expect, it } from "vitest";

import type {
  DigestValue,
  GetEditorSessionResponse,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import type { ChallengeAdmissionTimers } from "../../src/challenge-admission-wait.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import {
  focusManuscriptEnd,
  manuscriptBody,
  manuscriptEditor,
  manuscriptIsEditable,
} from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import {
  CHAPTER,
  OWNER,
  PROJECT,
  SESSION,
  chapterRevision,
  closeTrackedDatabases,
  createAppliedAuthorEditResponse,
  createBrowserScenario,
  deleteJournal,
  emptyActivityStream,
  jsonResponse,
  requestHeaders,
  requestResult,
  requireDigestValue,
  requireRequestBody,
  trackDatabase,
} from "./scenario.ts";

const AUTHOR_EDIT_SCHEMA = "storyos.command.apply-author-edit.request.v2";

type Timer = { callback: () => void; timeout: number; cleared: boolean };

/**
 * The timers and the clock of the writing controller. The view gives each option to the controller, also `now`.
 * Each capture time is 1 ms after the capture time before it. Thus the real time between two inputs never gives
 * an idle boundary of 250 ms, and the counts are the same on each host (#2013).
 */
function injectedTimers(timers: Timer[], clock: { time: number }): ChallengeAdmissionTimers & { now: () => number } {
  return {
    setTimeoutImpl: (callback, timeout) => timers.push({ callback, timeout, cleared: false }) - 1,
    clearTimeoutImpl: (timer) => { if (typeof timer === "number" && timers[timer]) timers[timer].cleared = true; },
    now: () => { clock.time += 1; return clock.time; },
  };
}

async function sha256Hex(body: string) {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function journalIntentCount(name: string): Promise<number> {
  const database = await requestResult(indexedDB.open(name));
  try {
    return await requestResult(database.transaction("intents").objectStore("intents").count());
  } finally {
    database.close();
  }
}

/**
 * The Server refuses the first Author Edit Challenge with a rate limit, and then admits each group.
 * Each Author Edit applies on the current head. In the mode "unknown_outcome", the Server admits each Challenge,
 * the response of the first Author Edit is lost, and its outcome stays unknown.
 */
function rateLimitedServer(scenario: ReturnType<typeof createBrowserScenario>,
  mode: "rate_limit" | "unknown_outcome" = "rate_limit") {
  let session: GetEditorSessionResponse = { ...scenario.session, schema_id: "storyos.query.editor-session.response.v2" };
  let head = session.base_snapshot.authoritative_head_revision_id;
  let body = session.base_snapshot.materialized_revision.body;
  const challengeKeys: string[] = [];
  const authorEdits: string[] = [];
  const saved: number[] = [];
  let digest: DigestValue | undefined;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (path === "/api/v1/projects") {
      return jsonResponse({
        schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000013",
        owner_user_id: OWNER,
        projects: [{ project_scope: { owner_user_id: OWNER, project_id: PROJECT }, title: "Project A",
          revision: "1", open: { kind: "current_chapter", current_chapter_id: CHAPTER } }],
      });
    }
    if (path === `/api/v1/projects/${PROJECT}`) return jsonResponse(scenario.project);
    if (path === `/api/v1/projects/${PROJECT}/chapters/${CHAPTER}`) return jsonResponse(scenario.chapter);
    if (path === `/api/v1/projects/${PROJECT}/manuscript/tree`) {
      return jsonResponse({
        schema_id: "storyos.query.manuscript-tree.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000014",
        project_scope: scenario.project.project_scope,
        tree_revision: "2",
        snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000000032", project_scope: scenario.project.project_scope },
        volumes: [{ volume_id: "018f0000-0000-7001-8000-000000000815", title: "Volume A", order: "1",
          chapters: [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }] }],
      });
    }
    if (path.endsWith("/anti-forgery-challenges")) {
      const request = requireRequestBody(init);
      if (request.command_schema === AUTHOR_EDIT_SCHEMA) {
        challengeKeys.push(String(request.idempotency_key));
        digest = requireDigestValue(request.canonical_command_digest, "command digest");
        if (challengeKeys.length === 1 && mode === "rate_limit") {
          return new Response(JSON.stringify({ schema_id: "storyos.problem.v1",
            code: "challenge_rate_limited", message: "The command challenge rate limit is exceeded." }),
          { status: 429, headers: { "content-type": "application/json", "retry-after": "7" } });
        }
      }
      return jsonResponse({ nonce: "a".repeat(64), expires_at: "2026-08-15T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (path.endsWith("/editor-sessions")) return jsonResponse(scenario.session);
    if (path.endsWith(`/editor-sessions/${SESSION}`)) return jsonResponse(session);
    if (path.endsWith("/activity")) return emptyActivityStream();
    if (path.includes("/manuscript/author-edit-outcomes/")) {
      return jsonResponse({ schema_id: "storyos.query.apply-author-edit-outcome.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000081", project_scope: scenario.project.project_scope,
        outcome: { outcome_kind: "still_unknown", observation: { observation_kind: "admission_committed",
          command_id: "018f0000-0000-7001-8000-000000000311",
          author_command_admission_id: "018f0000-0000-7001-8000-000000000312", reconciliation_required: true } } });
    }
    if (path.endsWith("/manuscript/author-edits") && digest !== undefined) {
      const idempotencyKey = requestHeaders(init).get("idempotency-key") ?? "";
      const request = requireRequestBody(init);
      authorEdits.push(idempotencyKey);
      if (mode === "unknown_outcome") throw new TypeError("Failed to fetch");
      const units = request.author_edit_units as Array<{ normalized_primitives: Array<{ text: string }> }>;
      saved.push(units.length);
      for (const unit of units) body = `${body}${unit.normalized_primitives[0]!.text}`;
      const index = authorEdits.length;
      const id = (lead: string) => `018f0000-0000-7001-8000-00000000${lead}${String(index).padStart(2, "0")}`;
      const prior = head;
      head = id("a1");
      session = { ...session, correlation_id: id("a5"), base_snapshot: { ...session.base_snapshot,
        snapshot_id: id("a6"), project_activity_position: String(index), authoritative_head_revision_id: head,
        materialized_revision: chapterRevision(head, body),
        materialized_payload_digest: { algorithm: "sha256", profile: "storyos.canonical-payload.sha256.v1",
          value_hex_lowercase: await sha256Hex(body) },
        created_at: "2026-08-15T08:00:00.000Z" } };
      return jsonResponse(createAppliedAuthorEditResponse({ request, commandDigest: digest, idempotencyKey,
        commandId: id("a2"), authorCommandAdmissionId: id("a3"), receiptId: id("a4"), authoritativeRevisionId: head,
        authoritativeCommitId: id("a7"), projectActivityPosition: String(index), priorRevisionId: prior, body }));
    }
    throw new Error(`unexpected fetch ${init?.method ?? "GET"} ${path}`);
  };
  return { fetchImpl, challengeKeys, authorEdits, saved };
}

function boundHarness(mode: "rate_limit" | "unknown_outcome" = "rate_limit") {
  const scenario = createBrowserScenario();
  const server = rateLimitedServer(scenario, mode);
  const openDatabases = new Set<IDBDatabase>();
  let view: ReturnType<typeof mountStage1View> | undefined;
  const clock = { time: Date.parse("2026-08-15T08:00:00.000Z") };
  const mount = async (timers: Timer[]) => {
    document.body.innerHTML = '<main id="app"></main>';
    const loaded = await loadStoryOSWebState({ documentImpl: document,
      locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
      fetchImpl: server.fetchImpl, indexedDBImpl: indexedDB, cryptoImpl: crypto });
    view = mountStage1View(loaded.root, { ...loaded, writingTimers: injectedTimers(timers, clock) });
    if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
      trackDatabase(loaded.state.editor.database, openDatabases);
    }
    await expect.poll(() => loaded.root.querySelector("[contenteditable='true']") !== null).toBe(true);
    return loaded.root;
  };
  const unmount = () => {
    view?.unmount();
    closeTrackedDatabases(openDatabases);
  };
  const cleanup = async () => {
    unmount();
    document.body.replaceChildren();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  };
  /** Types 260 letters "x", which is more than one save has, or fewer when the editor stops input. */
  const typeMany = async (root: HTMLElement) => {
    let inputs = 0;
    while (manuscriptIsEditable(manuscriptEditor(root, window)) && inputs < 260) {
      await applyTrustedInput({ operation: "insert_text", text: "x" });
      inputs += 1;
    }
    return inputs;
  };
  const stopState = (root: HTMLElement) => ({ alert: root.querySelector('[role="alert"]')?.textContent,
    saveState: root.querySelector("[data-save-state]")?.getAttribute("data-save-state"),
    editable: manuscriptIsEditable(manuscriptEditor(root, window)) });
  return { scenario, server, mount, unmount, cleanup, typeMany, stopState };
}

function fireIdle(timers: Timer[]) {
  for (const timer of timers.filter((item) => item.timeout === 250 && !item.cleared)) {
    timer.cleared = true;
    timer.callback();
  }
}

const WAITS = { alert: undefined, saveState: "saving", editable: true };
/** Runs the idle timers until the tab saved all input. */
const savesAll = (root: HTMLElement, timers: Timer[]) => expect.poll(() => {
  fireIdle(timers);
  return root.querySelector("[data-save-state]")?.getAttribute("data-save-state");
}, { timeout: 15_000 }).toBe("saved");

// Issue 2579: input in the Journal does not count in the input bound of 240.
it("takes more input than one save has during a Challenge wait, and saves all of it in few saves after a reload", async () => {
  const { scenario, server, mount, unmount, cleanup, typeMany, stopState } = boundHarness();
  await cleanup();
  try {
    const timers: Timer[] = [];
    let root = await mount(timers);
    focusManuscriptEnd(manuscriptEditor(root, window), window);
    await applyTrustedInput({ operation: "insert_text", text: "!?" });
    await expect.poll(() => timers.some((timer) => timer.timeout === 250)).toBe(true);
    fireIdle(timers);
    await expect.poll(() => timers.some((timer) => timer.timeout === 7_000)).toBe(true);
    const inputs = await typeMany(root);
    expect({ inputs, ...stopState(root), challenges: server.challengeKeys.length, authorEdits: server.authorEdits })
      .toEqual({ inputs: 260, ...WAITS, challenges: 1, authorEdits: [] });
    await expect.poll(() => journalIntentCount(scenario.journalName), { timeout: 30_000 }).toBe(261);
    unmount();

    const reloadTimers: Timer[] = [];
    root = await mount(reloadTimers);
    const body = `Base!?${"x".repeat(260)}`;
    expect({ body: manuscriptBody(manuscriptEditor(root, window)), ...stopState(root),
      unsettled: root.querySelector("[data-save-state]")?.getAttribute("data-unsettled-intent-count") })
      .toEqual({ body, ...WAITS, unsettled: "261" });
    await savesAll(root, reloadTimers);
    // The frozen group goes first with its original key. The input of the wait follows it in full saves.
    expect({ body: manuscriptBody(manuscriptEditor(root, window)), challengeKeys: server.challengeKeys.slice(0, 2),
      first: server.authorEdits[0], saved: server.saved })
      .toEqual({ body, challengeKeys: [server.challengeKeys[0], server.challengeKeys[0]],
        first: server.challengeKeys[0], saved: [1, 240, 20] });
  } finally {
    await cleanup();
  }
}, 60_000);

it("takes more input than one save has behind a save with an unknown outcome", async () => {
  const { scenario, server, mount, cleanup, typeMany, stopState } = boundHarness("unknown_outcome");
  await cleanup();
  try {
    const timers: Timer[] = [];
    const root = await mount(timers);
    focusManuscriptEnd(manuscriptEditor(root, window), window);
    await applyTrustedInput({ operation: "insert_text", text: "!?" });
    await expect.poll(() => timers.some((timer) => timer.timeout === 250)).toBe(true);
    fireIdle(timers);
    await expect.poll(() => server.authorEdits.length).toBe(1);
    await expect.poll(() => root.querySelector("[data-save-state]")?.getAttribute("data-save-state")).toBe("saving");
    const inputs = await typeMany(root);
    // The Server has the Admission of the save, so its request does not go again.
    expect({ inputs, ...stopState(root), authorEdits: server.authorEdits.length })
      .toEqual({ inputs: 260, ...WAITS, authorEdits: 1 });
    await expect.poll(() => journalIntentCount(scenario.journalName), { timeout: 30_000 }).toBe(261);
  } finally {
    await cleanup();
  }
}, 60_000);
