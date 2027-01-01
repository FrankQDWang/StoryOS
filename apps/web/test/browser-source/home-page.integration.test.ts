import { afterEach, beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { recordPages } from "./at-click-support.ts";
import { baseColour } from "./base-colour.ts";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import { createBrowserScenario, jsonResponse } from "./scenario.ts";
import { shortLimits } from "./undo-decision-page.ts";

// #1993: the home page has the fonts, the colours, and the spacing of the workspace.

const OWNER = "018f0000-0000-7001-8000-000000000001";
const PROJECTS = [
  ["018f0000-0000-7001-8000-000000199301", "First Novel"],
  ["018f0000-0000-7001-8000-000000199302", "Second Novel"],
  ["018f0000-0000-7001-8000-000000199303", "Third Novel"],
] as const;
// The colours of ui-base.css, which `beforeAll` reads from their variables.
let INK: string, LINE_STRONG: string, MUTED: string, CANVAS: string, HOVER: string, FAINT: string;
// The system font gives the Latin letters and the digits, then PingFang SC gives the Chinese text.
const INTERFACE_FONT = ["-apple-system", '"PingFang SC"'];
// The default font of the manuscript, 宋体.
const MANUSCRIPT_FONT = '"Songti SC"';

beforeAll(async () => {
  // The style sheets of index.html, in its order.
  for (const href of ["/src/writing-workspace.css", "/src/new-project.css", "/src/home-page.css"]) {
    const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href });
    const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
    document.head.append(styles);
    await loaded;
  }
  INK = baseColour("--ink");
  LINE_STRONG = baseColour("--line-strong");
  MUTED = baseColour("--muted");
  CANVAS = baseColour("--canvas");
  HOVER = baseColour("--fill");
  FAINT = baseColour("--faint");
});

afterEach(() => { document.body.replaceChildren(); });

/** The vertical centre of `element` on the screen. */
function centre(element: Element): number {
  const box = element.getBoundingClientRect();
  return box.top + box.height / 2;
}

/**
 * Opens the home page of a Server with three Projects, and returns its root and the requests that it did not serve.
 * With `holdOpen`, the Server also serves the read of the first Project, which does not end, so its open stays in
 * progress. With `failing`, the network refuses its one request after `gate`, and `sent` has the request. With
 * `holdRename`, the rename of the first Project does not end.
 */
async function openHome(holdOpen = false, failing?: { request: string; gate: Promise<void>; answer?: () => Response }, holdRename = false) {
  const unexpected: string[] = [];
  /** The commands of the creates. */
  const commands: { key: string | null; project: string; title: string }[] = [];
  const listed = new Map<string, string>(PROJECTS);
  const sent: string[] = [];
  const routes = new Map<string, () => Response | Promise<Response>>([
    ["GET /api/v1/protocol", () => jsonResponse(RELEASE_1_PROTOCOL_PROFILE)],
    ["GET /api/v1/projects", () => jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
      correlation_id: "018f0000-0000-7001-8000-000000199304", owner_user_id: OWNER,
      projects: [...listed].map(([projectId, title]) => ({ project_scope: { owner_user_id: OWNER, project_id: projectId },
        title, revision: "1", open: { kind: "empty" }, archived: false })) })],
  ]);
  if (holdRename) {
    routes.set(`PATCH /api/v1/projects/${PROJECTS[0][0]}`, () => new Promise<Response>(() => {}));
  }
  if (holdOpen) routes.set(`GET /api/v1/projects/${PROJECTS[0][0]}`, () => new Promise<Response>(() => {}));
  if (failing !== undefined) {
    routes.set(failing.request, async () => {
      sent.push(failing.request);
      await failing.gate;
      if (failing.answer !== undefined) return failing.answer();
      throw new TypeError("Failed to fetch");
    });
  }
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    if (request === "POST /api/v1/projects") {
      const body = JSON.parse(String(init?.body)) as { prospective_project_id: string; create_project_input: { title: string } };
      commands.push({ key: new Headers(init?.headers).get("idempotency-key"), project: body.prospective_project_id,
        title: body.create_project_input.title });
    }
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
  return { root: loaded.root, unexpected, sent, commands, routes, listed };
}

