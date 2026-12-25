import type { Root } from "react-dom/client";
import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import type {
  GetProjectResponse, MemoryEntryInspect,
} from "../../../../generated/typescript/storyos-public-release-1/client.mjs";

import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import statisticsFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-statistics.json";
import openProposalsFixture
  from "../../../../generated/golden-wire/storyos-public-release-1/list-chapter-open-proposals.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { SOURCE_SENTENCE } from "../../src/memory-section.tsx";
import { announceProjectDeleted } from "../../src/project-deleted.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { heldRequests, recordPages } from "./at-click-support.ts";
import { cardShown, renderSettingsCard } from "./settings-card-host.ts";
import {
  CHAPTER, OWNER, closeTrackedDatabases, createBrowserScenario, deleteJournal, emptyActivityStream, jsonResponse,
  trackDatabase,
} from "./scenario.ts";
import { historyEntries } from "../support/history-entries.ts";

// The settings card of a Project and its Project Instruction section (ADR 0094).
const PROJECT = "018f0000-0000-7001-8000-0000000a2001";
const FOREIGN = "018f0000-0000-7001-8000-0000000a2002";
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const INSTRUCTION = `/api/v1/projects/${PROJECT}/instruction`;
const MEMORY = `/api/v1/projects/${PROJECT}/memory-entries`;
const PROJECT_VIEW: GetProjectResponse = {
  schema_id: "storyos.query.project.response.v1",
  correlation_id: "018f0000-0000-7001-8000-0000000a2010",
  project_scope: SCOPE,
  paragraph_first_line: "indented",
  revision: "1",
  project: { project_id: PROJECT, title: "Settings Novel", open: { kind: "empty" } },
};

// An entry whose source is a Conversation, so that its origin line is a link to the workspace (#1692).
const CONVERSATION = "018f0000-0000-7001-8000-0000000a2019";
const SOURCED: MemoryEntryInspect = { memory_entry_id: "018f0000-0000-7001-8000-0000000a2018", entry_number: "1",
  version: "1", entry_type: "other", title: "铜铃", description: "铃声。", text: "铜铃会再响。",
  origin: "author_request", source: { kind: "conversation", conversation_id: CONVERSATION, availability: "available" },
  changed_at: "2026-11-17T08:30:00.000Z" };

type Sent = { method: string; path: string; key: string | null; nonce: string | null; body: unknown };
/** The answer of the fake Server to each `PUT .../instruction`, in order. */
type SaveAnswer = Response | Error | Promise<Response>;

/** A fake Server with one Project of the session whose current Revision 1 has the text `Old rule.`. */
function fakeServer(saves: SaveAnswer[] = [], entries: MemoryEntryInspect[] = []) {
  const sent: Sent[] = [];
  const nonces = new Map<string, string>();
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    sent.push({ method, path, key: headers.get("idempotency-key"), nonce: headers.get("x-storyos-anti-forgery"),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
    if (path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (path === "/api/v1/projects") {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000000a2011", owner_user_id: OWNER,
        projects: [{ project_scope: SCOPE, title: "Settings Novel", revision: "1", open: { kind: "empty" },
          archived: false }] });
    }
    if (path === `/api/v1/projects/${PROJECT}`) return jsonResponse(PROJECT_VIEW);
    if (path === `/api/v1/projects/${PROJECT}/manuscript/tree`) {
      return jsonResponse({ project_scope: SCOPE, tree_revision: "1", volumes: [],
        snapshot: { snapshot_id: "018f0000-0000-7001-8000-0000000a2012", project_scope: SCOPE } });
    }
    if (path === INSTRUCTION && method === "GET") {
      return jsonResponse({ schema_id: "storyos.query.project-instruction.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000000a2013", project_scope: SCOPE,
        instruction: { instruction_revision_id: "018f0000-0000-7001-8000-0000000a2014", revision: "1",
          text: "Old rule." } });
    }
    if (path === MEMORY) {
      return jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000000a2017", project_scope: SCOPE, entries });
    }
    if (path.endsWith("/anti-forgery-challenges")) {
      // As the Server, one nonce for each idempotency key: "a" * 64 for the first key, then "b" * 64.
      const key = (JSON.parse(String(init?.body)) as { idempotency_key: string }).idempotency_key;
      if (!nonces.has(key)) nonces.set(key, String.fromCharCode(97 + nonces.size).repeat(64));
      const nonce = nonces.get(key)!;
      return jsonResponse({ nonce, expires_at: "2026-11-16T12:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1" });
    }
    if (path === INSTRUCTION && method === "PUT") {
      const answer = saves.shift();
      if (answer === undefined) throw new Error("no save answer");
      if (answer instanceof Error) throw answer;
      // Two tests use the same row, so each one gets a copy of its answer.
      return answer instanceof Response ? answer.clone() : answer;
    }
    return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
  };
  return { sent, fetchImpl };
}

function saved(effect: Record<string, unknown>): Response {
  return jsonResponse({ schema_id: "storyos.command.update-project-instruction.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000000a2015", project_scope: SCOPE, effect });
}

const challengeRefused = () => jsonResponse({ schema_id: "storyos.problem.v1", code: "challenge_invalid",
  message: "The challenge is invalid." }, 422);

const applied = (revision: string) => saved({ kind: "authoritative_applied", revision,
  instruction_revision_id: "018f0000-0000-7001-8000-0000000a2016", project_activity_position: "7" });

const roots: Root[] = [];

async function open(pathname: string, fetchImpl: typeof fetch) {
  // The settings card is in `document.body`, so the view of an earlier open goes first.
  for (const root of roots.splice(0)) root.unmount();
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document, fetchImpl, cryptoImpl: crypto,
    locationImpl: { origin: location.origin, pathname } });
  roots.push(mountStage1View(loaded.root, loaded));
  return loaded;
}

