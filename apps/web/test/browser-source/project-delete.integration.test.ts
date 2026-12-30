import { afterEach, expect, it } from "vitest";
import { page as browserPage, userEvent } from "vitest/browser";

import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { heldRequests, recordPages } from "./at-click-support.ts";
import { OWNER, deleteJournal, jsonResponse } from "./scenario.ts";

// #2225: the author deletes a Project from the home page after one confirmation, and the browser removes its copies of
// the Project (ADR 0120).

const FIRST = "018f0000-0000-7001-8000-000000222511";
const SECOND = "018f0000-0000-7001-8000-000000222512";
const OLD = "018f0000-0000-7001-8000-000000222513";
const CREATED = "018f0000-0000-7001-8000-000000222514";
const OTHER_OWNER = "018f0000-0000-7001-8000-000000000101";
const QUESTION = (title: string) => `永久删除《${title}》？正文、对话、记忆和导出都会删除，无法恢复。`;
/** The words of the focused control of the question card, or `undefined` when the focus is not in the card. */
const focusedControl = () => document.activeElement?.closest("[data-project-delete-confirm]") === null ? undefined
  : document.activeElement?.textContent;
/** The title and the sentence of the question card, or `undefined` when no question shows. */
function question(): string | undefined {
  const card = document.querySelector("[data-project-delete-confirm]");
  return card === null ? undefined
    : `${card.querySelector("h2")?.textContent}${card.querySelector(".workspace-card-content p")?.textContent}`;
}
const NOT_FOUND = { schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." };

const journal = (owner: string, project: string) => `storyos-local-edit-journal:${owner}:${project}`;
const copyKeys = (project: string) => ["prose_request", "stopped_message", "run_control", "run_stops", "selection_references", "message_draft",
  "active_session"]
  .map((name) => `${name}:${OWNER}:${project}`);
const browserKeys = (project: string) => ["active_session", "reasoning_effort", "last_places"].map((name) => `${name}:${OWNER}:${project}`);

/** Gives `project` a Journal and a value in each storage key of its copies. */
async function storeCopies(owner: string, project: string) {
  await new Promise<void>((resolve, reject) => {
    const request = indexedDB.open(journal(owner, project));
    request.onsuccess = () => { request.result.close(); resolve(); };
    request.onerror = () => reject(request.error ?? new Error("IndexedDB open failed"));
  });
  for (const key of copyKeys(project)) sessionStorage.setItem(key, "kept");
  for (const key of browserKeys(project)) localStorage.setItem(key, "high");
  // The one Project that this tab edits.
  if (project === FIRST) sessionStorage.setItem("edits_project", project);
}

/** The Projects of this browser that have a Journal, and the Projects whose storage keys have a value. */
async function copies() {
  const journals = (await indexedDB.databases()).flatMap(({ name }) => name === undefined ? [] : [name]).sort();
  const stored = [FIRST, SECOND, OLD].filter((project) =>
    copyKeys(project).some((key) => sessionStorage.getItem(key) !== null)
    || sessionStorage.getItem("edits_project") === project || browserKeys(project).some((key) => localStorage.getItem(key) !== null));
  return { journals, stored };
}

const unmounts: (() => void)[] = [];
const servers: { unexpected: string[] }[] = [];

afterEach(async () => {
  const unexpected = servers.splice(0).flatMap((server) => server.unexpected);
  for (const unmount of unmounts.splice(0)) unmount();
  document.body.replaceChildren();
  sessionStorage.clear();
  localStorage.clear();
  for (const { name } of await indexedDB.databases()) if (name !== undefined) await deleteJournal(name);
  expect(unexpected).toEqual([]);
});

type Row = { id: string; title: string; revision: number; archived: boolean };
type DeleteAnswer = "applied" | "stale" | "lost" | "unreachable";

/**
 * A fake Server for the home page. `lists` gives the Projects of each list read in order; the last one repeats. A
 * `lost` delete applies, and its response does not reach the page; a later delete of that Project gets 404. With
 * `unreachable`, the network refuses each delete.
 */
function homeServer(projects: Row[], { answer = "applied", lists }: { answer?: DeleteAnswer; lists?: string[][] } = {}) {
  const deletes: { project: string; key: string | null; expected: string }[] = [];
  const unexpected: string[] = [];
  let reads = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    if (method === "GET" && path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (method === "GET" && path === "/api/v1/projects") {
      const named = lists?.[Math.min(reads, lists.length - 1)];
      reads += 1;
      const rows = named === undefined ? projects : named.map((id) => ({ id, title: id, revision: 1, archived: false }));
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000222515", owner_user_id: OWNER,
        projects: rows.map((row) => ({ project_scope: { owner_user_id: OWNER, project_id: row.id }, title: row.title,
          revision: String(row.revision), open: { kind: "empty" }, archived: row.archived })) });
    }
    const index = projects.findIndex((each) => path.startsWith(`/api/v1/projects/${each.id}`));
    const project = projects[index];
    if (method === "DELETE") {
      const input = (JSON.parse(String(init?.body)) as { delete_project_input: { expected_project_revision: string } })
        .delete_project_input;
      deletes.push({ project: path.split("/").at(-1) ?? "", key: new Headers(init?.headers).get("idempotency-key"),
        expected: input.expected_project_revision });
      if (project === undefined) return jsonResponse(NOT_FOUND, 404);
    }
    if (project !== undefined && method === "DELETE" && path === `/api/v1/projects/${project.id}`) {
      const body = JSON.parse(String(init?.body)) as { delete_project_input: { expected_project_revision: string;
        correlation_id: string } };
      if (answer === "unreachable") throw new TypeError("Failed to fetch");
      const input = body.delete_project_input;
      const scope = { owner_user_id: OWNER, project_id: project.id };
      const response = (effect: unknown) => jsonResponse({ schema_id: "storyos.command.delete-project.response.v1",
        correlation_id: input.correlation_id, project_scope: scope, effect });
      if (answer === "stale") {
        project.revision += 1;
        return response({ kind: "conflicted", reason: "stale_project_revision" });
      }
      projects.splice(index, 1);
      if (answer === "lost") throw new TypeError("simulated lost response");
      return response({ kind: "deleted" });
    }
    unexpected.push(`${method} ${path}`);
    throw new Error(`unexpected request: ${method} ${path}`);
  };
  servers.push({ unexpected });
  return { fetchImpl, deletes, unexpected, reads: () => reads };
}

