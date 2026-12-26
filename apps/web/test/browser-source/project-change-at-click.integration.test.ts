import { afterEach, expect, it } from "vitest";

import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import createChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-chapter.json";
import deleteChapterFixture from "../../../../generated/golden-wire/storyos-public-release-1/delete-chapter.json";
import openProposalsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-chapter-open-proposals.json";
import updateProjectFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-project.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
import { nothingWaits } from "../support/inline-chapter-creation.ts";
import { MANUSCRIPT_EDITOR_SELECTOR } from "../support/manuscript-surface.ts";
import { challenge, closeOpenedChapter, historicalProblem, mountApp, openedChapterRoute, VOLUME }
  from "./historical-acknowledgement-fixture.ts";
import { CHAPTER, OWNER, PROJECT, createBrowserScenario, deleteJournal, jsonResponse, requestHeaders, trackDatabase }
  from "./scenario.ts";

// A rename, an archive, and a restore of a Project show at the click, and a failure shows the state from before the
// click with one sentence (ADR 0123, #2300). Each test holds the answers of the Command Challenges of Update Project.

const FIRST = "018f0000-0000-7001-8000-000000230001";
const SECOND = "018f0000-0000-7001-8000-000000230002";
const OLD = "018f0000-0000-7001-8000-000000230003";
const CHANGED = "项目已在别处更改，请刷新后重试。";
const UNCONFIRMED = "重命名未确认，标题已保留。请按 Enter 重试。";
const UPDATE_ROUTE = "/api/v1/projects/{project_id}";
const NOT_FOUND = { schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." };

// "applied" ends as the Server decides: the revision first, then the title. "lost" is an applied command whose answer
// does not arrive.
type End = "applied" | "lost" | "conflicted" | "failure" | "no answer" | "historical";
type Answer = Exclude<End, "applied" | "lost"> | "authoritative_applied" | "no effect";
type Input = { title: string; archived?: boolean; expected_project_revision: string };
type Body = Record<string, unknown>;

/** The answer of the Server to an Update Project that ends with `end`. `title` is the Project title after it. */
function answer(id: string, end: Answer, title: string, revision: number, open: unknown): Response {
  if (end === "historical") return historicalProblem("The original acknowledgement cannot be recovered.");
  if (end === "failure") {
    return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
      message: "The Project store is unavailable." }, 503);
  }
  if (end === "no answer") throw new TypeError("Failed to fetch");
  const scope = { owner_user_id: OWNER, project_id: id };
  const effect = end === "conflicted" ? { kind: "conflicted", reason: "stale_project_revision" }
    : end === "no effect" ? { kind: "no_effect", reason: "title_unchanged" }
    : { ...updateProjectFixture.effect, title, revision: String(revision) };
  const result = { conflicted: "conflicted", "no effect": "no_effect", authoritative_applied: "authoritative_applied" }[end];
  return jsonResponse({ ...updateProjectFixture, project_scope: scope,
    receipt: { ...updateProjectFixture.receipt, project_scope: scope, result },
    project: { project_id: id, title, open }, effect });
}

/**
 * The record of the requests of a page, with no digest and no correlation ID, which are new for each run. A command
 * names whether it has the idempotency key of its Challenge.
 */
function recorder() {
  const sent: string[] = [];
  const keys = new Map<string, unknown>();
  return {
    sent,
    record(method: string, path: string, init: RequestInit | undefined) {
      if (path === "/api/v1/protocol") return;
      const body = typeof init?.body === "string" ? JSON.parse(init.body) as Body : undefined;
      if (body === undefined) { sent.push(`${method} ${path}`); return; }
      const { canonical_command_digest: _digest, idempotency_key: key, ...shown } = body;
      if (key !== undefined) keys.set(path.replace(/\/anti-forgery-challenges$/, ""), key);
      for (const [field, value] of Object.entries(shown)) {
        if (typeof value !== "object" || value === null) continue;
        const { correlation_id: _id, ...fields } = value as Body;
        shown[field] = fields;
      }
      const command = key !== undefined ? ""
        : requestHeaders(init).get("idempotency-key") === keys.get(path) ? " with the key of its Challenge" : " with another key";
      sent.push(`${method} ${path} ${JSON.stringify(shown)}${command}`);
    },
  };
}

/**
 * The Challenges of Update Project. Each one waits until `next` or `release`. After `holdAnswers`, each answer of
 * Update Project waits until `nextAnswer` (the earliest) or `lastAnswer` (the latest).
 */
function gates() {
  const waits: (() => void)[] = [];
  const answers: (() => void)[] = [];
  let holding = true;
  let holdingAnswers = false;
  return {
    held: () => waits.length,
    heldAnswers: () => answers.length,
    holdAnswers: () => { holdingAnswers = true; },
    nextAnswer: () => { answers.shift()?.(); },
    lastAnswer: () => { answers.pop()?.(); },
    async answered() { if (holdingAnswers) await new Promise<void>((go) => { answers.push(go); }); },
    next: () => { waits.shift()?.(); },
    release: () => {
      holding = false; holdingAnswers = false;
      [...waits.splice(0), ...answers.splice(0)].forEach((go) => { go(); });
    },
    async pass(init: RequestInit | undefined) {
      const body = JSON.parse(String(init?.body)) as Body;
      if (holding && body.route_template === UPDATE_ROUTE) await new Promise<void>((go) => { waits.push(go); });
      return jsonResponse(challenge());
    },
  };
}

