import { afterEach, expect, it } from "vitest";

import updateProjectFixture from "../../../../generated/golden-wire/storyos-public-release-1/update-project.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { challenge } from "./historical-acknowledgement-fixture.ts";
import { jsonResponse } from "./scenario.ts";

// #2225: the home page archives a Project from the menu of its row, shows the archived Projects in a collapsed
// section, and restores one (ADR 0120).

const OWNER = "018f0000-0000-7001-8000-000000000001";
const FIRST = "018f0000-0000-7001-8000-000000222501";
const SECOND = "018f0000-0000-7001-8000-000000222502";
const OLD = "018f0000-0000-7001-8000-000000222503";

afterEach(() => { document.body.replaceChildren(); });

it("archives a row from its menu, shows the archived rows in a collapsed section, and restores one", async () => {
  const projects = [
    { id: FIRST, title: "First Novel", revision: 1, archived: false },
    { id: SECOND, title: "Second Novel", revision: 1, archived: false },
    { id: OLD, title: "Old Novel", revision: 3, archived: true },
  ];
  const updates: unknown[] = [];
  const unexpected: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    if (method === "GET" && path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
    if (method === "GET" && path === "/api/v1/projects") {
      return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000222504", owner_user_id: OWNER,
        projects: projects.map((project) => ({ project_scope: { owner_user_id: OWNER, project_id: project.id },
          title: project.title, revision: String(project.revision), open: { kind: "empty" },
          archived: project.archived })) });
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
  await expect.poll(page).toEqual({ listed: ["First Novel", "Second Novel"], summary: "已归档（1）",
    archived: [{ title: "Old Novel", tag: "SPAN" }] });
  const collapsed = root.querySelector<HTMLDetailsElement>(".archived-projects")!.open;

  await beginTreeAction(root, `div[data-project-id="${FIRST}"]`, "[data-archive-project]");
  root.querySelector<HTMLButtonElement>(`div[data-project-id="${FIRST}"] [data-archive-project]`)!.click();
  await expect.poll(page).toEqual({ listed: ["Second Novel"], summary: "已归档（2）",
    archived: [{ title: "First Novel", tag: "SPAN" }, { title: "Old Novel", tag: "SPAN" }] });

  root.querySelector<HTMLElement>(".archived-projects summary")!.click();
  root.querySelector(`[data-archived-project-id="${OLD}"]`)!.parentElement!
    .querySelector<HTMLButtonElement>("[data-restore-project]")!.click();
  await expect.poll(page).toEqual({ listed: ["Second Novel", "Old Novel"], summary: "已归档（1）",
    archived: [{ title: "First Novel", tag: "SPAN" }] });

  expect({ collapsed, updates, unexpected }).toEqual({
    collapsed: false,
    updates: [
      { project: FIRST, title: "First Novel", archived: true, expected_project_revision: "1" },
      { project: OLD, title: "Old Novel", archived: false, expected_project_revision: "3" },
    ],
    unexpected: [],
  });
});