/** Renders the settings card with an owner that records each close and each source that the card gave. */
async function settingsPage(fetchImpl: typeof fetch, refuse?: () => string | undefined) {
  for (const earlier of roots.splice(0)) earlier.unmount();
  const { root, events } = renderSettingsCard({ scope: SCOPE, fetchImpl, refuse });
  roots.push(root);
  await expect.poll(() => field()?.value).toBe("Old rule.");
  return events;
}

const field = () => document.querySelector<HTMLTextAreaElement>("[data-project-instruction]");
/** The save button is usable again: the save got its answer. The applied sentence shows at the click (ADR 0123). */
const answered = () => expect.poll(() => document.querySelector<HTMLButtonElement>("[data-project-instruction-save]")
  ?.disabled).toBe(false);
const outcome = () => document.querySelector("[data-project-instruction-outcome]")?.textContent;
const confirmStep = () => document.querySelector("[data-settings-leave-confirm]")?.textContent;
const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();

function type(text: string) {
  const textarea = field()!;
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, text);
  textarea.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Whether the page sets the leave prompt of the browser for a reload or a close of the tab. */
function leavePrompt(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
}

const puts = (sent: Sent[]) => sent.filter((request) => request.method === "PUT");

/** The request body of a save of `text` on `expected`, with the correlation identity that the page chose. */
function saveBody(sent: Sent | undefined, text: string, expected: string) {
  const { correlation_id: correlationId } = (sent?.body as { update_project_instruction_input: {
    correlation_id: string } }).update_project_instruction_input;
  return { command_schema: "storyos.command.update-project-instruction.request.v1",
    update_project_instruction_input: { text, expected_instruction_revision: expected,
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: "storyos.web-security-policy.release-1.v1", correlation_id: correlationId } };
}

afterEach(() => {
  for (const root of roots.splice(0)) root.unmount();
  document.body.replaceChildren();
  sessionStorage.clear();
});

it("opens the workspace with the settings card at the settings address of a Project of the session, and no other"
  + " Project or path", async () => {
  const server = fakeServer();
  const loaded = await open(`/projects/${PROJECT}/settings/`, server.fetchImpl);
  expect([loaded.state.kind, loaded.settingsShown]).toEqual(["empty-project-ready", true]);
  await expect.poll(() => field()?.value).toBe("Old rule.");
  const card = document.querySelector("[data-project-settings]")!;
  expect({ shown: cardShown(), modal: card.closest("dialog")?.matches(":modal"),
    workspace: loaded.root.querySelector("[data-writing-workspace]") !== null,
    lines: [...card.querySelectorAll("h2, .settings-hint, [data-return-to-writing]")]
      .map((element) => element.textContent || element.getAttribute("aria-label")) }).toEqual({
    shown: true, modal: true, workspace: true,
    lines: ["项目设置", "关闭", "项目指令", "保存后从下一次请求开始生效，进行中的请求不受影响。", "记忆", SOURCE_SENTENCE, "人物",
      SOURCE_SENTENCE, "正文", "用于这本书的所有段落。你单独改过的段落不变。"],
  });
  expect(server.sent.filter(({ path }) => path === INSTRUCTION || path === MEMORY).length).toBe(2);

  // The Project of another owner: the Server gives 404 for it, and the page reads the list of the home page, which does
  // not name it. The page reads nothing of the Project after that.
  const foreign: string[] = [];
  const foreignFetch: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    foreign.push(request);
    if (request === "GET /api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (request === `GET /api/v1/projects/${FOREIGN}`) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (request === "GET /api/v1/projects") {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-0000000a2011", owner_user_id: OWNER,
        projects: [{ project_scope: SCOPE, title: "Settings Novel", revision: "1", open: { kind: "empty" },
          archived: false }] });
    }
    throw new Error(`unexpected request: ${request}`);
  };
  const blocked = await open(`/projects/${FOREIGN}/settings`, foreignFetch);
  const requests = ["GET /api/v1/protocol", `GET /api/v1/projects/${FOREIGN}`, "GET /api/v1/projects"];
  await expect.poll(() => foreign.length).toBe(requests.length);
  expect([blocked.state.kind, blocked.state.kind === "project-blocked" && blocked.state.code, foreign,
    document.querySelector("[data-project-settings]")]).toEqual(["project-blocked", "project_unavailable", requests,
    null]);

  for (const pathname of ["/projects/not-a-uuid/settings", `/projects/${PROJECT}/settings/extra`,
    `/projects/${PROJECT}/SETTINGS`]) {
    const invalid = fakeServer();
    const state = (await open(pathname, invalid.fetchImpl)).state;
    expect([state.kind, state.kind === "project-blocked" && state.code, invalid.sent])
      .toEqual(["project-blocked", "project_url_invalid", []]);
  }
});

it("shows the gear control in the tree footer of a workspace with no Chapter", async () => {
  const loaded = await open(`/projects/${PROJECT}`, fakeServer().fetchImpl);
  expect(loaded.state.kind).toBe("empty-project-ready");
  await expect.poll(() => loaded.root.querySelector(".tree-panel .tree-footer a[aria-label=\"项目设置\"]")
    ?.getAttribute("href")).toBe(`/projects/${PROJECT}/settings`);
});

// #2225: these views have no Local Edit Journal, so they learn of a delete in another tab from that tab (ADR 0120).
for (const [view, pathname] of [["settings card", `/projects/${PROJECT}/settings`],
  ["workspace with no Chapter", `/projects/${PROJECT}`]] as const) {
  it(`shows 此项目已删除 on the ${view} when another tab deletes the Project`, async () => {
    const loaded = await open(pathname, fakeServer().fetchImpl);
    const shown = () => ({ state: loaded.root.dataset.bootState, card: cardShown(),
      heading: loaded.root.querySelector("[data-project-deleted] h1")?.textContent });
    await expect.poll(shown).toEqual({ state: "empty-project-ready", card: view === "settings card", heading: undefined });
    const otherTab = new BroadcastChannel("storyos-project-deleted");
    otherTab.postMessage(SCOPE);
    otherTab.close();
    await expect.poll(shown).toEqual({ state: "project-deleted", card: false, heading: "此项目已删除" });
  });
}