let cleanup: (() => Promise<void>) | undefined;
// A command that fails keeps its keys in the module for a new Enter, so each test has its own revisions.
let revisions = 100;
afterEach(async () => { await cleanup?.(); cleanup = undefined; });

// The end of each Update Project by its idempotency key: the Server gives the same end to a second try.
const ends = new Map<string, Answer>();

/** The end of an Update Project of `given` on `server`, as the Server decides it for "applied" and "lost". */
function settled(end: End, init: RequestInit | undefined, server: { title: string; revision: number; archived?: boolean }): Answer {
  const key = requestHeaders(init).get("idempotency-key") ?? "";
  const ended = ends.get(key) ?? decide(end, (JSON.parse(String(init?.body)) as { update_project_input: Input })
    .update_project_input, server);
  ends.set(key, ended);
  return ended;
}

function decide(end: End, given: Input, server: { title: string; revision: number; archived?: boolean }): Answer {
  if (end !== "applied" && end !== "lost") return end;
  if (given.expected_project_revision !== String(server.revision)) return "conflicted";
  const archived = given.archived ?? server.archived;
  if (given.title === server.title && archived === server.archived) return "no effect";
  Object.assign(server, { title: given.title, revision: server.revision + 1, archived });
  return end === "lost" ? "no answer" : "authoritative_applied";
}

/**
 * The home page with First and Second Novel in the list, and Old Novel archived. Each Update Project of the Project
 * `id` ends with `end(id)`. `holdLists(n)` holds the next n list reads, whose answers have the Projects of the start
 * of the read. `refuseLists(n)` refuses the next n list reads with a 503, and `hide(id)` leaves the Project `id` out of
 * each later list read, as after a delete in another tab. `seen` has each title of First Novel on the page, in order,
 * from the first list.
 */
async function home(end: End | ((id: string) => End) = "applied") {
  const endOf = typeof end === "function" ? end : () => end;
  const base = revisions += 10;
  const rows = [{ id: FIRST, title: "First Novel", revision: base, archived: false },
    { id: SECOND, title: "Second Novel", revision: base, archived: false },
    { id: OLD, title: "Old Novel", revision: base + 2, archived: true }];
  const row = (id: string) => rows.find((each) => each.id === id)!;
  const gate = gates();
  const { sent, record } = recorder();
  const lists: (() => void)[] = [];
  let holds = 0;
  let refusals = 0;
  const hidden = new Set<string>();
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    record(method, path, init);
    const id = rows.find((each) => path.startsWith(`/api/v1/projects/${each.id}`))?.id;
    if (method === "GET" && path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (method === "GET" && path === "/api/v1/projects") {
      const body = { schema_id: "storyos.query.project-list.response.v1", owner_user_id: OWNER,
        correlation_id: "018f0000-0000-7001-8000-000000230004", projects: rows.filter((each) => !hidden.has(each.id))
          .map((each) => ({
          project_scope: { owner_user_id: OWNER, project_id: each.id }, title: each.title,
          revision: String(each.revision), open: { kind: "empty" }, archived: each.archived })) };
      if (holds > 0) { holds -= 1; await new Promise<void>((go) => { lists.push(go); }); }
      if (refusals > 0) {
        refusals -= 1;
        return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
          message: "The Project store is unavailable." }, 503);
      }
      return jsonResponse(body);
    }
    if (id !== undefined && method === "POST" && path === `/api/v1/projects/${id}/anti-forgery-challenges`) {
      return gate.pass(init);
    }
    if (id !== undefined && method === "PATCH" && path === `/api/v1/projects/${id}`) {
      const ended = settled(endOf(id), init, row(id));
      // The answer has the Project at the end of the command.
      const { title, revision } = row(id);
      await gate.answered();
      return answer(id, ended, title, revision, { kind: "empty" });
    }
    unexpected.push(`${method} ${path}`);
    throw new Error(`unexpected request: ${method} ${path}`);
  };
  const { root } = await mountApp(fetchImpl, "/");
  const seen: (string | null | undefined)[] = [];
  const observer = new MutationObserver(() => {
    const title = root.querySelector(`button[data-project-id="${FIRST}"], [data-archived-project-id="${FIRST}"]`)
      ?.textContent;
    if (title !== seen.at(-1)) seen.push(title);
  });
  observer.observe(root, { subtree: true, childList: true, characterData: true });
  cleanup = async () => {
    observer.disconnect(); gate.release(); lists.splice(0).forEach((go) => { go(); });
    document.body.replaceChildren();
    expect(unexpected).toEqual([]);
  };
  const details = () => root.querySelector<HTMLDetailsElement>(".archived-projects");
  const page = () => ({
    listed: [...root.querySelectorAll(".home-page > ul.project-list button[data-project-id]")].map((each) => each.textContent),
    archived: [...root.querySelectorAll("[data-archived-project-id]")].map((each) => each.textContent),
    summary: details()?.querySelector("summary")?.textContent,
    open: details()?.open,
    sentence: root.querySelector("[data-rename-error]")?.textContent,
    input: root.querySelector<HTMLInputElement>("form[data-rename] input")?.value,
  });
  await expect.poll(() => page().listed.length).toBe(2);
  seen.splice(0, seen.length, "First Novel");
  return { root, page, sent, seen, base, ...gate, row, unexpected,
    lists: () => sent.filter((entry) => entry === "GET /api/v1/projects").length,
    commands: () => sent.filter((entry) => entry.startsWith("PATCH")).length,
    holdLists: (count: number) => { holds = count; },
    refuseLists: (count: number) => { refusals = count; },
    hide: (id: string) => { hidden.add(id); },
    nextList: () => { lists.shift()?.(); },
    showArchived: () => { details()!.querySelector("summary")!.click(); } };
}

