import { expect, it } from "vitest";

import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { jsonResponse, noConversations } from "./scenario.ts";
import { historyEntries } from "../support/history-entries.ts";

const OWNER = "018f0000-0000-7001-8000-000000000001";
const EMPTY_PROJECT = "018f0000-0000-7001-8000-000000000012";

it("opens a listed empty Project from getProject, not from the list payload", async () => {
  // The open sets the address of the Project in the page of the test, so the test restores its address.
  const startAddress = location.href;
  const requests: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    requests.push(path);
    if (path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (path === "/api/v1/projects") {
      return jsonResponse({
        schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000013",
        owner_user_id: OWNER,
        projects: [{
          project_scope: { owner_user_id: OWNER, project_id: EMPTY_PROJECT },
          title: "List Lie",
          revision: "1",
          open: { kind: "empty" },
        }],
      });
    }
    if (path === `/api/v1/projects/${EMPTY_PROJECT}`) {
      return jsonResponse({
        schema_id: "storyos.query.project.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000014",
        project_scope: { owner_user_id: OWNER, project_id: EMPTY_PROJECT },
        paragraph_first_line: "indented",
        revision: "1",
        project: { project_id: EMPTY_PROJECT, title: "Authoritative Empty", open: { kind: "empty" } },
      });
    }
    if (path === `/api/v1/projects/${EMPTY_PROJECT}/manuscript/tree`) {
      return jsonResponse({
        project_scope: { owner_user_id: OWNER, project_id: EMPTY_PROJECT },
        tree_revision: "1",
        snapshot: {
          snapshot_id: "018f0000-0000-7001-8000-000000000032",
          project_scope: { owner_user_id: OWNER, project_id: EMPTY_PROJECT },
        },
        volumes: [],
      });
    }
    throw new Error(`unexpected request: ${path}`);
  };

  document.body.innerHTML = '<main id="app"></main>';
  try {
    const loaded = await loadStoryOSWebState({
      documentImpl: document,
      locationImpl: { origin: location.origin, pathname: "/" },
      fetchImpl,
      cryptoImpl: crypto,
    });
    mountStage1View(loaded.root, loaded);
    await expect.poll(() =>
      loaded.root.querySelector<HTMLButtonElement>(`button[data-project-id="${EMPTY_PROJECT}"]`)
        ?.textContent
    ).toBe("List Lie");
    loaded.root.querySelector<HTMLButtonElement>(`button[data-project-id="${EMPTY_PROJECT}"]`)
      ?.click();
    await expect.poll(() => loaded.root.dataset.bootState).toBe("empty-project-ready");
    expect(loaded.root.querySelector("h1")?.textContent).toBe("Authoritative Empty");
    expect(loaded.root.textContent).not.toContain("List Lie");
    expect(loaded.root.querySelector('nav[aria-label="稿件目录"]')?.querySelectorAll("li"))
      .toHaveLength(0);
    expect(requests.filter((path) => path === `/api/v1/projects/${EMPTY_PROJECT}`).length)
      .toBe(1);
    expect(requests).toContain(`/api/v1/projects/${EMPTY_PROJECT}/manuscript/tree`);
  } finally {
    history.replaceState(null, "", startAddress);
    document.body.replaceChildren();
  }
});

const FIRST = "018f0000-0000-7001-8000-000000199201";
const SECOND = "018f0000-0000-7001-8000-000000199202";
const TITLES: Record<string, string> = { [FIRST]: "First Novel", [SECOND]: "Second Novel" };

