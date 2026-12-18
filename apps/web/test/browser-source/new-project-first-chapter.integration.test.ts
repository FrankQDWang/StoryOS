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
const OTHER_VOLUME = "018f0000-0000-7001-8000-000000199004";
const P = `/api/v1/projects/${PROJECT}`;
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const NO_CHAPTER_LINE = "还没有章。请在左侧上方的 ＋ 菜单中先创建卷，再创建章。";

/**
 * A Server with no Project. Create Chapter always fails. Create Volume fails with `"unavailable"`. With `"other tab"`,
 * another tab creates a Volume after the first tree read, so Create Volume with the revision of that read conflicts.
 */
function fakeServer(volumeStep: "applied" | "unavailable" | "other tab") {
  const sent: Record<string, { key: string | null; body: unknown }[]> = { volume: [], chapter: [] };
  const record = (command: string, init: RequestInit | undefined) => {
    sent[command]!.push({ key: new Headers(init?.headers).get("idempotency-key"), body: init?.body });
  };
  const unexpected: string[] = [];
  let created = false;
  let revision = 1;
  const volumes: { volume_id: string; title: string; order: string; chapters: [] }[] = [];
  const addVolume = (volumeId: string, title: string) => {
    volumes.push({ volume_id: volumeId, title, order: String(volumes.length + 1), chapters: [] });
    revision += 1;
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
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
        paragraph_first_line: "indented",
        revision: "1",
        project: { project_id: PROJECT, title: "New Novel", open: { kind: "empty" } } });
      case `GET ${P}/manuscript/tree`: {
        const read = jsonResponse({ project_scope: SCOPE, tree_revision: String(revision),
          snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000199012", project_scope: SCOPE }, volumes });
        if (volumeStep === "other tab" && volumes.length === 0) addVolume(OTHER_VOLUME, "另一卷");
        return read;
      }
      case `GET ${P}/assistance`: return jsonResponse({ ...assistanceFixture, project_scope: SCOPE });
      case `GET ${P}/skills`: return jsonResponse({ ...skillsFixture, project_scope: SCOPE, skills: [] });
      case `POST ${P}/anti-forgery-challenges`: return jsonResponse({ nonce: "a".repeat(64),
        expires_at: "2026-12-01T00:00:00.000Z", limit_profile_revision: "storyos.foundation.absolute.v1" });
      case `POST ${P}/volumes`: {
        record("volume", init);
        if (volumeStep === "unavailable") return jsonResponse({ code: "unavailable" }, 503);
        const input = (JSON.parse(String(init?.body)) as { create_volume_input: { expected_tree_revision: string } })
          .create_volume_input;
        if (input.expected_tree_revision !== String(revision)) {
          return jsonResponse({ effect: { kind: "conflicted", reason: "stale_tree_revision" } });
        }
        addVolume(VOLUME, "第一卷");
        return jsonResponse({ effect: { kind: "authoritative_applied", volume_id: VOLUME, title: "第一卷",
          tree_revision: String(revision), order: "1", project_activity_position: "2" } });
      }
      case `POST ${P}/volumes/${VOLUME}/chapters`:
        record("chapter", init);
        return jsonResponse({ code: "unavailable" }, 503);
      default:
        unexpected.push(request);
        throw new Error(`unexpected request: ${request}`);
    }
  };
  // The number of sends of one command, and whether each send has the non-empty key and the body of the first send.
  const sends = (command: string) => {
    const list = sent[command]!;
    const first = list[0];
    return { sends: list.length, exact: first !== undefined && typeof first.key === "string" && first.key.length > 0
      && list.every((send) => send.key === first.key && send.body === first.body) };
  };
  return { fetchImpl, sends, unexpected };
}

beforeAll(async () => {
  for (const href of ["/src/writing-workspace.css", "/src/new-project.css"]) {
    const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    await loaded;
  }
});

// A failed send of an owned command gets one exact retry with the same idempotency key, and no new command (#1990).
it.each([
  { step: "Volume", volumeStep: "unavailable", volumes: [], volume: { sends: 2, exact: true },
    chapter: { sends: 0, exact: false } },
  { step: "conflicted Volume", volumeStep: "other tab", volumes: ["另一卷"], volume: { sends: 1, exact: true },
    chapter: { sends: 0, exact: false } },
  { step: "Chapter", volumeStep: "applied", volumes: ["第一卷"], volume: { sends: 1, exact: true },
    chapter: { sends: 2, exact: true } },
] as const)("opens the new Project as it is when the $step step fails", async ({ volumeStep, volumes, volume, chapter }) => {
  const server = fakeServer(volumeStep);
  document.body.innerHTML = '<main id="app"></main>';
  // The new Project opens at its address in the page of the test, so the test restores its address.
  const startAddress = location.href;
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
    await expect.poll(() => loaded.root.querySelector("[data-plus-menu]")).not.toBeNull();
    const append = loaded.root.querySelector<HTMLButtonElement>('[data-plus-menu] [data-chapter-placement="append"]')!;
    const createVolume = loaded.root.querySelector<HTMLButtonElement>("[data-create-volume-action]")!;
    expect({
      line: [...loaded.root.querySelectorAll("p")].some((line) => line.textContent === NO_CHAPTER_LINE),
      volume: server.sends("volume"),
      chapter: server.sends("chapter"),
      append: { disabled: append.disabled, text: append.textContent,
        muted: getComputedStyle(append).color !== getComputedStyle(createVolume).color },
      unexpected: server.unexpected,
    }).toEqual({
      line: true, volume, chapter,
      // The note of 创建章 gives its place in grey, or the step before it.
      append: volumes.length === 0 ? { disabled: true, text: "创建章请先创建卷", muted: true }
        : { disabled: false, text: `创建章${volumes.at(-1)}末尾`, muted: false },
      unexpected: [],
    });
  } finally {
    history.replaceState(null, "", startAddress);
    document.body.replaceChildren();
  }
});