const BEFORE = { listed: ["First Novel", "Second Novel"], archived: ["Old Novel"], summary: "已归档（1）", open: false,
  sentence: undefined, input: undefined };

async function menu(root: HTMLElement, id: string, action: string) {
  root.querySelector<HTMLButtonElement>(`div[data-project-id="${id}"] [data-project-menu]`)!.click();
  await expect.poll(() => root.querySelector(`div[data-project-id="${id}"] ${action}`) != null).toBe(true);
  root.querySelector<HTMLButtonElement>(`div[data-project-id="${id}"] ${action}`)!.click();
}

async function rename(root: HTMLElement, id: string, title: string) {
  await menu(root, id, "[data-begin-rename-project]");
  await expect.poll(() => root.querySelector("form[data-rename] input") != null).toBe(true);
  const input = root.querySelector<HTMLInputElement>("form[data-rename] input")!;
  input.value = title;
  input.form!.requestSubmit();
}

const restoreButton = (root: HTMLElement, id: string) =>
  root.querySelector(`[data-archived-project-id="${id}"]`)!.parentElement!.querySelector<HTMLButtonElement>("[data-restore-project]")!;

const ACTIONS = [
  { name: "a rename", act: (root: HTMLElement) => rename(root, FIRST, "  New  "),
    after: { ...BEFORE, listed: ["New", "Second Novel"] } },
  { name: "an archive", act: (root: HTMLElement) => menu(root, FIRST, "[data-archive-project]"),
    after: { ...BEFORE, listed: ["Second Novel"], archived: ["First Novel", "Old Novel"], summary: "已归档（2）" } },
  { name: "a restore", act: async (root: HTMLElement) => { restoreButton(root, OLD).click(); },
    after: { ...BEFORE, listed: ["First Novel", "Second Novel", "Old Novel"], archived: [], summary: undefined,
      open: undefined } },
];
const action = (name: string) => ACTIONS.find((each) => each.name === name)!;

it.each(ACTIONS)("shows $name in the home list at the click, and keeps it after the answer", async ({ act, after }) => {
  const page = await home();
  await act(page.root);
  await expect.poll(page.held).toBe(1);
  const clicked = page.page();
  page.release();
  await nothingWaits(page.root);
  await expect.poll(page.lists).toBe(2);
  expect([clicked, page.page()]).toEqual([after, after]);
});

it("shows the rename for a list read that started before the click and arrives during the wait", async () => {
  const page = await home();
  // The list read after an archive of Second Novel waits. Before it, another tab renamed Old Novel.
  page.holdLists(1);
  page.row(OLD).title = "Old Novel 2";
  await menu(page.root, SECOND, "[data-archive-project]");
  await expect.poll(page.held).toBe(1);
  page.next();
  await expect.poll(page.lists).toBe(2);
  await rename(page.root, FIRST, "New");
  await expect.poll(page.held).toBe(1);
  page.nextList();
  await expect.poll(() => page.page().archived).toEqual(["Second Novel", "Old Novel 2"]);
  const during = page.page().listed;
  page.release();
  await expect.poll(page.lists).toBe(3);
  await nothingWaits(page.root);
  expect({ during, after: page.page().listed, seen: page.seen })
    .toEqual({ during: ["New"], after: ["New"], seen: ["First Novel", "New"] });
});

it("does not show the old title for a list read that started before the answer and arrives after it", async () => {
  const page = await home();
  // The list read after an archive of Second Novel waits, and so does the list read after the rename.
  page.holdLists(2);
  await menu(page.root, SECOND, "[data-archive-project]");
  await expect.poll(page.held).toBe(1);
  page.next();
  await expect.poll(page.lists).toBe(2);
  await rename(page.root, FIRST, "New");
  await expect.poll(page.held).toBe(1);
  page.release();
  await expect.poll(page.lists).toBe(3);
  // The read from before the answer arrives alone. A restore after it reads the list after another tab renamed Old
  // Novel, so the page shows that read only after it took the earlier one.
  page.nextList();
  page.row(OLD).title = "Old Novel 2";
  restoreButton(page.root, SECOND).click();
  await expect.poll(() => page.page().archived).toEqual(["Old Novel 2"]);
  expect({ listed: page.page().listed, seen: page.seen })
    .toEqual({ listed: ["New", "Second Novel"], seen: ["First Novel", "New"] });
});

const sentenceOf = (end: End, unconfirmed: string) => end === "conflicted" ? CHANGED
  : end === "historical" ? HISTORICAL_ACKNOWLEDGEMENT_MESSAGE : unconfirmed;
const FAILURES = (["conflicted", "failure", "no answer", "historical"] as const).flatMap((end) => [
  { name: "a rename", end, sentence: sentenceOf(end, UNCONFIRMED), input: "  New  " },
  { name: "an archive", end, sentence: sentenceOf(end, "归档未确认。请重试。"), input: undefined },
  { name: "a restore", end, sentence: sentenceOf(end, "恢复未确认。请重试。"), input: undefined },
]);

