import { act } from "react";
import { afterEach, expect, it } from "vitest";

import updateProjectFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-project.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { beginTreeAction, nothingWaits } from "../support/inline-chapter-creation.ts";
import { challenge } from "./historical-acknowledgement-fixture.ts";
import { jsonResponse } from "./scenario.ts";

// #2225: the home page archives a Project from the menu of its row, shows the archived Projects in a collapsed
// section, and restores one (ADR 0120).

const OWNER = "018f0000-0000-7001-8000-000000000001";
const FIRST = "018f0000-0000-7001-8000-000000222501";
const SECOND = "018f0000-0000-7001-8000-000000222502";
const OLD = "018f0000-0000-7001-8000-000000222503";

afterEach(() => { document.body.replaceChildren(); });

/** Runs the next task, so that the work of each answer that is read is done. */
const nextTask = () => new Promise((resolve) => {
  const channel = new MessageChannel();
  channel.port1.onmessage = resolve;
  channel.port2.postMessage(undefined);
});

type Row = { id: string; title: string; revision: number; archived: boolean };

/** A held list answer: `release` sends it, and `read` resolves when the page has read its body. */
type Held = { release: () => void; read: Promise<void> };

/** A fake Server for the home page. With holdLists(true), each list answer waits until the test releases it. The answer
 * has the Projects of the time of the request. */
function fakeServer(projects: Row[]) {
  const updates: unknown[] = [];
  const unexpected: string[] = [];
  const held: Held[] = [];
  let hold = false;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    if (method === "GET" && path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (method === "GET" && path === "/api/v1/projects") {
      const body = { schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000222504", owner_user_id: OWNER,
        projects: projects.map((project) => ({ project_scope: { owner_user_id: OWNER, project_id: project.id },
          title: project.title, revision: String(project.revision), open: { kind: "empty" },
          archived: project.archived })) };
      const response = jsonResponse(body);
      if (!hold) return response;
      let read = () => {};
      const answer: Held = { release: () => {}, read: new Promise<void>((resolve) => { read = resolve; }) };
      const text = response.text.bind(response);
      Object.defineProperty(response, "text", { value: () => text().finally(read) });
      await new Promise<void>((release) => { answer.release = release; held.push(answer); });
      return response;
    }
    const project = projects.find((each) => path.startsWith(`/api/v1/projects/${each.id}`));
    if (project !== undefined && method === "POST" && path === `/api/v1/projects/${project.id}/anti-forgery-challenges`) {
      return jsonResponse(challenge());
    }
    if (project !== undefined && method === "PATCH" && path === `/api/v1/projects/${project.id}`) {
      const { title, archived, expected_project_revision } = (JSON.parse(String(init?.body)) as {
        update_project_input: { title: string; archived?: boolean; expected_project_revision: string };
      }).update_project_input;
      updates.push({ project: project.id, title, archived, expected_project_revision });
      project.archived = archived ?? project.archived;
      project.revision += 1;
      const scope = { owner_user_id: OWNER, project_id: project.id };
      return jsonResponse({ ...updateProjectFixture, project_scope: scope,
        project: { project_id: project.id, title, open: { kind: "empty" } },
        effect: { ...updateProjectFixture.effect, title, revision: String(project.revision) },
        receipt: { ...updateProjectFixture.receipt, project_scope: scope } });
    }
    unexpected.push(`${method} ${path}`);
    throw new Error(`unexpected request: ${method} ${path}`);
  };
  return { fetchImpl, updates, unexpected, held, holdLists: (value: boolean) => { hold = value; } };
}

async function mountHomePage(fetchImpl: typeof fetch) {
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: "/" }, fetchImpl, cryptoImpl: crypto });
  mountStage1View(loaded.root, loaded);
  const root = loaded.root;
  const page = () => ({
    listed: [...root.querySelectorAll(".home-page > ul.project-list button[data-project-id]")]
      .map((title) => title.textContent),
    summary: root.querySelector(".archived-projects summary")?.textContent,
    archived: [...root.querySelectorAll(".archived-projects [data-archived-project-id]")]
      .map((title) => ({ title: title.textContent, tag: title.tagName })),
  });
  const archive = async (id: string) => {
    await beginTreeAction(root, `div[data-project-id="${id}"]`, "[data-archive-project]");
    const button = root.querySelector<HTMLButtonElement>(`div[data-project-id="${id}"] [data-archive-project]`)!;
    const label = button.textContent;
    button.click();
    return label;
  };
  return { root, page, archive };
}

it("archives a row from its menu, shows the archived rows in a collapsed section, and restores one", async () => {
  const server = fakeServer([
    { id: FIRST, title: "First Novel", revision: 1, archived: false },
    { id: SECOND, title: "Second Novel", revision: 1, archived: false },
    { id: OLD, title: "Old Novel", revision: 3, archived: true },
  ]);
  const { root, page, archive } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toEqual({ listed: ["First Novel", "Second Novel"], summary: "已归档（1）",
    archived: [{ title: "Old Novel", tag: "SPAN" }] });
  const collapsed = root.querySelector<HTMLDetailsElement>(".archived-projects")!.open;

  const archiveLabel = await archive(FIRST);
  await expect.poll(page).toEqual({ listed: ["Second Novel"], summary: "已归档（2）",
    archived: [{ title: "First Novel", tag: "SPAN" }, { title: "Old Novel", tag: "SPAN" }] });
  await nothingWaits(root);

  root.querySelector<HTMLElement>(".archived-projects summary")!.click();
  const restore = root.querySelector(`[data-archived-project-id="${OLD}"]`)!.parentElement!
    .querySelector<HTMLButtonElement>("[data-restore-project]")!;
  const restoreLabel = restore.textContent;
  restore.click();
  await expect.poll(page).toEqual({ listed: ["Second Novel", "Old Novel"], summary: "已归档（1）",
    archived: [{ title: "First Novel", tag: "SPAN" }] });
  await nothingWaits(root);

  expect({ archiveLabel, restoreLabel, collapsed, updates: server.updates, unexpected: server.unexpected }).toEqual({
    archiveLabel: "归档",
    restoreLabel: "恢复",
    collapsed: false,
    updates: [
      { project: FIRST, title: "First Novel", archived: true, expected_project_revision: "1" },
      { project: OLD, title: "Old Novel", archived: false, expected_project_revision: "3" },
    ],
    unexpected: [],
  });
});

it("keeps the newer list when the list answer of an earlier archive arrives last", async () => {
  const server = fakeServer([
    { id: FIRST, title: "First Novel", revision: 1, archived: false },
    { id: SECOND, title: "Second Novel", revision: 1, archived: false },
  ]);
  const { root, page, archive } = await mountHomePage(server.fetchImpl);
  await expect.poll(page).toEqual({ listed: ["First Novel", "Second Novel"], summary: undefined, archived: [] });

  server.holdLists(true);
  await archive(FIRST);
  await expect.poll(() => server.held.length).toBe(1);
  server.holdLists(false);
  await archive(SECOND);
  const both = { listed: [], summary: "已归档（2）",
    archived: [{ title: "First Novel", tag: "SPAN" }, { title: "Second Novel", tag: "SPAN" }] };
  await expect.poll(page).toEqual(both);
  await nothingWaits(root);

  // The held answer has the list of before the second archive: Second Novel is not archived in it.
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await act(async () => {
      const held = server.held[0]!;
      held.release();
      await held.read;
      await nextTask();
    });
  } finally {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct });
  }
  expect({ page: page(), unexpected: server.unexpected }).toEqual({ page: both, unexpected: [] });
});