async function mountHomePage(fetchImpl: typeof fetch) {
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: "/" }, fetchImpl, cryptoImpl: crypto });
  const view = mountStage1View(loaded.root, loaded);
  unmounts.push(() => view.unmount());
  const root = loaded.root;
  const page = () => ({
    listed: [...root.querySelectorAll(".home-page > ul.project-list button[data-project-id]")]
      .map((title) => title.textContent),
    archived: [...root.querySelectorAll(".archived-projects [data-archived-project-id]")]
      .map((title) => title.textContent),
    question: question(),
  });
  const dialog = () => ({
    labels: [...document.querySelectorAll("[data-project-delete-confirm] button")].map((button) => button.textContent),
    focused: document.activeElement?.textContent,
  });
  const fromMenu = async (id: string) => {
    await beginTreeAction(root, `div[data-project-id="${id}"]`, "[data-delete-project]");
    const button = root.querySelector<HTMLButtonElement>(`div[data-project-id="${id}"] [data-delete-project]`)!;
    const label = button.textContent;
    button.click();
    return label;
  };
  // The question is a card in `document.body`.
  const click = (selector: string) => { document.querySelector<HTMLButtonElement>(selector)!.click(); };
  return { root, page, dialog, fromMenu, click };
}

it("deletes a listed and an archived Project after one confirmation each, and removes only their copies", async () => {
  const server = homeServer([
    { id: FIRST, title: "First Novel", revision: 1, archived: false },
    { id: SECOND, title: "Second Novel", revision: 2, archived: false },
    { id: OLD, title: "Old Novel", revision: 3, archived: true },
  ]);
  for (const project of [FIRST, SECOND, OLD]) await storeCopies(OWNER, project);
  // The other tabs of this browser hear of each delete.
  const told: unknown[] = [];
  const otherTab = new BroadcastChannel("storyos-project-deleted");
  otherTab.onmessage = (event) => { told.push(event.data); };
  const { root, page, dialog, fromMenu, click } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toEqual({ listed: ["First Novel", "Second Novel"], archived: ["Old Novel"],
    question: undefined });

  const menuLabel = await fromMenu(FIRST);
  await expect.poll(page).toMatchObject({ question: QUESTION("First Novel") });
  const shownDialog = dialog();
  click("[data-project-delete-cancel]");
  await expect.poll(page).toMatchObject({ question: undefined });
  const afterCancel = { deletes: server.deletes.length, focused: document.activeElement?.getAttribute("aria-label") };
  // Esc is 取消.
  await fromMenu(FIRST);
  await expect.poll(page).toMatchObject({ question: QUESTION("First Novel") });
  await userEvent.keyboard("{Escape}");
  await expect.poll(page).toMatchObject({ question: undefined });

  await fromMenu(FIRST);
  click("[data-project-delete-permanently]");
  await expect.poll(page).toEqual({ listed: ["Second Novel"], archived: ["Old Novel"], question: undefined });

  root.querySelector<HTMLElement>(".archived-projects summary")!.click();
  const archivedButton = root.querySelector(`[data-archived-project-id="${OLD}"]`)!.parentElement!
    .querySelector<HTMLButtonElement>("[data-delete-project]")!;
  const archivedLabel = archivedButton.textContent;
  archivedButton.click();
  await expect.poll(page).toMatchObject({ question: QUESTION("Old Novel") });
  click("[data-project-delete-cancel]");
  await expect.poll(page).toMatchObject({ question: undefined });
  const archivedFocus = document.activeElement === archivedButton;
  archivedButton.click();
  await expect.poll(page).toMatchObject({ question: QUESTION("Old Novel") });
  click("[data-project-delete-permanently]");
  await expect.poll(page).toEqual({ listed: ["Second Novel"], archived: [], question: undefined });

  await expect.poll(copies).toEqual({ journals: [journal(OWNER, SECOND)], stored: [SECOND] });
  await expect.poll(() => told).toEqual([FIRST, OLD].map((project_id) => ({ owner_user_id: OWNER, project_id })));
  otherTab.close();
  expect({ menuLabel, archivedLabel, shownDialog, afterCancel, archivedFocus, deletes: server.deletes.map(({ key: _, ...rest }) => rest) })
    .toEqual({
    menuLabel: "删除",
    archivedLabel: "删除",
    shownDialog: { labels: ["取消", "永久删除"], focused: "取消" },
    // The focus goes back to the menu control of the row, or to 删除 of an archived row.
    afterCancel: { deletes: 0, focused: "项目菜单" },
    archivedFocus: true,
    deletes: [{ project: FIRST, expected: "1" }, { project: OLD, expected: "3" }],
  });
});