it.each(FAILURES)("shows $name that ends $end at the click, and then the list before it with one sentence",
  async ({ name, end, sentence, input }) => {
    const page = await home(end);
    // The archived section is open, and a failed restore of its only Project shows it open again.
    page.showArchived();
    await expect.poll(() => page.page().open).toBe(true);
    await action(name).act(page.root);
    await expect.poll(page.held).toBe(1);
    const clicked = page.page();
    page.release();
    await expect.poll(() => page.page().sentence).toBe(sentence);
    await nothingWaits(page.root);
    const opened = { ...BEFORE, open: true };
    expect([clicked, page.page()]).toEqual([{ ...action(name).after, ...name === "a restore" ? {} : { open: true } },
      { ...opened, sentence, input }]);
  });

// Another tab renamed First Novel. The rename of this page gets a conflict, so the page reads the list, and it shows
// the title of the other tab with the sentence of the conflict (#2395, decision A).
it("reads the list after a conflict of a rename, and shows the title of the Server with the sentence", async () => {
  const page = await home("applied");
  Object.assign(page.row(FIRST), { title: "Other", revision: page.row(FIRST).revision + 1 });
  const lists = page.lists();
  await rename(page.root, FIRST, "New");
  await expect.poll(page.held).toBe(1);
  page.release();
  await expect.poll(() => page.page().sentence).toBe(CHANGED);
  await nothingWaits(page.root);
  expect({ listed: page.page().listed, lists: page.lists() - lists })
    .toEqual({ listed: ["Other", "Second Novel"], lists: 1 });
});

// After an unknown result, the list read fails: the rename ends as not saved with its sentence, and the form keeps the
// typed title. The next Enter reads the list first, and its command goes after that read (#2395, decision A).
it("keeps the sentence when the list read after a rename with no answer fails, and reads at the next Enter", async () => {
  const page = await home((id) => id === FIRST ? "no answer" : "applied");
  page.refuseLists(1);
  const lists = page.lists();
  await rename(page.root, FIRST, "New");
  await expect.poll(page.held).toBe(1);
  page.release();
  await expect.poll(() => page.page().sentence).toBe(UNCONFIRMED);
  await nothingWaits(page.root);
  const failed = { page: page.page(), lists: page.lists() - lists, commands: page.commands() };
  const mark = page.sent.length;
  page.root.querySelector<HTMLInputElement>("form[data-rename] input")!.form!.requestSubmit();
  await expect.poll(page.commands).toBe(4);
  await nothingWaits(page.root);
  const order = page.sent.slice(mark).filter((entry) => entry === "GET /api/v1/projects" || entry.startsWith("PATCH"))
    .map((entry) => entry.split(" ")[0]);
  expect({ failed, order }).toEqual({ failed: { page: { ...BEFORE, sentence: UNCONFIRMED, input: "New" }, lists: 1,
    commands: 2 }, order: ["GET", "PATCH", "PATCH", "GET"] });
});

// After an unknown result, the list read does not have the Project: another tab deleted it. The list shows the
// Projects of the read, and nothing more goes.
it("shows the list of the read when the list read after a rename with no answer does not have the Project", async () => {
  const page = await home((id) => id === FIRST ? "no answer" : "applied");
  await rename(page.root, FIRST, "New");
  await expect.poll(page.held).toBe(1);
  page.hide(FIRST);
  page.release();
  await expect.poll(() => page.page().listed).toEqual(["Second Novel"]);
  await nothingWaits(page.root);
  expect({ page: page.page(), commands: page.commands() }).toEqual({
    page: { ...BEFORE, listed: ["Second Novel"] }, commands: 2 });
});

// A conflict of an archive or of a restore reads the list one time: the read of the queue (#2395).
it.each([
  { name: "an archive", id: FIRST, act: (root: HTMLElement) => menu(root, FIRST, "[data-archive-project]") },
  { name: "a restore", id: OLD, act: async (root: HTMLElement) => { restoreButton(root, OLD).click(); } },
])("reads the list one time after a conflict of $name", async ({ id, act }) => {
  const page = await home("applied");
  page.showArchived();
  await expect.poll(() => page.page().open).toBe(true);
  Object.assign(page.row(id), { revision: page.row(id).revision + 1 });
  const lists = page.lists();
  await act(page.root);
  await expect.poll(page.held).toBe(1);
  page.release();
  await expect.poll(() => page.page().sentence).toBe(CHANGED);
  await nothingWaits(page.root);
  expect(page.lists() - lists).toBe(1);
});

it("shows the sentence of a failed rename in the archived row when another tab archived the Project", async () => {
  const page = await home((id) => id === FIRST ? "failure" : "applied");
  await menu(page.root, SECOND, "[data-archive-project]");
  await expect.poll(page.held).toBe(1);
  await rename(page.root, FIRST, "New");
  await expect.poll(page.held).toBe(2);
  page.row(FIRST).archived = true;
  // The archive of Second Novel ends, and its list read moves First Novel to the archived section.
  page.next();
  await expect.poll(() => page.page().archived).toEqual(["New", "Second Novel", "Old Novel"]);
  page.release();
  await expect.poll(() => page.page().sentence).toBe(UNCONFIRMED);
  expect(page.page()).toEqual({ ...BEFORE, listed: [], archived: ["First Novel", "Second Novel", "Old Novel"],
    summary: "已归档（3）", sentence: UNCONFIRMED });
});