/** A Server with two empty Projects. Each Project read waits until the test releases it with a status. */
function twoProjectServer() {
  const unexpected: string[] = [];
  const reads: string[] = [];
  const held = new Map<string, (status: number) => void>();
  const scope = (projectId: string) => ({ owner_user_id: OWNER, project_id: projectId });
  // Each request that the Server serves: its method and its full path.
  const routes = new Map<string, () => Promise<Response>>([
    ["GET /api/v1/protocol", async () => jsonResponse(RELEASE_1_PROTOCOL_PROFILE)],
    ["GET /api/v1/projects", async () => jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
      correlation_id: "018f0000-0000-7001-8000-000000199203", owner_user_id: OWNER,
      projects: [FIRST, SECOND].map((projectId) => ({ project_scope: scope(projectId), title: TITLES[projectId],
        revision: "1", open: { kind: "empty" } })) })],
  ]);
  for (const projectId of [FIRST, SECOND]) {
    const P = `/api/v1/projects/${projectId}`;
    routes.set(`GET ${P}`, async () => {
      const status = await new Promise<number>((resolve) => { held.set(projectId, resolve); });
      reads.push(`GET ${P}`);
      if (status !== 200) return jsonResponse({ code: "unavailable" }, status);
      return jsonResponse({ schema_id: "storyos.query.project.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000199204", project_scope: scope(projectId),
        paragraph_first_line: "indented",
        revision: "1",
        project: { project_id: projectId, title: TITLES[projectId], open: { kind: "empty" } } });
    });
    routes.set(`GET ${P}/manuscript/tree`, async () => {
      reads.push(`GET ${P}/manuscript/tree`);
      return jsonResponse({ project_scope: scope(projectId), tree_revision: "1",
        snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000199205", project_scope: scope(projectId) },
        volumes: [] });
    });
    routes.set(`GET ${P}/assistance`, async () => jsonResponse({ ...assistanceFixture, project_scope: scope(projectId) }));
    routes.set(`GET ${P}/conversations`, async () => jsonResponse(noConversations(scope(projectId))));
    routes.set(`GET ${P}/skills`, async () => jsonResponse({ ...skillsFixture, project_scope: scope(projectId),
      skills: [] }));
  }
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const route = routes.get(request);
    if (route !== undefined) return route();
    unexpected.push(request);
    throw new Error(`unexpected request: ${request}`);
  };
  const release = (projectId: string, status = 200) => { held.get(projectId)?.(status); };
  return { fetchImpl, unexpected, reads, held, release };
}

/** Opens the home page of `server` in the page of the test, and returns its root. */
async function openHome(server: ReturnType<typeof twoProjectServer>): Promise<HTMLElement> {
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: "/" }, fetchImpl: server.fetchImpl, cryptoImpl: crypto });
  mountStage1View(loaded.root, loaded);
  await expect.poll(() => loaded.root.querySelectorAll("button[data-project-id]").length).toBe(2);
  return loaded.root;
}

// #1992: the home page opens one Project at a time. A click while an open waits does nothing, so
// no open is left behind with an Editor Session, and one author action adds one history entry.
it("does nothing at a second click while the open of a Project waits", async () => {
  const startAddress = location.href;
  const server = twoProjectServer();
  try {
    const root = await openHome(server);
    const entries = historyEntries();
    const button = (projectId: string) => root.querySelector<HTMLButtonElement>(`button[data-project-id="${projectId}"]`)!;
    button(FIRST).click();
    await expect.poll(() => server.held.size).toBe(1);
    button(SECOND).click();
    const waiting = { held: [...server.held.keys()], disabled: [FIRST, SECOND].map((projectId) => button(projectId).disabled),
      create: root.querySelector<HTMLButtonElement>('form button[type="submit"]')?.disabled };
    server.release(FIRST);
    await expect.poll(() => ({ state: root.dataset.bootState, title: root.querySelector("h1")?.textContent }))
      .toEqual({ state: "empty-project-ready", title: "First Novel" });
    expect({ waiting, reads: server.reads, path: location.pathname, entries: entries(),
      unexpected: server.unexpected }).toEqual({
      waiting: { held: [FIRST], disabled: [true, true], create: true },
      reads: [`GET /api/v1/projects/${FIRST}`, `GET /api/v1/projects/${FIRST}/manuscript/tree`],
      path: `/projects/${FIRST}`, entries: 1, unexpected: [],
    });
  } finally {
    history.replaceState(null, "", startAddress);
    document.body.replaceChildren();
  }
});

it("keeps the address and adds no history entry when the open of a Project fails", async () => {
  const startAddress = location.href;
  const server = twoProjectServer();
  try {
    const root = await openHome(server);
    const entries = historyEntries();
    root.querySelector<HTMLButtonElement>(`button[data-project-id="${FIRST}"]`)!.click();
    await expect.poll(() => server.held.size).toBe(1);
    server.release(FIRST, 503);
    await expect.poll(() => root.querySelector("[role=alert]")).not.toBeNull();
    expect({ state: root.dataset.bootState, address: location.href, entries: entries(),
      unexpected: server.unexpected })
      .toEqual({ state: "project-blocked", address: startAddress, entries: 0, unexpected: [] });
  } finally {
    history.replaceState(null, "", startAddress);
    document.body.replaceChildren();
  }
});