it("reads the 404 of the retry after a lost delete response as deleted", async () => {
  const server = homeServer([{ id: FIRST, title: "First Novel", revision: 1, archived: false }], { answer: "lost" });
  await storeCopies(OWNER, FIRST);
  const { page, fromMenu, click } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toMatchObject({ listed: ["First Novel"] });
  await fromMenu(FIRST);
  click("[data-project-delete-permanently]");
  await expect.poll(page).toEqual({ listed: [], archived: [], question: undefined });
  await expect.poll(copies).toEqual({ journals: [], stored: [] });
  const [first, retry] = server.deletes;
  expect({ count: server.deletes.length, sameKey: first?.key === retry?.key }).toEqual({ count: 2, sameKey: true });
});

it("deletes nothing and shows the newer revision when the revision is stale", async () => {
  const server = homeServer([{ id: FIRST, title: "First Novel", revision: 1, archived: false }], { answer: "stale" });
  await storeCopies(OWNER, FIRST);
  const { root, page, fromMenu, click } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toMatchObject({ listed: ["First Novel"] });
  await fromMenu(FIRST);
  click("[data-project-delete-permanently]");
  const revision = () => root.querySelector(`button[data-project-id="${FIRST}"]`)?.getAttribute("data-revision");
  await expect.poll(revision).toBe("2");
  expect({ page: page(), copies: await copies() }).toEqual({
    page: { listed: ["First Novel"], archived: [], question: undefined },
    copies: { journals: [journal(OWNER, FIRST)], stored: [FIRST] },
  });
});

it("removes at load only the Journal of a Project of the owner that two list reads do not name", async () => {
  // OLD was deleted in another browser. CREATED is new: the first read misses it, and the second read names it.
  const server = homeServer([], { lists: [[FIRST], [FIRST, CREATED]] });
  for (const project of [FIRST, OLD, CREATED]) await storeCopies(OWNER, project);
  await storeCopies(OTHER_OWNER, OLD);
  const { page } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toMatchObject({ listed: [FIRST] });
  await expect.poll(copies).toEqual({
    journals: [journal(OTHER_OWNER, OLD), journal(OWNER, FIRST), journal(OWNER, CREATED)].sort(),
    stored: [FIRST],
  });
  expect(server.reads()).toBe(2);
});

it("removes the copies of this tab when another tab deletes a Project that this tab has no longer open", async () => {
  // The first list names both Projects, so the sweep of the load removes nothing.
  const server = homeServer([{ id: FIRST, title: "First Novel", revision: 1, archived: false },
    { id: SECOND, title: "Second Novel", revision: 1, archived: false }]);
  for (const project of [FIRST, SECOND]) await storeCopies(OWNER, project);
  const { page } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toMatchObject({ listed: ["First Novel", "Second Novel"] });
  const otherTab = new BroadcastChannel("storyos-project-deleted");
  otherTab.postMessage({ owner_user_id: OWNER, project_id: FIRST });
  otherTab.close();
  await expect.poll(copies).toEqual({ journals: [journal(OWNER, SECOND)], stored: [SECOND] });
});