it("removes the sentence of a failed archive when a later list read shows the Project archived", async () => {
  const page = await home((id) => id === FIRST ? "no answer" : "applied");
  await menu(page.root, FIRST, "[data-archive-project]");
  await expect.poll(page.held).toBe(1);
  page.next();
  await expect.poll(() => page.page().sentence).toBe("归档未确认。请重试。");
  // Another tab archived First Novel, and the list read after a rename of Second Novel shows it.
  page.row(FIRST).archived = true;
  await rename(page.root, SECOND, "Second Novel 2");
  page.release();
  await expect.poll(() => page.page().archived).toEqual(["First Novel", "Old Novel"]);
  expect(page.page()).toEqual({ ...BEFORE, listed: ["Second Novel 2"], archived: ["First Novel", "Old Novel"],
    summary: "已归档（2）" });
});

it.each([{ focus: "nowhere", focused: true }, { focus: "in another input", focused: false }])(
  "gives the focus to the input of a failed rename only when the focus is nowhere: $focus", async ({ focus, focused }) => {
    const page = await home("failure");
    await rename(page.root, FIRST, "New");
    await expect.poll(page.held).toBe(1);
    const other = page.root.querySelector<HTMLInputElement>('form.project-create input[name="title"]')!;
    if (focus !== "nowhere") other.focus();
    page.release();
    await expect.poll(() => page.page().input).toBe("New");
    expect(document.activeElement === page.root.querySelector("form[data-rename] input")).toBe(focused);
  });

const rowButtons = (root: HTMLElement, id: string) => [...root.querySelectorAll<HTMLButtonElement>(
  `div[data-project-id="${id}"] :is([data-begin-rename-project], [data-archive-project], [data-delete-project])`)];
const WAITS = [
  { name: "a rename", id: FIRST, buttons: (root: HTMLElement) => rowButtons(root, FIRST) },
  { name: "an archive", id: FIRST, buttons: (root: HTMLElement) => [...root.querySelector(`[data-archived-project-id="${FIRST}"]`)!
    .parentElement!.querySelectorAll<HTMLButtonElement>("button")] },
  { name: "a restore", id: OLD, buttons: (root: HTMLElement) => rowButtons(root, OLD) },
];

it.each(WAITS)("waits with each action of a Project during $name, and sends an action of another Project",
  async ({ name, id, buttons }) => {
    const page = await home();
    await action(name).act(page.root);
    await expect.poll(page.held).toBe(1);
    if (name !== "an archive") page.root.querySelector<HTMLButtonElement>(`div[data-project-id="${id}"] [data-project-menu]`)!.click();
    await expect.poll(() => buttons(page.root).length).toBe(name === "an archive" ? 2 : 3);
    const waiting = buttons(page.root).map((button) => button.disabled);
    await menu(page.root, SECOND, "[data-archive-project]");
    await expect.poll(page.held).toBe(2);
    page.release();
    await nothingWaits(page.root);
    expect({ waiting: [...new Set(waiting)], commands: page.commands() }).toEqual({ waiting: [true], commands: 2 });
  });

it.each([{ name: "a rename", id: FIRST }, { name: "a restore", id: OLD }])(
  "opens nothing at a click on the title of a Project during $name", async ({ name, id }) => {
    const page = await home();
    await action(name).act(page.root);
    await expect.poll(page.held).toBe(1);
    page.root.querySelector<HTMLButtonElement>(`button[data-project-id="${id}"]`)!.click();
    page.release();
    await nothingWaits(page.root);
    await expect.poll(page.lists).toBe(2);
    expect({ unexpected: page.unexpected, state: page.root.dataset.bootState })
      .toEqual({ unexpected: [], state: "protected-ready" });
  });

const CHALLENGE_BODY = JSON.stringify({ method: "PATCH", route_template: UPDATE_ROUTE,
  command_schema: "storyos.command.update-project.request.v1" });
const ENVELOPE = { client_contract_revision: "storyos.web-client.release-1.v3",
  security_policy_revision: "storyos.web-security-policy.release-1.v1" };
/** The Challenge and the command of one Update Project. */
const sentCommand = (id: string, input: Body) => [
  `POST /api/v1/projects/${id}/anti-forgery-challenges ${CHALLENGE_BODY}`,
  `PATCH /api/v1/projects/${id} ${JSON.stringify({ command_schema: "storyos.command.update-project.request.v1",
    update_project_input: { ...input, ...ENVELOPE } })} with the key of its Challenge`,
];

it("sends the requests of each action of the home list as before", async () => {
  const page = await home();
  for (const [index, { act }] of ACTIONS.entries()) {
    await act(page.root);
    await expect.poll(page.held).toBe(1);
    page.next();
    await expect.poll(page.lists).toBe(index + 2);
  }
  const revision = (step: number) => String(page.base + step);
  expect(page.sent).toEqual([
    "GET /api/v1/projects",
    ...sentCommand(FIRST, { title: "New", expected_project_revision: revision(0) }),
    "GET /api/v1/projects",
    ...sentCommand(FIRST, { title: "New", archived: true, expected_project_revision: revision(1) }),
    "GET /api/v1/projects",
    ...sentCommand(OLD, { title: "Old Novel", archived: false, expected_project_revision: revision(2) }),
    "GET /api/v1/projects",
  ]);
});