it("reads the Project list at the return to the front, and stays open while the list names the Project", async () => {
  const server = fakeServer();
  const loaded = await open(`/projects/${PROJECT}/settings`, server.fetchImpl);
  // The instruction read starts after the effects of the view.
  await expect.poll(() => field()?.value).toBe("Old rule.");
  const lists = () => server.sent.filter((request) => request.path === "/api/v1/projects").length;
  const before = lists();
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(lists).toBe(before + 1);
  // No event ends the check of the list (the view discards the promise of `confirmProjectDeleted`), so a short wait.
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  expect([loaded.root.dataset.bootState, cardShown()]).toEqual(["empty-project-ready", true]);
});

it("shows 此项目已删除 when the delete came while the page opened", async () => {
  // The Journal of an open Project tells of a delete as this does, also before the view starts.
  announceProjectDeleted(PROJECT);
  const loaded = await open(`/projects/${PROJECT}/settings`, fakeServer().fetchImpl);
  await expect.poll(() => loaded.root.querySelector("[data-project-deleted] h1")?.textContent).toBe("此项目已删除");
});

/** A fake Server of a Project with one open Chapter and its workspace, and the Memory Entries `entries`. */
function readyServer(entries: MemoryEntryInspect[]) {
  const scenario = createBrowserScenario();
  const scope = scenario.project.project_scope;
  const project = `/api/v1/projects/${scope.project_id}`;
  const routes = new Map<string, () => Response>([
    ["GET /api/v1/protocol", () => jsonResponse(RELEASE_1_PROTOCOL_PROFILE)],
    ["GET /api/v1/projects", () => jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
      correlation_id: "018f0000-0000-7001-8000-0000000a2031", owner_user_id: OWNER,
      projects: [{ project_scope: scope, title: "Project A", revision: "1", open: scenario.project.project.open }] })],
    [`GET ${project}`, () => jsonResponse(scenario.project)],
    [`GET ${project}/chapters/${CHAPTER}`, () => jsonResponse(scenario.chapter)],
    [`GET ${project}/manuscript/tree`, () => jsonResponse({ project_scope: scope, tree_revision: "1",
      snapshot: { snapshot_id: "018f0000-0000-7001-8000-0000000a2032", project_scope: scope },
      volumes: [{ volume_id: "018f0000-0000-7001-8000-0000000a2033", title: "Volume A", order: "1",
        chapters: [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }] }] })],
    [`POST ${project}/anti-forgery-challenges`, () => jsonResponse({ nonce: "a".repeat(64),
      expires_at: "2026-11-20T08:05:00.000Z", limit_profile_revision: "storyos.foundation.absolute.v1" })],
    [`POST ${project}/editor-sessions`, () => jsonResponse(scenario.session)],
    [`GET ${project}/activity`, emptyActivityStream],
    [`GET ${project}/chapters/${CHAPTER}/open-proposals`, () => jsonResponse({ ...openProposalsFixture,
      project_scope: scope, chapter_id: CHAPTER, proposals: [] })],
    [`GET ${project}/manuscript/statistics`, () => jsonResponse({ ...statisticsFixture, project_scope: scope })],
    [`GET ${project}/assistance`, () => jsonResponse({ ...assistanceFixture, project_scope: scope })],
    [`GET ${project}/skills`, () => jsonResponse({ ...skillsFixture, project_scope: scope, skills: [] })],
    [`GET ${project}/instruction`, () => jsonResponse({ schema_id: "storyos.query.project-instruction.response.v1",
      correlation_id: "018f0000-0000-7001-8000-0000000a2035", project_scope: scope,
      instruction: { instruction_revision_id: "018f0000-0000-7001-8000-0000000a2036", revision: "1",
        text: "Old rule." } })],
    // A Conversation that is gone: the panel shows its sentence of a failed open.
    [`GET ${project}/conversations/${CONVERSATION}`, () => jsonResponse({ schema_id: "storyos.problem.v1",
      code: "resource_unavailable", message: "Not found." }, 404)],
  ]);
  const memory = `GET ${project}/memory-entries`;
  routes.set(memory, () => jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000000a2034", project_scope: scope, entries }));
  const requests: string[] = [];
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    requests.push(request);
    const route = routes.get(request);
    if (route === undefined) {
      unexpected.push(request);
      throw new Error(`unexpected request: ${request}`);
    }
    return route();
  };
  return { scenario, scope, memory, requests, unexpected, fetchImpl };
}

/** Opens the workspace of `server` at `address`, runs `body`, and then removes the Journal and the address. */
async function inWorkspace(server: ReturnType<typeof readyServer>, address: string,
  body: (loaded: Awaited<ReturnType<typeof open>>) => Promise<void>) {
  const startAddress = location.href;
  const openDatabases = new Set<IDBDatabase>();
  await deleteJournal(server.scenario.journalName);
  history.replaceState(null, "", address);
  try {
    const loaded = await open(address, server.fetchImpl);
    if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
      trackDatabase(loaded.state.editor.database, openDatabases);
    }
    await expect.poll(() => loaded.root.querySelector("[contenteditable='true']") !== null).toBe(true);
    await expect.poll(() => server.requests.includes(`GET /api/v1/projects/${server.scope.project_id}/activity`))
      .toBe(true);
    await body(loaded);
  } finally {
    for (const root of roots.splice(0)) root.unmount();
    closeTrackedDatabases(openDatabases);
    sessionStorage.removeItem(`active_session:${OWNER}:${server.scope.project_id}`);
    await deleteJournal(server.scenario.journalName);
    history.replaceState(null, "", startAddress);
  }
}