it("shows the Projects as rows in the look of the workspace, with no ready line", async () => {
  const { root, unexpected } = await openHome();
  const page = root.querySelector<HTMLElement>("section.home-page")!;
  const rows = [...root.querySelectorAll<HTMLElement>(".home-page ul.project-list > li.project-row")];
  const title = rows[0]!.querySelector<HTMLButtonElement>("button[data-project-id]")!;
  const create = root.querySelector<HTMLFormElement>(".home-page form.project-create")!;
  const style = (selector: string) => getComputedStyle(root.querySelector(selector)!);
  const pageBox = page.getBoundingClientRect();
  const rootBox = root.getBoundingClientRect();
  expect({
    text: root.textContent?.includes("本地写作已就绪"),
    titles: rows.map((row) => row.querySelector("button[data-project-id]")?.textContent),
    column: { width: pageBox.width, centred: Math.abs((pageBox.left - rootBox.left) - (rootBox.right - pageBox.right)) <= 1 },
    heading: style(".home-page h1").fontFamily.startsWith(MANUSCRIPT_FONT),
    interface: style(".project-create label").fontFamily.split(", ").filter((name) => INTERFACE_FONT.includes(name)),
    title: { font: getComputedStyle(title).fontFamily.startsWith(MANUSCRIPT_FONT), colour: getComputedStyle(title).color },
    rows: rows.map((row) => row.getBoundingClientRect().height >= 44),
    list: style(".project-list").borderTopColor,
    between: getComputedStyle(rows[1]!).borderTopColor,
    create: {
      // The button is beside the input, on its line.
      beside: Math.abs(create.querySelector("button")!.getBoundingClientRect().bottom
        - create.querySelector("input")!.getBoundingClientRect().bottom) <= 1,
      label: style(".project-create label").color,
      input: style('.project-create input[name="title"]').borderTopColor,
      button: { background: style(".project-create button").backgroundColor, colour: style(".project-create button").color },
    },
    unexpected,
  }).toEqual({
    text: false,
    titles: PROJECTS.map(([, name]) => name),
    column: { width: 560, centred: true },
    heading: true,
    interface: INTERFACE_FONT,
    title: { font: true, colour: INK },
    rows: [true, true, true],
    list: LINE_STRONG,
    between: LINE_STRONG,
    create: { beside: true, label: MUTED, input: LINE_STRONG,
      button: { background: INK, colour: CANVAS } },
    unexpected: [],
  });
});

it("shows the menu of a row on keyboard focus and on hover, and the rename input in the place of the title", async () => {
  const { root, unexpected } = await openHome();
  const row = root.querySelector<HTMLElement>(".project-row")!;
  const title = row.querySelector<HTMLButtonElement>("button[data-project-id]")!;
  const menu = row.querySelector<HTMLButtonElement>("[data-project-menu]")!;
  // An earlier step or test can leave the pointer over the row. Move it to the heading, outside each row (#2013).
  await userEvent.hover(root.querySelector(".home-page h1")!);
  await expect.poll(() => root.querySelector(".project-row:hover")).toBeNull();
  const hidden = { menu: getComputedStyle(menu).opacity, row: getComputedStyle(row).backgroundColor };
  title.focus();
  await userEvent.keyboard("{Tab}");
  const focused = { active: document.activeElement === menu, menu: getComputedStyle(menu).opacity };
  menu.blur();
  await userEvent.hover(title);
  const hovered = { menu: getComputedStyle(menu).opacity, row: getComputedStyle(row).backgroundColor };
  menu.click();
  await expect.poll(() => root.querySelector("[data-begin-rename-project]")).not.toBeNull();
  root.querySelector<HTMLButtonElement>("[data-begin-rename-project]")!.click();
  await expect.poll(() => row.querySelector('form[data-rename] input[name="rename-title"]')).not.toBeNull();
  const input = row.querySelector<HTMLInputElement>('form[data-rename] input[name="rename-title"]')!;
  const renaming = { title: getComputedStyle(title).display, value: input.value, selected: getSelection()!.toString(),
    font: getComputedStyle(input).fontFamily.startsWith(MANUSCRIPT_FONT),
    wide: input.getBoundingClientRect().width > row.getBoundingClientRect().width / 2,
    // The menu stays on the line of the input.
    inline: Math.abs(centre(menu) - centre(input)) <= 2 };
  // Escape ends the rename with no request.
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => getComputedStyle(title).display).not.toBe("none");
  expect({ hidden, focused, hovered, renaming, unexpected }).toEqual({
    hidden: { menu: "0", row: "rgba(0, 0, 0, 0)" },
    focused: { active: true, menu: "1" },
    hovered: { menu: "1", row: HOVER },
    renaming: { title: "none", value: "First Novel", selected: "First Novel", font: true, wide: true, inline: true },
    unexpected: [],
  });
});