/**
 * The open Project in the workspace with the Chapter A, or in the Empty Project view. A delete of the Chapter A makes
 * the Project empty, and a create of a Chapter gives it the Chapter A. Each Update Project ends with `end`. `holdOpen`
 * holds each read of the Project after such a delete or create until its `release`.
 */
async function opened(start: "workspace" | "Empty Project view", end: End = "applied",
  holdOpen?: { wait: Promise<void>; arrive: () => void }) {
  const scenario = createBrowserScenario();
  const scope = scenario.project.project_scope;
  const API = `/api/v1/projects/${PROJECT}`;
  let empty = start !== "workspace";
  let changed = false;
  const project = { title: "Project A", revision: revisions += 10 };
  const gate = gates();
  const { sent, record } = recorder();
  const workspace = openedChapterRoute(scenario, "3", [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }],
    () => undefined);
  const open = () => empty ? { kind: "empty" } : { kind: "current_chapter", current_chapter_id: CHAPTER };
  // The panels are not about these tests.
  const panels = [`GET ${API}/skills`, `GET ${API}/manuscript/statistics`];
  const unexpected: string[] = [];
  const route = async (method: string, path: string, init: RequestInit | undefined) => {
    const name = `${method} ${path}`;
    if (name === "GET /api/v1/projects") {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1", owner_user_id: OWNER,
        correlation_id: "018f0000-0000-7001-8000-000000230005", projects: [{ project_scope: scope, title: project.title,
          revision: String(project.revision), open: open() }] });
    }
    if (name === `GET ${API}`) {
      if (changed && holdOpen !== undefined) { holdOpen.arrive(); await holdOpen.wait; }
      return jsonResponse({ ...scenario.project, project: { ...scenario.project.project, title: project.title, open: open() },
        revision: String(project.revision) });
    }
    if (name === `POST ${API}/anti-forgery-challenges`) return gate.pass(init);
    if (name === `PATCH ${API}`) {
      const ended = settled(end, init, project);
      const { title, revision } = project;
      await gate.answered();
      return answer(PROJECT, ended, title, revision, open());
    }
    // A failed assistance read goes again, so the Server answers that the assistant is unavailable.
    if (name === `GET ${API}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope,
      assistance: { ...assistanceFixture.assistance, availability: "unavailable" } });
    if (panels.includes(name)) return jsonResponse(NOT_FOUND, 404);
    if (name === `GET ${API}/chapters/${CHAPTER}/open-proposals`) {
      return jsonResponse({ ...openProposalsFixture, project_scope: scope, chapter_id: CHAPTER, proposals: [] });
    }
    if (name === `DELETE ${API}/chapters/${CHAPTER}`) {
      empty = true; changed = true;
      return jsonResponse({ receipt: deleteChapterFixture.receipt, effect: { ...deleteChapterFixture.effect, chapter_id: CHAPTER, volume_id: VOLUME } });
    }
    if (name === `POST ${API}/volumes/${VOLUME}/chapters`) {
      empty = false; changed = true;
      return jsonResponse({ receipt: createChapterFixture.receipt, effect: { ...createChapterFixture.effect, tree_revision: "5", chapter_id: CHAPTER, volume_id: VOLUME,
        title: "Chapter A", order: "1", current_chapter_id: CHAPTER } });
    }
    if (empty && name === `GET ${API}/manuscript/tree`) {
      return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000230006", project_scope: scope, tree_revision: "4",
        snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000230007", project_scope: scope },
        volumes: [{ volume_id: VOLUME, title: "Volume A", order: "1", chapters: [] }] });
    }
    // The open after the delete reads the deleted Chapter before it reads the Project.
    if (empty && name === `GET ${API}/chapters/${CHAPTER}`) return jsonResponse(NOT_FOUND, 404);
    return workspace(method, path);
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    record(method, path, init);
    const response = await route(method, path, init);
    if (response !== undefined) return response;
    unexpected.push(`${method} ${path}`);
    throw new Error(`unexpected request: ${method} ${path}`);
  };
  const databases = new Set<IDBDatabase>();
  await deleteJournal(scenario.journalName);
  // The open after a delete in an earlier test keeps a connection to the Journal, and the delete of the Journal above
  // marks the Project deleted in this tab.
  sessionStorage.removeItem(`deleted_project:${PROJECT}`);
  const loaded = await mountApp(fetchImpl, `/projects/${PROJECT}`);
  if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
    trackDatabase(loaded.state.editor.database, databases);
  }
  cleanup = async () => { gate.release(); await closeOpenedChapter(scenario, databases); expect(unexpected).toEqual([]); };
  const root = loaded.root;
  const ready = async (kind: "workspace" | "Empty Project view") => {
    await expect.poll(() => root.dataset.bootState, { timeout: 15_000 })
      .toBe(kind === "workspace" ? "project-ready" : "empty-project-ready");
    await expect.poll(() => root.querySelector(".project-heading [data-project-menu]") != null).toBe(true);
    if (kind === "workspace") await expect.poll(() => root.querySelector(MANUSCRIPT_EDITOR_SELECTOR) != null).toBe(true);
  };
  await ready(start);
  // The first Activity read of the workspace can come after the page shows (issue 2313).
  if (start === "workspace") await expect.poll(() => sent.includes(`GET ${API}/activity`)).toBe(true);
  sent.splice(0);
  return { root, ready, sent, project, ...gate,
    commands: () => sent.filter((entry) => entry.startsWith("PATCH")),
    shown: () => ({ heading: root.querySelector(".project-heading h1")?.textContent, tab: document.title,
      input: root.querySelector<HTMLInputElement>("form[data-rename] input")?.value,
      sentence: root.querySelector("[data-rename-error]")?.textContent }) };
}

type Opened = Awaited<ReturnType<typeof opened>>;
const PLACES = [{ place: "workspace" as const, tab: (title: string) => `Chapter A · ${title}` },
  { place: "Empty Project view" as const, tab: (title: string) => title }];
const shownTitle = (tab: string, title: string) => ({ heading: title, tab, input: undefined, sentence: undefined });

it.each(PLACES)("shows a rename in the heading and the tab title of the $place at the click", async ({ place, tab }) => {
  const view = await opened(place);
  await rename(view.root, PROJECT, "  New  ");
  await expect.poll(view.held).toBe(1);
  const clicked = view.shown();
  view.release();
  await nothingWaits(view.root);
  expect([clicked, view.shown()]).toEqual([shownTitle(tab("New"), "New"), shownTitle(tab("New"), "New")]);
});

it.each(PLACES)("keeps the sent title of a rename in the $place that the Server answers with no effect", async ({ place, tab }) => {
  const view = await opened(place);
  // The page took the title and the revision from two reads: the Server has the title New at the shown revision.
  view.project.title = "New";
  await rename(view.root, PROJECT, "New");
  await expect.poll(view.held).toBe(1);
  view.release();
  await nothingWaits(view.root);
  expect(view.shown()).toEqual(shownTitle(tab("New"), "New"));
});

it.each(PLACES)("waits with each action of the Project during a rename in the $place", async ({ place }) => {
  const view = await opened(place);
  await rename(view.root, PROJECT, "New");
  await expect.poll(view.held).toBe(1);
  view.root.querySelector<HTMLButtonElement>("[data-project-menu]")!.click();
  await expect.poll(() => view.root.querySelector("[data-begin-rename-project]") != null).toBe(true);
  const waiting = [...view.root.querySelectorAll<HTMLButtonElement>(
    ":is([data-begin-rename-project], [data-archive-project], [data-delete-project])")].map((button) => button.disabled);
  view.release();
  await nothingWaits(view.root);
  expect(waiting.length > 0 && waiting.every(Boolean)).toBe(true);
});

it.each(PLACES)("sends the requests of a rename in the $place as before, with only the list read of the menu", async ({ place }) => {
  const view = await opened(place);
  await rename(view.root, PROJECT, "  New  ");
  await expect.poll(view.held).toBe(1);
  view.release();
  await expect.poll(() => view.commands().length).toBe(1);
  await nothingWaits(view.root);
  const revision = /"expected_project_revision":"(\d+)"/.exec(view.commands()[0] ?? "")?.[1];
  // The menu of the Project title reads the list of Projects when it opens. The rename reads nothing.
  expect(view.sent).toEqual(["GET /api/v1/projects",
    ...sentCommand(PROJECT, { title: "New", expected_project_revision: revision })]);
});

/** Changes the view during the wait: a delete of the Chapter A, or a create of a first Chapter. */
async function changeView(view: Opened, from: "workspace" | "Empty Project view", wait = true) {
  const click = (selector: string) => view.root.querySelector<HTMLButtonElement>(selector)!.click();
  const after = async (selector: string) => {
    await expect.poll(() => document.querySelector(selector) != null).toBe(true);
    document.querySelector<HTMLButtonElement>(selector)!.click();
  };
  if (from === "workspace") {
    click(`li[data-chapter-id="${CHAPTER}"] [data-chapter-menu]`);
    await after("[data-delete-chapter]");
    await after(`[data-confirm-delete-chapter="${CHAPTER}"]`);
    if (wait) await view.ready("Empty Project view");
    return;
  }
  click(`[data-create-chapter-menu="${VOLUME}"]`);
  await after('[data-chapter-placement="append"]');
  await expect.poll(() => view.root.querySelector("form[data-create-chapter] input") != null).toBe(true);
  const input = view.root.querySelector<HTMLInputElement>("form[data-create-chapter] input")!;
  input.value = "Chapter A";
  input.form!.requestSubmit();
  if (wait) await view.ready("workspace");
}

// #2308: the view with no Chapter and the workspace have each their own tree. While the read after a create of the
// first Chapter, or a delete of the last Chapter, can change the view, a create form does not open, as on `main`: the
// form would go away with its title at the change.
it.each(PLACES)("opens no create form in the $place while the read can change the view", async ({ place }) => {
  let release!: () => void, arrive!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  const reached = new Promise<void>((resolve) => { arrive = resolve; });
  const view = await opened(place, "applied", { wait, arrive });
  view.release();
  await changeView(view, place, false);
  await reached;
  view.root.querySelector<HTMLButtonElement>("[data-add-chapter]")!.click();
  await expect.poll(() => document.querySelector("[data-create-volume-action]") != null).toBe(true);
  document.querySelector<HTMLButtonElement>("[data-create-volume-action]")!.click();
  // The form renders after the click, before the next frame.
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  const during = view.root.querySelector("form[data-create-volume]") != null;
  release();
  await view.ready(PLACES.find((each) => each.place !== place)!.place);
  expect({ during, after: view.root.querySelector("form[data-create-volume]") != null })
    .toEqual({ during: false, after: false });
});

it.each(PLACES.flatMap(({ place }) => (["applied", "failure"] as const).map((end) => ({ place, end }))))(
  "keeps a rename that ends $end when the $place changes to the other view during the wait", async ({ place, end }) => {
    const view = await opened(place, end);
    await rename(view.root, PROJECT, "New");
    await expect.poll(view.held).toBe(1);
    await changeView(view, place);
    const during = view.shown();
    view.release();
    await nothingWaits(view.root);
    const other = PLACES.find((each) => each.place !== place)!;
    if (end === "failure") {
      expect([during, view.shown()]).toEqual([shownTitle(other.tab("New"), "New"),
        { heading: undefined, tab: other.tab("Project A"), input: "New", sentence: UNCONFIRMED }]);
      return;
    }
    // The next rename sends the revision of the answer.
    const answered = view.shown();
    const revision = Number(/"expected_project_revision":"(\d+)"/.exec(view.commands()[0]!)![1]);
    await rename(view.root, PROJECT, "Newer");
    await expect.poll(() => view.commands().length).toBe(2);
    expect([during, answered, view.commands()[1]!.includes(`"expected_project_revision":"${revision + 1}"`)])
      .toEqual([shownTitle(other.tab("New"), "New"), shownTitle(other.tab("New"), "New"), true]);
  });

it("takes no answer of a rename with no effect into the list, so a waiting list read shows", async () => {
  const page = await home();
  // The list read after an archive of Second Novel waits. Before it, another tab renamed Old Novel.
  page.holdLists(1);
  page.row(OLD).title = "Old Novel 2";
  await menu(page.root, SECOND, "[data-archive-project]");
  await expect.poll(page.held).toBe(1);
  page.next();
  await expect.poll(page.lists).toBe(2);
  await rename(page.root, FIRST, "First Novel");
  await expect.poll(page.held).toBe(1);
  page.release();
  await nothingWaits(page.root);
  page.nextList();
  await expect.poll(() => page.page().archived).toEqual(["Second Novel", "Old Novel 2"]);
  expect({ listed: page.page().listed, lists: page.lists() }).toEqual({ listed: ["First Novel"], lists: 2 });
});

it("keeps a row of a later revision when the applied answer of a rename arrives after it", async () => {
  const page = await home();
  page.holdAnswers();
  await rename(page.root, FIRST, "New");
  await expect.poll(page.held).toBe(1);
  page.next();
  await expect.poll(page.heldAnswers).toBe(1);
  // The Server applied the rename. Then another tab renamed the Project again, and a list read after an archive of
  // Second Novel shows it.
  Object.assign(page.row(FIRST), { title: "Other", revision: page.row(FIRST).revision + 1 });
  page.row(OLD).title = "Old Novel 2";
  await menu(page.root, SECOND, "[data-archive-project]");
  await expect.poll(page.held).toBe(1);
  page.next();
  await expect.poll(page.heldAnswers).toBe(2);
  page.lastAnswer();
  await expect.poll(() => page.page().archived).toEqual(["Second Novel", "Old Novel 2"]);
  // The answer of the rename arrives, and the list read after it waits.
  page.holdLists(1);
  page.nextAnswer();
  await nothingWaits(page.root);
  await expect.poll(page.lists).toBe(3);
  expect({ listed: page.page().listed, seen: page.seen })
    .toEqual({ listed: ["Other"], seen: ["First Novel", "New", "Other"] });
});

it("does not show the title of a late no-effect answer over a later title of the open Project", async () => {
  const view = await opened("workspace");
  view.holdAnswers();
  await rename(view.root, PROJECT, "Project A");
  await expect.poll(view.held).toBe(1);
  view.next();
  await expect.poll(view.heldAnswers).toBe(1);
  // The Server found the title unchanged. Then another tab renamed the Project, and the open after a delete of the
  // Chapter takes that title.
  Object.assign(view.project, { title: "C", revision: view.project.revision + 1 });
  await changeView(view, "workspace");
  view.nextAnswer();
  await nothingWaits(view.root);
  expect(view.shown()).toEqual(shownTitle("C", "C"));
});

// The Server applied the rename, and its answer is lost. The page does not know the Project, so it reads the list, and
// the list shows the title of the Server: the rename ends with no sentence (#2395, decision A).
it("reads the list after a rename with no answer, and shows the applied title with no sentence", async () => {
  const page = await home((id) => id === FIRST ? "lost" : "applied");
  const lists = page.lists();
  await rename(page.root, FIRST, "  New  ");
  await expect.poll(page.held).toBe(1);
  page.next();
  await expect.poll(page.lists).toBe(lists + 1);
  await expect.poll(() => page.page().listed).toEqual(["New", "Second Novel"]);
  expect(page.page()).toEqual({ ...BEFORE, listed: ["New", "Second Novel"] });
});

it("keeps the form open with a blank title, and sends nothing", async () => {
  const page = await home();
  await rename(page.root, FIRST, "   ");
  // An archive of Second Novel after it gives a later request to wait for.
  await menu(page.root, SECOND, "[data-archive-project]");
  page.release();
  await expect.poll(page.lists).toBe(2);
  expect({ input: page.page().input, commands: page.sent.filter((entry) => entry.includes(FIRST)) })
    .toEqual({ input: "   ", commands: [] });
});