it("shows no intent and no question in the writing workspace of an open Chapter (ADR 0101)", async () => {
  const intent = { text: "他想在涨水前把船修好。", questions: ["母亲的信在谁手里？"], recorded_at: "2026-11-20T08:30:00.000Z",
    chapter: { chapter_id: CHAPTER, title: "Chapter A", availability: "available" as const } };
  const server = readyServer([{ memory_entry_id: "018f0000-0000-7001-8000-0000000a2030",
    entry_number: "1", version: "2", entry_type: "character", title: "林舟", description: "船夫。", text: "他看灯。",
    origin: "chapter", source: null, changed_at: "2026-11-20T08:00:00.000Z", intent }]);
  await inWorkspace(server, `/projects/${server.scope.project_id}`, async () => {
    expect([[intent.text, ...intent.questions].filter((text) => document.body.textContent!.includes(text)),
      server.requests.includes(server.memory), server.unexpected]).toEqual([[], false, []]);
  });
});

/** The composer field of the writing assistant. */
const composer = () => document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
const gear = () => document.querySelector<HTMLElement>("[data-project-settings-link]")!;

// docs/design/ui-standards.md, "Settings card": the gear control opens the card at once over the workspace, with one
// history entry. The workspace below does not change. A close goes back over that entry, so Back after a close does
// not open the card again, and Back while the card shows closes it with no page load.
it("opens the card over the workspace from the gear control, and Back and Forward close and open it", async () => {
  const server = readyServer([]);
  const workspace = `/projects/${server.scope.project_id}`;
  const settings = `${workspace}/settings`;
  await inWorkspace(server, workspace, async () => {
    // A load of a page removes this mark.
    Object.assign(globalThis, { settingsCardMark: true });
    const editorText = document.querySelector(".editor-panel .ProseMirror")!.textContent;
    composer().focus();
    await applyTrustedInput({ operation: "insert_text", text: "Draft." });
    const entries = historyEntries();
    gear().click();
    await expect.poll(cardShown).toBe(true);
    const opened = { path: location.pathname, entries: entries(),
      title: document.querySelector("[data-project-settings] h2")?.textContent,
      focused: document.activeElement?.getAttribute("data-settings-item") };
    await expect.poll(() => field()?.value).toBe("Old rule.");
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => [cardShown(), location.pathname]).toEqual([false, workspace]);
    const closed = { focused: document.activeElement === gear(), draft: composer().value,
      editor: document.querySelector(".editor-panel .ProseMirror")!.textContent === editorText };

    gear().click();
    await expect.poll(cardShown).toBe(true);
    history.back();
    await expect.poll(() => [cardShown(), location.pathname]).toEqual([false, workspace]);
    history.forward();
    await expect.poll(() => [cardShown(), location.pathname]).toEqual([true, settings]);
    click("[data-return-to-writing]");
    await expect.poll(() => [cardShown(), location.pathname]).toEqual([false, workspace]);

    expect({ opened, closed, mark: "settingsCardMark" in globalThis, unexpected: server.unexpected }).toEqual({
      opened: { path: settings, entries: 1, title: "项目设置", focused: "instruction" },
      closed: { focused: true, draft: "Draft.", editor: true },
      mark: true, unexpected: [] });
  });
});

// The settings address opens the workspace with the card, also after a reload. It has no history entry of the
// workspace before it, so the close replaces the address.
it("opens the workspace with the card at the settings address, and the close replaces the address", async () => {
  const server = readyServer([]);
  const workspace = `/projects/${server.scope.project_id}`;
  await inWorkspace(server, `${workspace}/settings`, async (loaded) => {
    await expect.poll(cardShown).toBe(true);
    const entries = historyEntries();
    const state = loaded.root.dataset.bootState;
    click("[data-return-to-writing]");
    await expect.poll(() => [cardShown(), location.pathname]).toEqual([false, workspace]);
    expect({ state, entries: entries(), focused: document.activeElement === gear(),
      unexpected: server.unexpected }).toEqual({ state: "project-ready", entries: 0, focused: true, unexpected: [] });
  });
});

// A close while a save waits closes at the click. A failure of the save shows the card again at its section with its
// sentence, and the address is the settings address again, so that Back closes it.
it("shows the card again at its section after a close when the save fails", async () => {
  const server = readyServer([]);
  const instruction = `PUT /api/v1/projects/${server.scope.project_id}/instruction`;
  let answer: (response: Response) => void = () => {};
  const held = new Promise<Response>((resolve) => { answer = resolve; });
  const fetchImpl = server.fetchImpl;
  server.fetchImpl = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    return `${init?.method ?? "GET"} ${path}` === instruction ? held : fetchImpl(input, init);
  };
  const workspace = `/projects/${server.scope.project_id}`;
  await inWorkspace(server, workspace, async () => {
    gear().click();
    await expect.poll(() => field()?.value).toBe("Old rule.");
    type("Stale rule.");
    click("[data-project-instruction-save]");
    await expect.poll(() => field()?.readOnly).toBe(true);
    click('[data-settings-item="memory"]');
    click("[data-return-to-writing]");
    await expect.poll(() => [cardShown(), location.pathname]).toEqual([false, workspace]);
    const closed = { mounted: field() !== null, focused: document.activeElement === gear() };
    answer(jsonResponse({ schema_id: "storyos.command.update-project-instruction.response.v1",
      correlation_id: "018f0000-0000-7001-8000-0000000a2037", project_scope: server.scope,
      effect: { kind: "conflicted", reason: "stale_instruction_revision" } }));
    await expect.poll(() => [cardShown(), location.pathname]).toEqual([true, `${workspace}/settings`]);
    expect({ closed, outcome: outcome(), panel: shownPanel(), value: field()?.value }).toEqual({
      closed: { mounted: true, focused: true }, outcome: SENTENCE.conflicted, panel: "instruction", value: "Stale rule." });
  });
});