it("keeps the ⋯ of a row while its menu is open, and shows its name at hover", async () => {
  const { root } = await openHome();
  const row = root.querySelector<HTMLElement>(".project-row")!;
  const menu = row.querySelector<HTMLButtonElement>("[data-project-menu]")!;
  await userEvent.hover(root.querySelector(".home-page h1")!);
  await expect.poll(() => root.querySelector(".project-row:hover")).toBeNull();
  row.querySelector<HTMLButtonElement>("button[data-project-id]")!.focus();
  await userEvent.keyboard("{Tab}");
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => root.querySelector("[data-project-actions]")).not.toBeNull();

  expect({ inMenu: document.activeElement?.closest("[data-project-actions]") !== null,
    shown: getComputedStyle(menu).opacity, name: menu.getAttribute("aria-label") }).toEqual({ inMenu: true, shown: "1",
    name: "项目菜单" });
});

it("shows 恢复 and the delete of an archived Project as disabled while its archive waits", async () => {
  const { root, unexpected } = await openHome(false, undefined, true);
  const id = PROJECTS[0][0];
  await beginTreeAction(root, `div[data-project-id="${id}"]`, "[data-archive-project]");
  root.querySelector<HTMLButtonElement>(`div[data-project-id="${id}"] [data-archive-project]`)!.click();
  await expect.poll(() => root.querySelector(`[data-archived-project-id="${id}"]`)).not.toBeNull();
  const row = root.querySelector(`[data-archived-project-id="${id}"]`)!.parentElement!;
  const buttons = [row.querySelector<HTMLButtonElement>("[data-restore-project]")!,
    row.querySelector<HTMLButtonElement>("[data-delete-project]")!];
  await expect.poll(() => buttons.map((button) => button.disabled)).toEqual([true, true]);
  expect({ buttons: buttons.map((button) => [getComputedStyle(button).color, getComputedStyle(button).cursor]),
    unexpected }).toEqual({ buttons: [[FAINT, "default"], [FAINT, "default"]], unexpected: [] });
});

it("shows the title buttons and the create button as disabled while a Project opens", async () => {
  const { root, unexpected } = await openHome(true);
  const titles = [...root.querySelectorAll<HTMLButtonElement>(".project-row > button[data-project-id]")];
  const create = root.querySelector<HTMLButtonElement>(".project-create button")!;
  const look = () => ({
    titles: titles.map((title) => ({ disabled: title.disabled, colour: getComputedStyle(title).color,
      cursor: getComputedStyle(title).cursor })),
    create: { disabled: create.disabled, background: getComputedStyle(create).backgroundColor,
      colour: getComputedStyle(create).color, cursor: getComputedStyle(create).cursor },
  });
  const before = look();
  titles[0]!.click();
  await expect.poll(() => create.disabled).toBe(true);
  expect({ before, waiting: look(), unexpected }).toEqual({
    before: { titles: titles.map(() => ({ disabled: false, colour: INK, cursor: "pointer" })),
      create: { disabled: false, background: INK, colour: CANVAS, cursor: "pointer" } },
    waiting: { titles: titles.map(() => ({ disabled: true, colour: FAINT, cursor: "default" })),
      create: { disabled: true, background: INK, colour: FAINT, cursor: "default" } },
    unexpected: [],
  });
});

const OPEN = `GET /api/v1/projects/${PROJECTS[0][0]}`;
const CREATE = "POST /api/v1/projects";
const FAILED = "创建未确认，标题已保留。请按 Enter 重试。";
const titleField = (root: HTMLElement) => root.querySelector<HTMLInputElement>(".project-create input[name=title]")!;
const press = (root: HTMLElement, name: string) => {
  if (name === "an open") root.querySelector<HTMLButtonElement>(".project-row > button[data-project-id]")!.click();
  else {
    titleField(root).value = "New Novel";
    root.querySelector<HTMLButtonElement>(".project-create button")!.click();
  }
};
const homeSentence = (root: HTMLElement) => root.querySelector(".project-create + [data-home-opening]")?.textContent ?? null;

// Issue 2576: a request with no answer ends the wait, as a failed one does.
it.each([["an open", OPEN], ["a create", CREATE]])("ends %s that gets no answer", async (name, request) => {
  shortLimits();
  const { root, sent, unexpected } = await openHome(false, { request, gate: new Promise<void>(() => {}) });
  press(root, name);
  await expect.poll(() => name === "an open" ? root.querySelector("h1")?.textContent : homeSentence(root))
    .toBe(name === "an open" ? "StoryOS 无法打开项目" : FAILED);
  expect({ sent: sent.filter((item) => item === request), unexpected }).toEqual({ sent: [request, request], unexpected: [] });
});

