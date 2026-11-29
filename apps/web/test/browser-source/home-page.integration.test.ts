import { afterEach, beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { jsonResponse } from "./scenario.ts";

// ADR 0108, section 3 (#1993): the home page has the fonts, the colours, and the spacing of the workspace.

const OWNER = "018f0000-0000-7001-8000-000000000001";
const PROJECTS = [
  ["018f0000-0000-7001-8000-000000199301", "First Novel"],
  ["018f0000-0000-7001-8000-000000199302", "Second Novel"],
  ["018f0000-0000-7001-8000-000000199303", "Third Novel"],
] as const;
const INK = "rgb(35, 34, 30)";
const LINE = "rgb(236, 233, 229)";

beforeAll(async () => {
  // The style sheets of index.html, in its order.
  for (const href of ["/src/writing-workspace.css", "/src/new-project.css", "/src/project-address.css",
    "/src/home-page.css"]) {
    const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    await loaded;
  }
});

afterEach(() => { document.body.replaceChildren(); });

/** Opens the home page of a Server with three Projects, and returns its root and the requests that it did not serve. */
async function openHome() {
  const unexpected: string[] = [];
  const routes = new Map<string, () => Response>([
    ["GET /api/v1/protocol", () => jsonResponse(RELEASE_1_PROTOCOL_PROFILE)],
    ["GET /api/v1/projects", () => jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
      correlation_id: "018f0000-0000-7001-8000-000000199304", owner_user_id: OWNER,
      projects: PROJECTS.map(([projectId, title]) => ({ project_scope: { owner_user_id: OWNER, project_id: projectId },
        title, revision: "1", open: { kind: "empty" } })) })],
  ]);
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const route = routes.get(request);
    if (route !== undefined) return route();
    unexpected.push(request);
    throw new Error(`unexpected request: ${request}`);
  };
  document.body.innerHTML = '<main id="app"></main>';
  const loaded = await loadStoryOSWebState({ documentImpl: document,
    locationImpl: { origin: location.origin, pathname: "/" }, fetchImpl, cryptoImpl: crypto });
  mountStage1View(loaded.root, loaded);
  await expect.poll(() => loaded.root.querySelectorAll("button[data-project-id]").length).toBe(3);
  return { root: loaded.root, unexpected };
}

it("shows the Projects as rows in the look of the workspace, with no ready line", async () => {
  const { root, unexpected } = await openHome();
  const page = root.querySelector<HTMLElement>("section.home-page")!;
  const rows = [...root.querySelectorAll<HTMLElement>(".home-page ul.project-list > li.project-row")];
  const title = rows[0]!.querySelector<HTMLButtonElement>("button[data-project-id]")!;
  const create = root.querySelector<HTMLFormElement>(".home-page form.project-create")!;
  const pageBox = page.getBoundingClientRect();
  const rootBox = root.getBoundingClientRect();
  expect({
    text: root.textContent?.includes("本地写作已就绪"),
    titles: rows.map((row) => row.querySelector("button[data-project-id]")?.textContent),
    column: { width: pageBox.width, centred: Math.abs((pageBox.left - rootBox.left) - (rootBox.right - pageBox.right)) <= 1 },
    title: { font: getComputedStyle(title).fontFamily.startsWith('"Noto Serif SC"'), colour: getComputedStyle(title).color },
    list: getComputedStyle(root.querySelector(".project-list")!).borderTopColor,
    between: getComputedStyle(rows[1]!).borderTopColor,
    create: create.querySelector('input[name="title"]') !== null && create.querySelector('button[type="submit"]') !== null,
    unexpected,
  }).toEqual({
    text: false,
    titles: PROJECTS.map(([, name]) => name),
    column: { width: 560, centred: true },
    title: { font: true, colour: INK },
    list: LINE,
    between: LINE,
    create: true,
    unexpected: [],
  });
});

it("shows the menu of a row on hover, and the rename input in the place of the title", async () => {
  const { root, unexpected } = await openHome();
  const row = root.querySelector<HTMLElement>(".project-row")!;
  const title = row.querySelector<HTMLButtonElement>("button[data-project-id]")!;
  const menu = row.querySelector<HTMLButtonElement>("[data-project-menu]")!;
  const hidden = getComputedStyle(menu).opacity;
  await userEvent.hover(title);
  const shown = getComputedStyle(menu).opacity;
  menu.click();
  await expect.poll(() => root.querySelector("[data-begin-rename-project]")).not.toBeNull();
  root.querySelector<HTMLButtonElement>("[data-begin-rename-project]")!.click();
  await expect.poll(() => row.querySelector('form[data-rename] input[name="rename-title"]')).not.toBeNull();
  const input = row.querySelector<HTMLInputElement>('form[data-rename] input[name="rename-title"]')!;
  expect({ hidden, shown, title: getComputedStyle(title).display,
    input: { value: input.value, font: getComputedStyle(input).fontFamily.startsWith('"Noto Serif SC"') }, unexpected })
    .toEqual({ hidden: "0", shown: "1", title: "none", input: { value: "First Novel", font: true }, unexpected: [] });
  // Escape ends the rename with no request, so the removal of the page at the end of the test sends nothing.
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => getComputedStyle(title).display).not.toBe("none");
});