// A source link closes the card and opens its Chapter or its Conversation with no page load. The editor or the
// composer gets the focus.
it.each([
  { kind: "chapter", source: { kind: "chapter" as const, chapter_id: CHAPTER, title: "Chapter A",
    availability: "available" as const }, focus: ".editor-panel .ProseMirror" },
  { kind: "conversation", source: { kind: "conversation" as const, conversation_id: CONVERSATION,
    availability: "available" as const }, focus: 'textarea[name="assistant-message"]' },
])("opens a $kind source in the workspace with no page load, and focuses it", async ({ kind, source, focus }) => {
  const server = readyServer([{ ...SOURCED, origin: kind === "chapter" ? "chapter" : "conversation", source }]);
  const workspace = `/projects/${server.scope.project_id}`;
  await inWorkspace(server, workspace, async () => {
    Object.assign(globalThis, { settingsCardMark: true });
    gear().click();
    await expect.poll(cardShown).toBe(true);
    click('[data-settings-item="memory"]');
    await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
    click(SOURCE);
    await expect.poll(() => [cardShown(), location.pathname + location.search]).toEqual([false, workspace]);
    await expect.poll(() => document.activeElement === document.querySelector(focus)).toBe(true);
    const conversationRead = `GET ${workspace.replace("/projects", "/api/v1/projects")}/conversations/${CONVERSATION}`;
    expect({ mark: "settingsCardMark" in globalThis, read: server.requests.includes(conversationRead),
      unexpected: server.unexpected }).toEqual({ mark: true, read: kind === "conversation", unexpected: [] });
  });
});

const SENTENCE = {
  applied: "已保存。新的指令从下一次请求开始生效。",
  unchanged: "没有改动。",
  conflicted: "项目指令已在别处修改。请刷新后再保存。",
  overLimit: "项目指令太长，没有保存。请缩短后再保存。",
  unknown: "无法确认是否已保存，请再试一次。",
};
const OVER_LIMIT = "字".repeat(32_001);
const rows: Array<[string, string, SaveAnswer, string]> = [
  ["authoritative_applied", "New rule.", applied("2"), SENTENCE.applied],
  ["no_effect", "Old rule.", saved({ kind: "no_effect", reason: "text_unchanged" }), SENTENCE.unchanged],
  ["conflicted", "Stale rule.", saved({ kind: "conflicted", reason: "stale_instruction_revision" }),
    SENTENCE.conflicted],
  ["instruction_over_item_limit", OVER_LIMIT, jsonResponse({ schema_id: "storyos.problem.v1",
    code: "instruction_over_item_limit", message: "The text is above the item limit." }, 422), SENTENCE.overLimit],
  ["a lost response", "Lost rule.", new TypeError("Failed to fetch"), SENTENCE.unknown],
];

it.each(rows)("shows the sentence of %s and sends the text with the revision that it read", async (_, text, answer,
  sentence) => {
  const server = fakeServer([answer]);
  await settingsPage(server.fetchImpl);
  type(text);
  click("[data-project-instruction-save]");
  await answered();
  await expect.poll(outcome).toBe(sentence);
  const [request] = puts(server.sent);
  expect([request?.body, field()?.value]).toEqual([saveBody(request, text, "1"), text]);
});

// ADR 0123: the sentence of an applied save shows at the click, while the Command Challenge waits. The input stays
// read-only and the leave question stays on until the answer. Each other end shows its sentence of `main`.
it.each(rows)("shows the applied sentence at the click for %s, and then the sentence of the answer", async (_, text,
  answer, sentence) => {
  const server = fakeServer([answer]);
  const challenge = heldRequests(server.fetchImpl);
  await settingsPage(challenge.fetchImpl);
  type(text);
  const unchanged = text === "Old rule.";
  const pages = recordPages(outcome);
  click("[data-project-instruction-save]");
  await expect.poll(challenge.held).toBe(1);
  expect({ outcome: outcome(), readOnly: field()?.readOnly, leave: leavePrompt(),
    disabled: document.querySelector<HTMLButtonElement>("[data-project-instruction-save]")?.disabled })
    .toEqual({ outcome: unchanged ? undefined : SENTENCE.applied, readOnly: true, leave: !unchanged, disabled: true });
  challenge.release();
  await answered();
  expect({ pages: pages.stop(), text: field()?.value, leave: leavePrompt(), puts: puts(server.sent).length })
    .toEqual({ pages: [undefined, ...new Set(unchanged ? [sentence] : [SENTENCE.applied, sentence])], text,
      leave: !unchanged && sentence !== SENTENCE.applied, puts: 1 });
});

// Issue 2623: the sentence is about the saved text only. The sentence of a save that did not apply says what to do with
// the text, so it stays during the edit.
it.each(rows.filter(([name]) => ["authoritative_applied", "instruction_over_item_limit"].includes(name)))(
  "ends only the applied sentence at the next input after %s", async (name, text, answer, sentence) => {
    const server = fakeServer([answer]);
    await settingsPage(server.fetchImpl);
    type(text);
    click("[data-project-instruction-save]");
    await answered();
    await expect.poll(outcome).toBe(sentence);
    type("Next rule.");
    await expect.poll(leavePrompt).toBe(true);
    expect([outcome(), field()?.value]).toEqual([name === "authoritative_applied" ? undefined : sentence, "Next rule."]);
  });

it("keeps the new revision after a save and sends the same idempotency key after a lost response", async () => {
  let answerFirst: (response: Response) => void = () => {};
  const server = fakeServer([new Promise<Response>((resolve) => { answerFirst = resolve; }),
    new TypeError("Failed to fetch"), applied("3")]);
  const navigated = await settingsPage(server.fetchImpl);
  type("");
  click("[data-project-instruction-save]");
  await expect.poll(() => puts(server.sent).length).toBe(1);
  expect([document.querySelector<HTMLButtonElement>("[data-project-instruction-save]")?.disabled,
    field()?.readOnly]).toEqual([true, true]);
  answerFirst(applied("2"));
  await answered();
  await expect.poll(outcome).toBe(SENTENCE.applied);
  // The empty text is a correct save, and the page has no unsaved change after it.
  expect([field()?.value, leavePrompt()]).toEqual(["", false]);

  type("Second rule.");
  click("[data-project-instruction-save]");
  await expect.poll(outcome).toBe(SENTENCE.unknown);
  click("[data-project-instruction-save]");
  await answered();
  await expect.poll(outcome).toBe(SENTENCE.applied);
  const [first, lost, retry] = puts(server.sent);
  expect([first?.body, lost?.body, retry?.body, retry?.key === lost?.key, first?.key === lost?.key, navigated])
    .toEqual([saveBody(first, "", "1"), saveBody(lost, "Second rule.", "2"), lost?.body, true, false, []]);
});