// ADR 0123: one sentence below the create form from the click until the open or the create ends.
it.each([
  { name: "an open", sentence: "正在打开项目…", first: OPEN, after: null },
  { name: "a create", sentence: "正在创建项目…", first: CREATE, after: FAILED },
])("shows one sentence below the create form during $name", async ({ name, sentence, first, after }) => {
  let fail!: () => void;
  const { root, unexpected, sent } = await openHome(false, { request: first,
    gate: new Promise<void>((resolve) => { fail = resolve; }) });
  const pages = recordPages(() => homeSentence(root));
  press(root, name);
  await expect.poll(() => sent).toEqual([first]);
  expect(homeSentence(root)).toBe(sentence);
  fail();
  await expect.poll(() => homeSentence(root)).toBe(after);
  expect({ pages: pages.stop(), heading: root.querySelector("h1")?.textContent, unexpected })
    .toEqual({ pages: [null, sentence, after], heading: name === "an open" ? "StoryOS 无法打开项目" : "StoryOS", unexpected: [] });
});

const CREATED = "018f0000-0000-7001-8000-000000199309";
const loses = () => { throw new TypeError("Failed to fetch"); };
const problem = (status: number, code: string) => jsonResponse({ schema_id: "storyos.problem.v1", code, message: "No." }, status);
const creates = () => jsonResponse({ project_scope: { owner_user_id: OWNER, project_id: CREATED } });
/**
 * Issue 2648: the page keeps the title. Enter sends the same command when the Server can have the Project, so it makes no
 * second one. `stores`: the Server has the Project after the create. `openFails`: this read of its open gets no answer.
 */
it.each<{ name: string; answer: () => Response; stores?: true; openFails?: string; sentence?: string; title?: string; same: boolean }>([
  { name: "a lost answer", answer: loses, stores: true, same: true },
  { name: "a create, when the read of its Project fails", answer: creates, stores: true, openFails: `GET /api/v1/projects/${CREATED}`, same: true },
  { name: "a create, when the read of the protocol fails", answer: creates, stores: true, openFails: "GET /api/v1/protocol", same: true },
  { name: "an answer that the Server cannot give again", answer: () => problem(409, "historical_acknowledgement_unavailable"), stores: true,
    sentence: "原始回复无法恢复。请刷新后查看当前结果。", same: true },
  { name: "a lost answer and a new title", answer: loses, title: "Other Novel", same: false },
  { name: "a refusal", answer: () => problem(422, "invalid_request"), sentence: "本次请求未能执行。", same: false },
])("keeps the home page and the title of a create after $name, and Enter creates again", async ({ answer, stores, openFails,
  sentence = FAILED, title = "New Novel", same }) => {
  const { root, sent, commands, unexpected, routes, listed } = await openHome(false, { request: CREATE, gate: Promise.resolve(),
    answer: () => {
      if (stores) listed.set(CREATED, "New Novel");
      // The open reads the Project beside the protocol.
      routes.set(`GET /api/v1/projects/${CREATED}`, () => jsonResponse(createBrowserScenario().project));
      if (openFails !== undefined) routes.set(openFails, () => { failed.push(openFails); return loses(); });
      return answer();
    } });
  const failed: string[] = [];
  await userEvent.click(titleField(root));
  await userEvent.keyboard("New Novel");
  await userEvent.click(root.querySelector(".project-create button")!);
  await expect.poll(() => [homeSentence(root), titleField(root).value, document.activeElement === titleField(root),
    root.querySelector<HTMLButtonElement>(".project-create button")!.disabled]).toEqual([sentence, "New Novel", true, false]);
  // The page read the list after the create, so the author sees a Project that the Server has.
  await expect.poll(() => root.querySelectorAll(`button[data-project-id="${CREATED}"]`).length).toBe(stores ? 1 : 0);
  const before = sent.length;
  await userEvent.clear(titleField(root));
  await userEvent.keyboard(`${title}{Enter}`);
  await expect.poll(() => [sent.length > before, homeSentence(root)]).toEqual([true, sentence]);
  const [first, last] = [commands[0], commands.at(-1)];
  expect({ same: JSON.stringify(first) === JSON.stringify(last), title: last?.title, keys: first?.key === last?.key,
    failed: [...new Set(failed)], unexpected }).toEqual({ same, title, keys: same, failed: openFails === undefined ? [] : [openFails],
    unexpected: [] });
});
