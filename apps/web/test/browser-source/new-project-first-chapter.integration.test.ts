import { afterEach, beforeAll, expect, it } from "vitest";

import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { jsonResponse, noConversations } from "./scenario.ts";

const OWNER = "018f0000-0000-7001-8000-000000199001";
const PROJECT = "018f0000-0000-7001-8000-000000199002";
const VOLUME = "018f0000-0000-7001-8000-000000199003";
const CHAPTER = "018f0000-0000-7001-8000-000000199004";
const P = `/api/v1/projects/${PROJECT}`;
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const NO_CHAPTER_LINE = "还没有章。请在左侧上方的 ＋ 菜单中先创建卷，再创建章。";

const CREATE = "POST /api/v1/projects";

type Creation = { prospective_project_id: string; create_project_input: { first_chapter?: unknown } };

/**
 * A Server with no Project, or with one that has the Volumes `titles` and no Chapter. The first answer of each request in
 * `lost` does not arrive, after the Server did the request. The read of a Project that the page created stays open.
 */
function fakeServer(titles: readonly string[] | undefined, lost: readonly string[] = []) {
  // The first creation gives the ID of its Project.
  let project = titles === undefined ? undefined : PROJECT;
  const creations: unknown[] = [];
  const opens: string[] = [];
  const sent: Record<string, string[]> = { [CREATE]: [] };
  const unexpected: string[] = [];
  const volumes = (titles ?? []).map((title, index) => ({ volume_id: VOLUME, title, order: String(index + 1), chapters: [] }));
  const answer: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
    switch (request) {
      case "GET /api/v1/protocol": return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
      case "GET /api/v1/projects": return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000199010", owner_user_id: OWNER,
        projects: titles === undefined ? []
          : [{ project_scope: SCOPE, title: "New Novel", revision: "1", open: { kind: "empty" } }] });
      case "POST /api/v1/projects": {
        const creation = JSON.parse(String(init?.body)) as Creation;
        creations.push(creation.create_project_input.first_chapter);
        project ??= creation.prospective_project_id;
        return jsonResponse({ project_scope: { ...SCOPE, project_id: project },
          project: { project_id: project, title: "New Novel",
            open: { kind: "current_chapter", current_chapter_id: CHAPTER } } });
      }
      case `GET /api/v1/projects/${project}`:
        opens.push(request);
        if (titles === undefined) return new Promise<Response>(() => {});
        return jsonResponse({ schema_id: "storyos.query.project.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000199011", project_scope: SCOPE,
        paragraph_first_line: "indented",
        revision: "1",
        project: { project_id: PROJECT, title: "New Novel", open: { kind: "empty" } } });
      case `GET ${P}/manuscript/tree`: return jsonResponse({ project_scope: SCOPE, tree_revision: "1",
        snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000199012", project_scope: SCOPE }, volumes });
      case `GET ${P}/assistance`: return jsonResponse({ ...assistanceFixture, project_scope: SCOPE });
      case `GET ${P}/conversations`: return jsonResponse(noConversations(SCOPE));
      case `GET ${P}/skills`: return jsonResponse({ ...skillsFixture, project_scope: SCOPE, skills: [] });
      default:
        unexpected.push(request);
        throw new Error(`unexpected request: ${request}`);
    }
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const response = await answer(input, init);
    const name = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const sends = sent[name];
    if (sends === undefined) return response;
    sends.push(`${new Headers(init?.headers).get("idempotency-key")} ${String(init?.body)}`);
    if (sends.length === 1 && lost.includes(name)) throw new TypeError("the answer is lost");
    return response;
  };
  return { fetchImpl, creations, opens, sent, unexpected };
}

beforeAll(async () => {
  for (const href of ["/src/writing-workspace.css", "/src/new-project.css"]) {
    const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    await loaded;
  }
});

async function openPage(server: ReturnType<typeof fakeServer>, pathname: string) {
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname }, fetchImpl: server.fetchImpl, cryptoImpl: crypto });
  mountStage1View(loaded.root, loaded);
  return loaded.root;
}

afterEach(() => { document.body.replaceChildren(); });

// The first Volume and Chapter come with Create Project, so the page sends no second command (ADR 0156).
it.each<[string, string[]]>([
  ["one time", []],
  ["one more time after a lost answer of the command", [CREATE]],
])("asks for the first Chapter with the Project %s", async (_name, lost) => {
  const server = fakeServer(undefined, lost);
  const root = await openPage(server, "/");
  await expect.poll(() => root.querySelector('input[name="title"]')).not.toBeNull();
  const title = root.querySelector<HTMLInputElement>('input[name="title"]')!;
  title.value = "New Novel";
  title.form!.requestSubmit();
  await expect.poll(() => server.opens.length).toBe(1);
  expect({
    creations: [...new Set(server.creations.map((first) => JSON.stringify(first)))],
    sends: Object.values(server.sent).map((sends) => [sends.length, new Set(sends).size]),
    opens: server.opens.map((request) => /^GET \/api\/v1\/projects\/[0-9a-f-]{36}$/.test(request)),
    unexpected: server.unexpected,
  }).toEqual({
    opens: [true],
    creations: ['{"volume_title":"第一卷","chapter_title":"第一章"}'],
    // A repeat is the exact request: the same key and the same body, which has the ID of the new Project.
    sends: [[lost.includes(CREATE) ? 2 : 1, 1]],
    unexpected: [],
  });
});

it.each<[string, string[]]>([["no Volume", []], ["a Volume", ["另一卷"]]])(
  "shows a Project with %s and no Chapter as it is", async (_name, volumes) => {
    const server = fakeServer(volumes);
    const root = await openPage(server, `/projects/${PROJECT}`);
    await expect.poll(() => root.dataset.bootState).toBe("empty-project-ready");
    await expect.poll(() => root.querySelector("[data-add-chapter]")).not.toBeNull();
    await expect.poll(() => [...root.querySelectorAll('nav[aria-label="稿件目录"] [data-volume-title]')].map((node) => node.textContent?.trim()))
      .toEqual(volumes);
    root.querySelector<HTMLButtonElement>("[data-add-chapter]")!.click();
    await expect.poll(() => root.querySelector("[data-plus-menu]")).not.toBeNull();
    const append = root.querySelector<HTMLButtonElement>('[data-plus-menu] [data-chapter-placement="append"]')!;
    const createVolume = root.querySelector<HTMLButtonElement>("[data-create-volume-action]")!;
    expect({
      line: [...root.querySelectorAll("p")].some((line) => line.textContent === NO_CHAPTER_LINE),
      append: { disabled: append.disabled, text: append.textContent,
        muted: getComputedStyle(append).color !== getComputedStyle(createVolume).color },
      creations: server.creations, unexpected: server.unexpected,
    }).toEqual({
      line: true,
      // The note of 创建章 gives its place in grey, or the step before it.
      append: volumes.length === 0 ? { disabled: true, text: "创建章请先创建卷", muted: true }
        : { disabled: false, text: `创建章${volumes.at(-1)}末尾`, muted: false },
      creations: [], unexpected: [],
    });
  });