it("sends the next save with a new idempotency key and a new Challenge after a refused Challenge", async () => {
  const server = fakeServer([challengeRefused(), applied("2")]);
  await settingsPage(server.fetchImpl);
  type("New rule.");
  click("[data-project-instruction-save]");
  await expect.poll(outcome).toBe(SENTENCE.unknown);
  click("[data-project-instruction-save]");
  await answered();
  await expect.poll(outcome).toBe(SENTENCE.applied);
  const [refused, retry] = puts(server.sent);
  const challenges = server.sent.filter((request) => request.path.endsWith("/anti-forgery-challenges")).length;
  expect([refused?.nonce, retry?.nonce, typeof retry?.key, retry?.key === refused?.key, challenges])
    .toEqual(["a".repeat(64), "b".repeat(64), "string", false, 2]);
});

it("asks one time before the author closes the card with a text that is not saved", async () => {
  const server = fakeServer();
  const closed = await settingsPage(server.fetchImpl);
  expect(leavePrompt()).toBe(false);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  expect([closed, confirmStep()]).toEqual([["close card"], undefined]);

  const events = await settingsPage(server.fetchImpl);
  type("Unsaved rule.");
  await expect.poll(leavePrompt).toBe(true);
  click("[data-return-to-writing]");
  await expect.poll(confirmStep).toBe("项目指令有未保存的修改确定离开吗？离开留下");
  click("[data-settings-stay]");
  await expect.poll(confirmStep).toBe(undefined);
  // The owner of the card does nothing at 留下 after a close of the card itself.
  expect([field()?.value, events, leavePrompt(), cardShown()]).toEqual(["Unsaved rule.", ["stay card"], true, true]);

  click("[data-return-to-writing]");
  await expect.poll(confirmStep).toBeDefined();
  click("[data-settings-leave]");
  await expect.poll(cardShown).toBe(false);
  expect([events, puts(server.sent), leavePrompt()]).toEqual([["stay card", "close card"], [], false]);
});

// docs/design/ui-standards.md, "Card over the workspace": Esc and a click beside the card close it. The question is a
// small modal card over it. Its focus starts on 留下, Esc is 留下, and after 留下 the focus goes back to the cross.
it("closes the card with Esc and with a click beside it, and asks in a small modal card that Esc answers with 留下",
  async () => {
    const server = fakeServer();
    const escape = await settingsPage(server.fetchImpl);
    await userEvent.keyboard("{Escape}");
    await expect.poll(cardShown).toBe(false);
    const beside = await settingsPage(server.fetchImpl);
    const layer = document.querySelector("[data-project-settings]")!.closest("dialog")!;
    layer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    layer.click();
    await expect.poll(cardShown).toBe(false);

    const events = await settingsPage(server.fetchImpl);
    type("Unsaved rule.");
    await expect.poll(leavePrompt).toBe(true);
    const cross = document.querySelector<HTMLElement>("[data-return-to-writing]")!;
    cross.focus();
    await userEvent.keyboard("{Escape}");
    await expect.poll(confirmStep).toBeDefined();
    const card = document.querySelector("[data-settings-leave-confirm]")!;
    const shown = { role: card.closest("dialog")?.getAttribute("role"), modal: card.closest("dialog")?.matches(":modal"),
      title: card.querySelector("h2")?.textContent, focused: document.activeElement?.textContent };
    await userEvent.keyboard("{Escape}");
    await expect.poll(confirmStep).toBe(undefined);
    expect({ escape, beside, shown, focusedCross: document.activeElement === cross, events, value: field()?.value,
      card: cardShown() }).toEqual({
      escape: ["close card"], beside: ["close card"],
      shown: { role: "alertdialog", modal: true, title: "项目指令有未保存的修改", focused: "留下" },
      focusedCross: true, events: ["stay card"], value: "Unsaved rule.", card: true,
    });
  });

// Back of the browser closes the card. With a text that is not saved it asks first: 留下 keeps the card, and its owner
// goes forward to the settings address again.
it("asks at Back with a text that is not saved, and tells the owner of 留下 and of 离开", async () => {
  const server = fakeServer();
  const { root, events, close } = renderSettingsCard({ scope: SCOPE, fetchImpl: server.fetchImpl });
  roots.push(root);
  await expect.poll(() => field()?.value).toBe("Old rule.");
  type("Unsaved rule.");
  await expect.poll(leavePrompt).toBe(true);
  close("back");
  await expect.poll(confirmStep).toBeDefined();
  click("[data-settings-stay]");
  await expect.poll(confirmStep).toBe(undefined);
  const stayed = [...events];
  close("back");
  await expect.poll(confirmStep).toBeDefined();
  click("[data-settings-leave]");
  await expect.poll(cardShown).toBe(false);
  expect({ stayed, events }).toEqual({ stayed: ["stay back"], events: ["stay back", "close back"] });
});

/** The words of the navigation, the selected item, and the visible sections. */
function navigation() {
  return [[...document.querySelectorAll("nav [data-settings-item]")].map((item) => item.textContent),
    document.querySelector('nav [aria-current="true"]')?.textContent,
    [...document.querySelectorAll(".settings-section")].filter((section) => section.checkVisibility())
      .map((section) => section.querySelector("h2")?.textContent)];
}

