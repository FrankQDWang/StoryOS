import { expect, it } from "vitest";

import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import {
  OWNER,
  PROJECT,
  SESSION,
  closeTrackedDatabases,
  createBrowserScenario,
  deleteJournal,
  emptyActivityStream,
  jsonResponse,
  trackDatabase,
} from "./scenario.ts";

it("opens the URL-selected Project and fails closed before invalid entry requests", async () => {
  const scenario = createBrowserScenario();
  const requests: Array<{ init: RequestInit | undefined; path: string }> = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    requests.push({ init, path });
    if (path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (path === "/api/v1/projects") {
      return jsonResponse({
        schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000000013",
        owner_user_id: OWNER,
        projects: [{
          project_scope: { owner_user_id: OWNER, project_id: PROJECT },
          title: "Project A",
          revision: "1",
          open: { kind: "current_chapter", current_chapter_id: scenario.chapter.chapter.chapter_id },
        }],
      });
    }
    if (path === `/api/v1/projects/${PROJECT}`) return jsonResponse(scenario.project);
    if (path === `/api/v1/projects/${PROJECT}/chapters/${scenario.chapter.chapter.chapter_id}`) {
      return jsonResponse(scenario.chapter);
    }
    if (path === `/api/v1/projects/${PROJECT}/manuscript/tree` && (init?.method ?? "GET") === "GET") {
      return jsonResponse({
        project_scope: { owner_user_id: OWNER, project_id: PROJECT },
        tree_revision: "3",
        snapshot: {
          snapshot_id: "018f0000-0000-7001-8000-000000000032",
          project_scope: { owner_user_id: OWNER, project_id: PROJECT },
        },
        volumes: [{
          volume_id: "018f0000-0000-7001-8000-000000000815",
          title: "Volume A",
          order: "1",
          chapters: [{
            chapter_id: scenario.chapter.chapter.chapter_id,
            title: "Chapter A",
            order: "1",
          }],
        }],
      });
    }
    if (path.endsWith("/anti-forgery-challenges")) {
      return jsonResponse({
        nonce: "a".repeat(64),
        expires_at: "2026-08-13T08:05:00.000Z",
        limit_profile_revision: "storyos.foundation.absolute.v1",
      });
    }
    if (path.endsWith("/editor-sessions")) return jsonResponse(scenario.session);
    if (path.endsWith(`/editor-sessions/${SESSION}`)) {
      return jsonResponse({
        ...scenario.session,
        schema_id: "storyos.query.editor-session.response.v2",
      });
    }
    if (path.endsWith("/activity")) return emptyActivityStream();
    // The test is not about the statistics, the assistant panel, and the open suggestions, so their reads are
    // unavailable.
    const request = `${init?.method ?? "GET"} ${path}`;
    if ([`GET /api/v1/projects/${PROJECT}/manuscript/statistics`, `GET /api/v1/projects/${PROJECT}/assistance`,
      `GET /api/v1/projects/${PROJECT}/skills`,
      `GET /api/v1/projects/${PROJECT}/chapters/${scenario.chapter.chapter.chapter_id}/open-proposals`]
      .includes(request)) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "service_unavailable", message: "Unavailable." },
        503);
    }
    unexpected.push(request);
    throw new Error(`unexpected request: ${path}`);
  };
  const unexpected: string[] = [];
  const openDatabases = new Set<IDBDatabase>();

  await deleteJournal(scenario.journalName);
  try {
    document.documentElement.dataset.storyosProject =
      "018f0000-0000-7001-8000-000000000102";
    document.body.innerHTML = '<main id="app"></main>';
    const loaded = await loadStoryOSWebState({
      documentImpl: document,
      locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
      fetchImpl,
      indexedDBImpl: indexedDB,
      cryptoImpl: crypto,
    });
    mountStage1View(loaded.root, loaded);
    const { state } = loaded;
    if (state.kind === "project-ready" && state.editor.kind === "editor-ready") {
      trackDatabase(state.editor.database, openDatabases);
    }
    expect(state.kind).toBe("project-ready");
    const { root } = loaded;
    await expect.poll(() => root.firstElementChild?.tagName).toBe("SECTION");
    expect(root.dataset.bootState).toBe("project-ready");
    expect(root.firstElementChild?.tagName).toBe("SECTION");
    expect(root.textContent).toContain("Project A");
    expect(root.textContent).toContain("Chapter A");
    await expect.poll(() => root.querySelector('.tree-panel .tree-footer a[aria-label="项目设置"]')
      ?.getAttribute("href")).toBe(`/projects/${PROJECT}/settings`);
    expect(root.textContent).toContain("Base");
    expect(
      root.querySelector("[data-authoritative-revision-id]")?.getAttribute(
        "data-authoritative-revision-id",
      ),
    ).toBe(scenario.chapter.chapter.current_revision.revision_id);
    // The reads of the Project start with the Chapter read (#1937).
    expect(requests.slice(0, 8).map(({ init, path }) => `${init?.method ?? "GET"} ${path}`)).toEqual([
      "GET /api/v1/protocol",
      `GET /api/v1/projects/${PROJECT}`,
      "GET /api/v1/projects",
      `GET /api/v1/projects/${PROJECT}/manuscript/tree`,
      `GET /api/v1/projects/${PROJECT}/manuscript/statistics`,
      `GET /api/v1/projects/${PROJECT}/assistance`,
      `GET /api/v1/projects/${PROJECT}/skills`,
      `GET /api/v1/projects/${PROJECT}/chapters/${scenario.chapter.chapter.chapter_id}`,
    ]);
    expect(requests.slice(0, 8).every(({ init }) => init?.credentials === "same-origin"))
      .toBe(true);
    expect(unexpected).toEqual([]);
    if (state.kind === "project-ready" && state.editor.kind === "editor-ready") {
      state.editor.database.close();
    }
    // The empty list does not name the Project, so a Journal that stays makes the home page read the list again.
    await deleteJournal(scenario.journalName);

    document.body.replaceChildren();
    document.body.innerHTML = '<main id="app"></main>';
    const protocolRequests: string[] = [];
    const rootLoaded = await loadStoryOSWebState({
      documentImpl: document,
      locationImpl: { origin: location.origin, pathname: "/" },
      fetchImpl: async (input) => {
        const path = new URL(input instanceof Request ? input.url : input).pathname;
        protocolRequests.push(path);
        if (path === "/api/v1/projects") {
          return jsonResponse({
            schema_id: "storyos.query.project-list.response.v1",
            correlation_id: "018f0000-0000-7001-8000-000000000013",
            owner_user_id: OWNER,
            projects: [],
          });
        }
        return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
      },
    });
    mountStage1View(rootLoaded.root, rootLoaded);
    expect(rootLoaded.state.kind).toBe("protected-ready");
    await expect.poll(() => rootLoaded.root.firstElementChild?.tagName).toBe("SECTION");
    expect(rootLoaded.root.dataset.bootState).toBe("protected-ready");
    expect(rootLoaded.root.textContent).not.toContain("模型");
    expect(rootLoaded.root.textContent).not.toContain("Agent");
    await expect.poll(() => protocolRequests.slice()).toEqual([
      "/api/v1/protocol",
      "/api/v1/projects",
    ]);
    expect(rootLoaded.root.querySelector("[role=alert]")).toBeNull();

    document.body.replaceChildren();
    let requestCount = 0;
    await expect(loadStoryOSWebState({
      documentImpl: document,
      locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` },
      fetchImpl: async () => {
        requestCount += 1;
        throw new Error("must not request");
      },
    })).rejects.toThrow(/required #app root is missing/);
    expect(requestCount).toBe(0);

    for (const pathname of ["/projects/not-a-uuid", `/projects/${PROJECT}/extra`]) {
      document.body.innerHTML = '<main id="app">stale Project page</main>';
      requestCount = 0;
      const blockedLoaded = await loadStoryOSWebState({
        documentImpl: document,
        locationImpl: { origin: location.origin, pathname },
        fetchImpl: async () => {
          requestCount += 1;
          throw new Error("must not request");
        },
      });
      mountStage1View(blockedLoaded.root, blockedLoaded);
      const { state: blocked } = blockedLoaded;
      expect(blocked).toEqual({
        kind: "project-blocked",
        code: "project_url_invalid",
        heading: "StoryOS 无法打开项目",
        message: "项目地址缺少有效的受控项目身份。",
      });
      const blockedRoot = blockedLoaded.root;
      await expect.poll(() => blockedRoot.firstElementChild?.tagName).toBe("SECTION");
      expect(requestCount).toBe(0);
      expect(blockedRoot.dataset.bootState).toBe("project-blocked");
      expect(blockedRoot.textContent).toContain("StoryOS 无法打开项目");
      expect(blockedRoot.textContent).toContain("项目地址缺少有效的受控项目身份。");
      expect(blockedRoot.textContent).not.toContain("stale Project page");
    }
  } finally {
    closeTrackedDatabases(openDatabases);
    delete document.documentElement.dataset.storyosProject;
    document.body.replaceChildren();
    sessionStorage.removeItem(`active_session:${OWNER}:${PROJECT}`);
    await deleteJournal(scenario.journalName);
  }
});
