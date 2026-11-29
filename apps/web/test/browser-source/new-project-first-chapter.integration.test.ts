import { beforeAll, expect, it } from "vitest";

import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { jsonResponse } from "./scenario.ts";

const OWNER = "018f0000-0000-7001-8000-000000199001";
const PROJECT = "018f0000-0000-7001-8000-000000199002";
const VOLUME = "018f0000-0000-7001-8000-000000199003";
const P = `/api/v1/projects/${PROJECT}`;
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const NO_CHAPTER_LINE = "还没有章。请在左侧目录的 ＋ 菜单中先创建卷，再创建章。";

/** A Server with no Project. Create Volume has an effect when `volumeApplied`, and Create Chapter always fails. */
function fakeServer(volumeApplied: boolean) {
  const sent: string[] = [];
  const unexpected: string[] = [];
  let created = false;
  let volume = false;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
    sent.push(request);
    switch (request) {
      case "GET /api/v1/protocol": return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
      case "GET /api/v1/projects": return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000199010", owner_user_id: OWNER,
        projects: created ? [{ project_scope: SCOPE, title: "New Novel", revision: "1", open: { kind: "empty" } }] : [] });
      case "POST /api/v1/anti-forgery-challenges": return jsonResponse({ nonce: "e".repeat(64),
        expires_at: "2026-12-01T00:00:00.000Z", limit_profile_revision: "storyos.foundation.absolute.v1",
        prospective_project_id: PROJECT });
      case "POST /api/v1/projects":
        created = true;
        return jsonResponse({ project_scope: SCOPE,
          project: { project_id: PROJECT, title: "New Novel", open: { kind: "empty" } } });
      case `GET ${P}`: return jsonResponse({ schema_id: "storyos.query.project.response.v1",
        correlation_id: "018f0000-0000-7001-8000-000000199011", project_scope: SCOPE,
        project: { project_id: PROJECT, title: "New Novel", open: { kind: "empty" } } });
      case `GET ${P}/manuscript/tree`: return jsonResponse({ project_scope: SCOPE, tree_revision: volume ? "2" : "1",
        snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000199012", project_scope: SCOPE },
        volumes: volume ? [{ volume_id: VOLUME, title: "第一卷", order: "1", chapters: [] }] : [] });
      case `GET ${P}/assistance`: return jsonResponse({ ...assistanceFixture, project_scope: SCOPE });
      case `GET ${P}/skills`: return jsonResponse({ ...skillsFixture, project_scope: SCOPE, skills: [] });
      case `POST ${P}/anti-forgery-challenges`: return jsonResponse({ nonce: "a".repeat(64),
        expires_at: "2026-12-01T00:00:00.000Z", limit_profile_revision: "storyos.foundation.absolute.v1" });
      case `POST ${P}/volumes`:
        volume = volumeApplied;
        return jsonResponse({ effect: volumeApplied ? { kind: "authoritative_applied", volume_id: VOLUME,
          title: "第一卷", tree_revision: "2", order: "1", project_activity_position: "2" }
          : { kind: "conflicted", reason: "stale_tree_revision" } });
      case `POST ${P}/volumes/${VOLUME}/chapters`: return jsonResponse({ code: "unavailable" }, 503);
      default:
        unexpected.push(request);
        throw new Error(`unexpected request: ${request}`);
    }
  };
  return { fetchImpl, sent, unexpected };
}

beforeAll(async () => {
  for (const href of ["/src/writing-workspace.css", "/src/new-project.css"]) {
    const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    await loaded;
  }
});

it.each([
  { step: "Volume", volumeApplied: false, volumes: [], chapterPosts: 0 },
  // The owned command sends the failed Create Chapter one more time with the same idempotency key, and no new command.
  { step: "Chapter", volumeApplied: true, volumes: ["第一卷"], chapterPosts: 2 },
])("opens the new Project as it is when the $step step fails", async ({ volumeApplied, volumes, chapterPosts }) => {
  const server = fakeServer(volumeApplied);
  document.body.innerHTML = '<main id="app"></main>';
  try {
    const loaded = await loadStoryOSWebState({ documentImpl: document,
      locationImpl: { origin: location.origin, pathname: "/" }, fetchImpl: server.fetchImpl, cryptoImpl: crypto });
    mountStage1View(loaded.root, loaded);
    await expect.poll(() => loaded.root.querySelector('input[name="title"]')).not.toBeNull();
    const title = loaded.root.querySelector<HTMLInputElement>('input[name="title"]')!;
    title.value = "New Novel";
    title.form!.requestSubmit();
    await expect.poll(() => loaded.root.dataset.bootState).toBe("empty-project-ready");
    const tree = loaded.root.querySelector('nav[aria-label="稿件目录"]')!;
    await expect.poll(() => [...tree.querySelectorAll("[data-volume-title]")].map((node) => node.textContent?.trim()))
      .toEqual(volumes);
    loaded.root.querySelector<HTMLButtonElement>("[data-add-chapter]")!.click();
    await expect.poll(() => loaded.root.querySelector(".chapter-creation-menu")).not.toBeNull();
    const append = loaded.root.querySelector<HTMLButtonElement>('.chapter-creation-menu [data-chapter-placement="append"]')!;
    const createVolume = loaded.root.querySelector<HTMLButtonElement>("[data-create-volume-action]")!;
    expect({
      line: [...loaded.root.querySelectorAll("p")].some((line) => line.textContent === NO_CHAPTER_LINE),
      volumePosts: server.sent.filter((request) => request === `POST ${P}/volumes`).length,
      chapterPosts: server.sent.filter((request) => request.endsWith("/chapters")).length,
      append: { disabled: append.disabled, text: append.textContent,
        muted: getComputedStyle(append).color !== getComputedStyle(createVolume).color },
      unexpected: server.unexpected,
    }).toEqual({
      line: true, volumePosts: 1, chapterPosts,
      append: volumes.length === 0 ? { disabled: true, text: "创建章（请先创建卷）", muted: true }
        : { disabled: false, text: "创建章", muted: false },
      unexpected: [],
    });
  } finally {
    document.body.replaceChildren();
  }
});