it("shows the section of the selected item of the navigation (ADR 0101), and keeps the text that is not saved",
  async () => {
    const server = fakeServer();
    const events = await settingsPage(server.fetchImpl);
    const items = ["项目指令", "记忆", "人物", "正文"];
    const shown = [navigation()];
    for (const key of ["memory", "characters", "body", "instruction"]) {
      click(`[data-settings-item="${key}"]`);
      await expect.poll(() => navigation()[1])
        .toBe(items[["instruction", "memory", "characters", "body"].indexOf(key)]);
      shown.push(navigation());
    }
    expect(shown).toEqual([[items, "项目指令", ["项目指令"]], [items, "记忆", ["记忆"]], [items, "人物", ["人物"]],
      [items, "正文", ["正文"]], [items, "项目指令", ["项目指令"]]]);

    type("Unsaved rule.");
    await expect.poll(leavePrompt).toBe(true);
    click('[data-settings-item="characters"]');
    await expect.poll(() => navigation()[1]).toBe("人物");
    click('[data-settings-item="instruction"]');
    await expect.poll(() => navigation()[1]).toBe("项目指令");
    expect([field()?.value, leavePrompt(), confirmStep()]).toEqual(["Unsaved rule.", true, undefined]);
    click("[data-return-to-writing]");
    await expect.poll(confirmStep).toBe("项目指令有未保存的修改确定离开吗？离开留下");
    expect([events, puts(server.sent)]).toEqual([[], []]);
  });

/** Ends a click on a link that the card does not take, so that the test page does not leave. */
const holdLinks = (event: Event) => {
  if (event.target instanceof Element && event.target.closest("a[href]") !== null) event.preventDefault();
};
const SOURCE = "a[data-memory-entry-origin]";
const CONVERSATION_SOURCE = `conversation ${CONVERSATION}`;

it("gives a source link of a Memory entry to the workspace, and asks first with a text that is not saved", async () => {
  // The test page must not leave, so each link that the card does not take ends here.
  document.addEventListener("click", holdLinks);
  try {
    const server = fakeServer([], [SOURCED]);
    const plain = await settingsPage(server.fetchImpl);
    click('[data-settings-item="memory"]');
    await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
    click(SOURCE);
    await expect.poll(cardShown).toBe(false);

    const events = await settingsPage(server.fetchImpl);
    click('[data-settings-item="memory"]');
    await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
    type("Unsaved rule.");
    await expect.poll(leavePrompt).toBe(true);
    click(SOURCE);
    await expect.poll(confirmStep).toBe("项目指令有未保存的修改确定离开吗？离开留下");
    click("[data-settings-stay]");
    await expect.poll(confirmStep).toBe(undefined);
    const stayed = [field()?.value, [...events]];
    click(SOURCE);
    await expect.poll(confirmStep).toBeDefined();
    click("[data-settings-leave]");
    await expect.poll(cardShown).toBe(false);
    expect({ plain, stayed, events, puts: puts(server.sent), leave: leavePrompt(),
      href: document.querySelector(SOURCE)?.getAttribute("href") ?? null }).toEqual({
      plain: [CONVERSATION_SOURCE], stayed: ["Unsaved rule.", []], events: [CONVERSATION_SOURCE], puts: [], leave: false,
      href: null });
  } finally {
    document.removeEventListener("click", holdLinks);
  }
});

// The workspace refuses a source that it cannot open now. The card, its text, and the focus stay, and the card tells
// why until the next choice or a close.
it("keeps the card, its text, and the focus, and shows the sentence when the workspace refuses a source", async () => {
  document.addEventListener("click", holdLinks);
  try {
    let refuse: string | undefined = "现在不能打开。";
    const server = fakeServer([applied("2")], [SOURCED]);
    const challenge = heldRequests(server.fetchImpl);
    for (const earlier of roots.splice(0)) earlier.unmount();
    const { root, events, open: openAgain } = renderSettingsCard({ scope: SCOPE, fetchImpl: challenge.fetchImpl,
      refuse: () => refuse });
    roots.push(root);
    await expect.poll(() => field()?.value).toBe("Old rule.");
    click('[data-settings-item="memory"]');
    await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
    click(SOURCE);
    const refused = () => document.querySelector("[data-settings-source-refused]")?.textContent;
    await expect.poll(refused).toBe("现在不能打开。");
    const plain = { card: cardShown(), events: [...events] };
    click('[data-settings-item="memory"]');
    await expect.poll(refused).toBe(undefined);
    // With a text that is not saved, 离开 drops the text only after an open.
    click('[data-settings-item="instruction"]');
    type("Unsaved rule.");
    await expect.poll(leavePrompt).toBe(true);
    click('[data-settings-item="memory"]');
    document.querySelector<HTMLElement>(SOURCE)!.focus();
    click(SOURCE);
    await expect.poll(confirmStep).not.toBe(undefined);
    click("[data-settings-leave]");
    await expect.poll(refused).toBe("现在不能打开。");
    await expect.poll(() => document.activeElement?.matches(SOURCE)).toBe(true);
    const unsaved = { card: cardShown(), value: field()?.value, leave: leavePrompt(), events: [...events] };
    // A close removes the sentence, also from the card that stays mounted for its save.
    click("[data-project-instruction-save]");
    await expect.poll(challenge.held).toBe(1);
    click("[data-return-to-writing]");
    await expect.poll(cardShown).toBe(false);
    openAgain();
    await expect.poll(cardShown).toBe(true);
    const reopened = { sentence: refused(), value: field()?.value };
    challenge.release();
    await answered();
    refuse = undefined;
    click(SOURCE);
    await expect.poll(cardShown).toBe(false);
    expect({ plain, unsaved, reopened, events }).toEqual({
      plain: { card: true, events: [] },
      unsaved: { card: true, value: "Unsaved rule.", leave: true, events: [] },
      reopened: { sentence: undefined, value: "Unsaved rule." },
      events: ["close card", CONVERSATION_SOURCE] });
  } finally {
    document.removeEventListener("click", holdLinks);
  }
});