// ADR 0123: `正在删除…` shows in the dialog from the click until the end of the delete, in the place of the failure.
it.each([
  { answer: "applied" as const, end: { question: undefined, status: undefined, error: undefined }, listed: [] },
  { answer: "stale" as const, end: { question: undefined, status: undefined, error: undefined }, listed: ["First Novel"] },
  { answer: "unreachable" as const, end: { question: QUESTION("First Novel"), status: undefined, error: "无法删除项目。" },
    listed: ["First Novel"] },
])("shows 正在删除… in the dialog from the click until the delete ends as $answer", async ({ answer, end, listed }) => {
  const server = homeServer([{ id: FIRST, title: "First Novel", revision: 1, archived: false }], { answer });
  const commands = heldRequests(server.fetchImpl);
  const { page, fromMenu, click } = await mountHomePage(commands.fetchImpl);
  await expect.poll(page).toMatchObject({ listed: ["First Novel"] });
  await fromMenu(FIRST);
  const shown = () => ({ question: page().question,
    status: document.querySelector("[data-project-delete-confirm] [role=status]")?.textContent,
    error: document.querySelector("[data-project-delete-error]")?.textContent });
  const pages = recordPages(shown);
  click("[data-project-delete-permanently]");
  await expect.poll(commands.held).toBe(1);
  // Esc does not close the question while 正在删除… shows, and the focus stays on 取消.
  const dialog = document.querySelector("dialog")!;
  const cancelled = new Promise((resolve) => { dialog.addEventListener("cancel", resolve, { once: true }); });
  await userEvent.keyboard("{Escape}");
  await cancelled;
  const waiting = { ...shown(), focused: focusedControl() };
  commands.release();
  // A delete with no answer gets one retry, and the sentence stays during it.
  await expect.poll(shown).toEqual(end);
  await expect.poll(() => page().listed).toEqual(listed);
  const endFocus = end.question === undefined ? undefined : focusedControl();
  expect({ waiting, endFocus, pages: pages.stop(), deletes: server.deletes.length }).toEqual({
    waiting: { question: QUESTION("First Novel"), status: "正在删除…", error: undefined, focused: "取消" },
    endFocus: end.question === undefined ? undefined : "取消",
    pages: [{ question: QUESTION("First Novel") }, { question: QUESTION("First Novel"), status: "正在删除…" },
      JSON.parse(JSON.stringify(end))],
    deletes: answer === "unreachable" ? 2 : 1,
  });
});

// Issue 2327, review row 1: a long title has at most three lines, so that the author always sees what 永久删除 removes.
it("shows the sentence and both buttons of the question for a title of 340 characters in a small window", async () => {
  const before = { width: window.innerWidth, height: window.innerHeight };
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
  await browserPage.viewport(1000, 600);
  try {
    const title = "长".repeat(340);
    const server = homeServer([{ id: FIRST, title, revision: 1, archived: false }]);
    const { page, fromMenu } = await mountHomePage(server.fetchImpl);
    await expect.poll(page).toMatchObject({ listed: [title] });
    await fromMenu(FIRST);
    await expect.poll(page).toMatchObject({ question: QUESTION(title) });
    const card = document.querySelector<HTMLElement>("[data-project-delete-confirm]")!;
    const heading = card.querySelector("h2")!;
    const inside = (element: Element) => {
      const box = element.getBoundingClientRect();
      const frame = card.getBoundingClientRect();
      return box.height > 0 && box.top >= Math.max(frame.top, 0) && box.bottom <= Math.min(frame.bottom, innerHeight)
        && box.left >= frame.left && box.right <= frame.right;
    };
    const dialog = card.closest("dialog")!;
    expect({
      shown: [card.querySelector(".workspace-card-content p")!, ...card.querySelectorAll("button")].map(inside),
      lines: Math.round(heading.getBoundingClientRect().height / parseFloat(getComputedStyle(heading).lineHeight)),
      full: heading.title === `永久删除《${title}》？`,
      described: document.getElementById(dialog.getAttribute("aria-describedby")!)?.textContent,
    }).toEqual({ shown: [true, true, true], lines: 3, full: true, described: "正文、对话、记忆和导出都会删除，无法恢复。" });
    document.querySelector<HTMLButtonElement>("[data-project-delete-cancel]")!.click();
  } finally {
    await browserPage.viewport(before.width, before.height);
    styles.remove();
  }
});