// docs/design/ui-standards.md, "Settings card": a close while a save waits closes at the click. The card stays mounted
// with the save. A failure shows it again at the section of the save with its sentence; an applied save ends it.
it.each([
  { name: "applied", text: "New rule.", answer: (): SaveAnswer => applied("2"), sentence: SENTENCE.applied, failed: false },
  { name: "unchanged", text: "Old rule.", answer: (): SaveAnswer => saved({ kind: "no_effect", reason: "text_unchanged" }),
    sentence: SENTENCE.unchanged, failed: false },
  { name: "conflicted", text: "Stale rule.",
    answer: (): SaveAnswer => saved({ kind: "conflicted", reason: "stale_instruction_revision" }),
    sentence: SENTENCE.conflicted, failed: true },
])("closes at the click during a save, and shows the card again only when the save is $name", async ({
  text, answer, sentence, failed }) => {
  const server = fakeServer([answer()]);
  const challenge = heldRequests(server.fetchImpl);
  const events = await settingsPage(challenge.fetchImpl);
  type(text);
  click("[data-project-instruction-save]");
  await expect.poll(challenge.held).toBe(1);
  click('[data-settings-item="memory"]');
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  const waiting = { events: [...events], card: cardShown(), mounted: field() !== null, question: confirmStep() };
  challenge.release();
  if (failed) {
    await expect.poll(outcome).toBe(sentence);
    await expect.poll(cardShown).toBe(true);
  } else {
    await expect.poll(field).toBeNull();
  }
  expect({ waiting, events, question: confirmStep(), panel: shownPanel() ?? null,
    visible: document.querySelector("[data-project-instruction-outcome]")?.checkVisibility() ?? null }).toEqual({
    waiting: { events: ["close card"], card: false, mounted: true, question: undefined },
    events: failed ? ["close card", "show again"] : ["close card"], question: undefined,
    panel: failed ? "instruction" : null, visible: failed ? true : null });
});

const shownPanel = () => document.querySelector("[data-settings-panel]:not([hidden])")?.getAttribute("data-settings-panel");
const requests = (server: { sent: Sent[] }) => server.sent.map(({ method, path }) => `${method} ${path}`);
const SAVE_REQUESTS = [`GET ${INSTRUCTION}`, `GET ${MEMORY}`, `POST /api/v1/projects/${PROJECT}/anti-forgery-challenges`,
  `PUT ${INSTRUCTION}`];

// An open after a close during a save ends the close: a failed save then keeps the selected section.
it("keeps the selected section at a failed save while the card shows", async () => {
  const server = fakeServer([saved({ kind: "conflicted", reason: "stale_instruction_revision" })]);
  const challenge = heldRequests(server.fetchImpl);
  const { root, events, open: openAgain } = renderSettingsCard({ scope: SCOPE, fetchImpl: challenge.fetchImpl });
  roots.push(root);
  await expect.poll(() => field()?.value).toBe("Old rule.");
  type("Stale rule.");
  click("[data-project-instruction-save]");
  await expect.poll(challenge.held).toBe(1);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  openAgain();
  await expect.poll(cardShown).toBe(true);
  click('[data-settings-item="memory"]');
  challenge.release();
  await answered();
  await expect.poll(outcome).toBe(SENTENCE.conflicted);
  expect({ events, panel: shownPanel(), question: confirmStep(), requests: requests(server),
    visible: document.querySelector("[data-project-instruction-outcome]")!.checkVisibility() })
    .toEqual({ events: ["close card"], panel: "memory", question: undefined, requests: SAVE_REQUESTS, visible: false });
});

// An open while a save waits shows the same card: the text, the read-only field, and the sentence of the save.
it("shows the same card with its waiting save when the author opens it again", async () => {
  const server = fakeServer([applied("2")]);
  const challenge = heldRequests(server.fetchImpl);
  const { root, events, open: openAgain } = renderSettingsCard({ scope: SCOPE, fetchImpl: challenge.fetchImpl });
  roots.push(root);
  await expect.poll(() => field()?.value).toBe("Old rule.");
  type("New rule.");
  click("[data-project-instruction-save]");
  await expect.poll(challenge.held).toBe(1);
  const textarea = field();
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  openAgain();
  await expect.poll(cardShown).toBe(true);
  const reopened = { same: field() === textarea, value: field()?.value, readOnly: field()?.readOnly, outcome: outcome() };
  challenge.release();
  await answered();
  expect({ reopened, events, outcome: outcome(), card: cardShown(), requests: requests(server) }).toEqual({
    reopened: { same: true, value: "New rule.", readOnly: true, outcome: SENTENCE.applied }, events: ["close card"],
    outcome: SENTENCE.applied, card: true, requests: SAVE_REQUESTS });
});

// The leave question and a save that waits do not show at the same time, so `离开` cannot stop the save. A source link
// that the author clicks after the start of the save waits for the save, with no question (ADR 0123).
it("holds a source link that the author clicks during a save until the save is applied, with no leave question",
  async () => {
      document.addEventListener("click", holdLinks);
    try {
      const server = fakeServer([applied("2")], [SOURCED]);
      const challenge = heldRequests(server.fetchImpl);
      const events = await settingsPage(challenge.fetchImpl);
      type("New rule.");
      await expect.poll(leavePrompt).toBe(true);
      click("[data-project-instruction-save]");
      await expect.poll(challenge.held).toBe(1);
      click('[data-settings-item="memory"]');
      await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
      click(SOURCE);
      const waiting = { events: [...events], question: confirmStep(), card: cardShown() };
      challenge.release();
      await expect.poll(() => events).toEqual([CONVERSATION_SOURCE]);
      expect({ waiting, question: confirmStep(), requests: requests(server) }).toEqual({
        waiting: { events: [], question: undefined, card: true }, question: undefined, requests: SAVE_REQUESTS });
    } finally {
      document.removeEventListener("click", holdLinks);
    }
  });
