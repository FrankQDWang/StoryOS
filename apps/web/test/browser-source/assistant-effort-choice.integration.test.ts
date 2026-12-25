import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import type { CreateAgentRunRequest, ProjectAssistanceModel, SkillCatalogEntry }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";
import { authorCanSend } from "./send-control.ts";

// ADR 0110: the choice button of the model and the Reasoning Effort, its menu, and the kept choice.
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const MODEL = assistanceFixture.model;
const SKILL: SkillCatalogEntry = { reference: { name: "dialogue-style-guide", package_digest: `sha256:${"a".repeat(64)}` },
  description: "对话风格的用法说明。" };
const KEPT = `reasoning_effort:${OWNER}:${PROJECT}`;

let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
  localStorage.clear();
});

const refusal = (code: string) => jsonResponse({ schema_id: "storyos.problem.v1", code,
  message: "The request was refused." }, 422);

type Assistance = { model: ProjectAssistanceModel } | "failed" | "failed once" | "not available";

/**
 * Opens the panel of 390 px on a fake Server, so that the composer is 350 px wide. `assistance` gives the answer of the
 * assistance read: its model, a failed read, one failed read before `MODEL`, or an assistance that is not available. The
 * fake refuses a new Run with an effort that its last model does not list, and each new Run with an assistance that is
 * not available, as the Server does. With `saving`, the automatic save of the editor is in progress until `saved`.
 * `skills` replaces the one Skill. With `holdCreate`, the request of a new Run gets its answer only after
 * `releaseCreate`.
 */
async function openPanel(first: Assistance = { model: MODEL },
  setup: { saving?: boolean; skills?: SkillCatalogEntry[]; holdCreate?: boolean } = {}) {
  let releaseCreate = () => {};
  const created = setup.holdCreate !== true ? Promise.resolve()
    : new Promise<void>((resolve) => { releaseCreate = resolve; });
  let assistance = first;
  let reads = 0;
  let listed: readonly string[] = MODEL.reasoning_efforts;
  let saving = setup.saving === true;
  const creates: CreateAgentRunRequest[] = [];
  const unexpected: string[] = [];
  const watch = runWatchFake();
  const project = `/api/v1/projects/${PROJECT}`;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const route = `${init?.method ?? "GET"} ${path}`;
    if (route === `GET ${project}/assistance`) {
      const read = assistance;
      reads += 1;
      if (read === "failed once") assistance = { model: MODEL };
      if (read === "failed" || read === "failed once") return jsonResponse({ schema_id: "storyos.problem.v1",
        code: "project_store_unavailable", message: "The Project store is unavailable." }, 503);
      return jsonResponse(read === "not available" ? { ...assistanceFixture, project_scope: scope,
          assistance: { ...assistanceFixture.assistance, availability: "unavailable" } }
        : { ...assistanceFixture, project_scope: scope, model: read.model });
    }
    if (route === `GET ${project}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope,
      skills: setup.skills ?? [SKILL] });
    if (route === `GET ${project}/manuscript/tree`) return jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    if (route === `POST ${project}/anti-forgery-challenges`) return jsonResponse(challengeFixture);
    // The admitted Run of the fake stays queued.
    if (route === `GET ${project}/agent-runs/${createFixture.effect.run_id}`) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id });
    }
    if (route === `GET ${project}/agent-runs/${createFixture.effect.run_id}/watch`) return watch.answer(init);
    // A settled Run reads its research sources. The Run of the fake has none.
    if (route === `GET ${project}/agent-runs/${createFixture.effect.run_id}/research-sources`) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
    }
    if (route === `POST ${project}/agent-runs`) {
      const create = JSON.parse(String(init?.body)) as CreateAgentRunRequest;
      creates.push(create);
      await created;
      if (assistance === "not available") return refusal("assistance_unavailable");
      const effort = create.create_agent_run_input.reasoning_effort;
      if (effort !== undefined && !listed.includes(effort)) return refusal("invalid_request_shape");
      return jsonResponse({ ...createFixture, project_scope: scope,
        correlation_id: create.create_agent_run_input.correlation_id,
        project: { ...createFixture.project, project_id: PROJECT } }, 202);
    }
    unexpected.push(route);
    throw new TypeError(`unexpected request ${route}`);
  };
  const panelHost = openPanelHost();
  // The menu opens above the composer, so the composer has room above it, as at the bottom of the panel.
  panelHost.host.style.cssText = "width: 390px; padding-top: 320px;";
  cleanup.push(async () => {
    await panelHost.close();
    expect({ unexpected, open: watch.open }).toEqual({ unexpected: [], open: 0 });
  });
  const render = () => act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, {
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: !saving, waitsForSave: saving, baseUrl: location.origin,
        fetchImpl, cryptoImpl: crypto },
    }));
  });
  await render();
  const { host } = panelHost;
  await expect.poll(() => host.querySelector("[data-assistant-availability]")
    ?.getAttribute("data-assistant-availability"), { timeout: 3_000 }).toBe(first === "failed" || first === "not available"
    ? "unavailable" : "available");
  const field = () => host.querySelector<HTMLTextAreaElement>("textarea[name=assistant-message]")!;
  const button = () => host.querySelector<HTMLButtonElement>("[data-model-choice]");
  const menu = () => host.querySelector<HTMLElement>("[data-choice-menu]");
  return {
    host, field, button, menu, creates, watch, assistanceReads: () => reads, releaseCreate: () => releaseCreate(),
    /** The next assistance reads give `next`. */
    answer: (next: Assistance) => {
      assistance = next;
      if (typeof next === "object") listed = next.model.reasoning_efforts;
    },
    /** The automatic save ends with no problem. */
    saved: async () => {
      saving = false;
      await render();
    },
    /** Selects `value` in the menu. */
    choose: async (value: string) => {
      await userEvent.click(button()!);
      await userEvent.click(menu()!.querySelector<HTMLElement>(`[data-effort-option="${value}"]`)!);
    },
    /** The text of the button, whether the menu and the Skill list show, and each line of the menu with its mark. */
    view: () => ({ button: button()?.textContent ?? null, menu: menu() !== null,
      skillList: host.querySelector("[data-skill-picker]") !== null,
      lines: [...menu()?.querySelectorAll("[role=menuitemradio]") ?? []].map((line) =>
        [line.querySelector(".menu-label")?.textContent, line.querySelector("small")?.textContent,
          line.getAttribute("aria-checked") === "true" ? "✓" : undefined].filter(Boolean).join(" ")) }),
    /** Sends `text` as a new Run and gives the effort of its create request. */
    send: async (text: string) => {
      await userEvent.type(field(), text);
      await userEvent.click(host.querySelector<HTMLButtonElement>("button.send-button")!);
      await expect.poll(() => creates.length).toBeGreaterThan(0);
      return creates.at(-1)!.create_agent_run_input.reasoning_effort;
    },
  };
}

it.each([["three failed assistance reads", "failed", 3], ["an assistance read that gives not available",
  "not available", 1]] as const)("shows no choice button after %s", async (_case, assistance, reads) => {
  const panel = await openPanel(assistance);

  expect({ ...panel.view(), reads: panel.assistanceReads() })
    .toEqual({ button: null, menu: false, skillList: false, lines: [], reads });
});

// Issue 2623: a panel with no early read of the open tries its own read again.
it("shows the choice button after one failed assistance read", async () => {
  const panel = await openPanel("failed once");

  expect([panel.view().button, panel.assistanceReads()]).toEqual(["豆包 Seed 2.1 Pro 中", 2]);
});

it("opens the menu above the model button with the model and each effort of the read in its order, and a click on a value"
  + " selects it and closes the menu", async () => {
  // A value with no label shows as its value text.
  const panel = await openPanel({ model: { ...MODEL, reasoning_efforts: [...MODEL.reasoning_efforts, "xhigh"] } });
  const closed = panel.view();
  await userEvent.click(panel.button()!);
  const opened = panel.view();
  const composer = panel.host.querySelector("form.composer")!.getBoundingClientRect();
  const button = panel.button()!.getBoundingClientRect();
  const actions = panel.host.querySelector(".composer-actions")!.getBoundingClientRect();
  const menu = panel.menu()!.getBoundingClientRect();
  const headings = [...panel.menu()!.querySelectorAll(".menu-heading")].map((heading) => heading.textContent);
  await userEvent.click(panel.menu()!.querySelector<HTMLElement>('[data-effort-option="low"]')!);

  expect({ closed, opened, headings, place: { width: menu.width, right: menu.right - composer.right,
    gap: button.top - menu.bottom, beside: actions.left - button.right }, selected: panel.view() }).toEqual({
    closed: { button: "豆包 Seed 2.1 Pro 中", menu: false, skillList: false, lines: [] },
    opened: { button: "豆包 Seed 2.1 Pro 中", menu: true, skillList: false,
      lines: ["豆包 Seed 2.1 Pro ✓", "关闭 最快", "低 较快", "中 默认 ✓", "高 想得更久", "xhigh"] },
    headings: ["模型", "思考强度"],
    // The model button is at the right end of the bottom row. The field is empty, so the place of the send button
    // after it is empty.
    place: { width: 232, right: -8, gap: 6, beside: 0 },
    selected: { button: "豆包 Seed 2.1 Pro 低", menu: false, skillList: false, lines: [] },
  });
});

it.each([
  ["the Escape key", async () => { await userEvent.keyboard("{Escape}"); }],
  ["a click outside the menu", async (panel: Awaited<ReturnType<typeof openPanel>>) => {
    // The menu covers the right part of the message field.
    await userEvent.click(panel.field(), { position: { x: 10, y: 10 } });
  }],
  ["a second click on the button", async (panel: Awaited<ReturnType<typeof openPanel>>) => {
    await userEvent.click(panel.button()!);
  }],
] as const)("closes the menu with no change at %s", async (_way, close) => {
  const panel = await openPanel();
  await userEvent.click(panel.button()!);
  await expect.poll(() => panel.view().menu).toBe(true);

  await close(panel);

  await expect.poll(panel.view).toEqual({ button: "豆包 Seed 2.1 Pro 中", menu: false, skillList: false, lines: [] });
});

it("never shows the menu and the Skill list at the same time", async () => {
  const panel = await openPanel();
  await userEvent.type(panel.field(), "$");
  await expect.poll(() => panel.view().skillList).toBe(true);
  const typed = panel.view();
  // The Skill list is 6 px above the composer.
  const gap = panel.host.querySelector("form.composer")!.getBoundingClientRect().top
    - panel.host.querySelector("[data-skill-picker]")!.getBoundingClientRect().bottom;
  // The click on the button opens the menu. It is a click beside the Skill list, so the list closes.
  await userEvent.click(panel.button()!);
  const opened = panel.view();
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => panel.view().menu).toBe(false);
  // A new trigger opens the Skill list again.
  await userEvent.type(panel.field(), " $");
  await expect.poll(() => panel.view().skillList).toBe(true);

  expect({ gap, views: [typed, opened, panel.view()].map(({ menu, skillList }) => [menu, skillList]) })
    .toEqual({ gap: 6, views: [[false, true], [true, false], [false, true]] });
});

it("gives the fill only to the row that the pointer or a key highlighted", async () => {
  // The fill is a value of ui-base.css.
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/ui-base.css" });
  await new Promise((resolve, reject) => {
    styles.onload = resolve;
    styles.onerror = reject;
    document.head.append(styles);
  });
  cleanup.push(async () => styles.remove());
  const fills = (panel: Awaited<ReturnType<typeof openPanel>>) =>
    [...panel.menu()!.querySelectorAll("[data-menu-row]")].filter((row) =>
      getComputedStyle(row).backgroundColor !== "rgba(0, 0, 0, 0)").map((row) => row.textContent);
  const panel = await openPanel();
  await userEvent.click(panel.button()!);
  await expect.poll(() => panel.view().menu).toBe(true);
  const clicked = fills(panel);
  await userEvent.hover(panel.menu()!.querySelector('[data-effort-option="low"]')!);
  await expect.poll(() => fills(panel)).toHaveLength(1);
  const hovered = fills(panel);
  await userEvent.keyboard("{Escape}");
  // The pointer leaves the place of the menu, and the keyboard opens it again.
  await userEvent.hover(panel.field(), { position: { x: 10, y: 10 } });
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => panel.view().menu).toBe(true);

  expect({ clicked, hovered, keyboard: fills(panel) })
    .toEqual({ clicked: [], hovered: ["低较快"], keyboard: ["中默认"] });
});

it("shows at most six Skills and a half in the Skill list, above the composer", async () => {
  const skills = Array.from({ length: 32 }, (_, index) => ({ ...SKILL,
    reference: { ...SKILL.reference, name: `skill-${index}` } }));
  const panel = await openPanel({ model: MODEL }, { skills });
  await userEvent.type(panel.field(), "$");
  await expect.poll(() => panel.view().skillList).toBe(true);
  const list = panel.host.querySelector<HTMLElement>("[data-skill-picker]")!;

  expect({ height: list.getBoundingClientRect().height, gap: panel.host.querySelector("form.composer")!
    .getBoundingClientRect().top - list.getBoundingClientRect().bottom, scrolls: list.scrollHeight > list.clientHeight })
    .toEqual({ height: 226, gap: 6, scrolls: true });
});

it("shows and sends the default effort of the read when the kept value is one that the read does not list", async () => {
  localStorage.setItem(KEPT, "max");
  const panel = await openPanel();
  const shown = panel.view().button;

  expect({ shown, sent: await panel.send("Help.") }).toEqual({ shown: "豆包 Seed 2.1 Pro 中", sent: "medium" });
});

it("shows the default effort and sends the selected effort when the browser refuses each access to localStorage",
  async () => {
    const storage = Object.getOwnPropertyDescriptor(globalThis, "localStorage")!;
    Object.defineProperty(globalThis, "localStorage", { configurable: true,
      get() { throw new DOMException("The access is denied for this document.", "SecurityError"); } });
    cleanup.push(async () => { Object.defineProperty(globalThis, "localStorage", storage); });
    const panel = await openPanel();
    const shown = panel.view().button;
    await panel.choose("low");

    expect({ shown, selected: panel.view().button, sent: await panel.send("Help.") })
      .toEqual({ shown: "豆包 Seed 2.1 Pro 中", selected: "豆包 Seed 2.1 Pro 低", sent: "low" });
  });

it("moves the focus to the selected effort when the menu opens, so that the keyboard selects a value, and closes the"
  + " menu when the focus leaves it", async () => {
  const panel = await openPanel();
  await userEvent.type(panel.field(), "Help.");
  const focused = () => {
    const element = document.activeElement;
    return element?.getAttribute("data-effort-option") ?? element?.tagName.toLowerCase();
  };
  panel.button()!.focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => panel.view().menu).toBe(true);
  const opened = focused();
  await userEvent.keyboard("{ArrowUp}{Enter}");
  const selected = { ...panel.view(), focus: document.activeElement === panel.button() };
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => panel.view().menu).toBe(true);
  const reopened = focused();
  // The menu is one Tab stop, so the Tab key goes from the highlighted value to the message field, outside the menu.
  await userEvent.keyboard("{Tab}");
  const left = { menu: panel.view().menu, focus: focused() };
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => panel.creates.length).toBe(1);

  expect({ opened, selected, reopened, left, sent: panel.creates[0]!.create_agent_run_input.reasoning_effort })
    .toEqual({
      opened: "medium",
      selected: { button: "豆包 Seed 2.1 Pro 低", menu: false, skillList: false, lines: [], focus: true },
      reopened: "low",
      left: { menu: false, focus: "textarea" },
      sent: "low",
    });
});

it("sends the effort of a message that waits for the save, also when the author selects another effort during the wait",
  async () => {
    const panel = await openPanel({ model: MODEL }, { saving: true });
    await panel.choose("low");
    await userEvent.type(panel.field(), "Help.{Enter}");
    await panel.choose("high");
    const waiting = panel.creates.length;
    await panel.saved();
    await expect.poll(() => panel.creates.length).toBe(1);

    expect({ waiting, sent: panel.creates[0]!.create_agent_run_input.reasoning_effort, shown: panel.view().button })
      .toEqual({ waiting: 0, sent: "low", shown: "豆包 Seed 2.1 Pro 高" });
  });

const CURRENT: ProjectAssistanceModel = { ...MODEL, reasoning_efforts: ["low", "medium"],
  default_reasoning_effort: "low" };
const REFUSED = "本次请求未被接收。请检查当前章节和写作助手状态。";
const statusLine = (panel: Awaited<ReturnType<typeof openPanel>>) => panel.host.querySelector("[role=status]")?.textContent;
const sendShown = (panel: Awaited<ReturnType<typeof openPanel>>) => authorCanSend(panel.host);

it("keeps the model button in its place from the click on the arrow until the AgentRun ends", async () => {
  const panel = await openPanel({ model: MODEL }, { holdCreate: true });
  const actions = panel.host.querySelector(".composer-actions")!;
  const control = () => panel.host.querySelector(".composer-actions button")?.getAttribute("aria-label") ?? null;
  await userEvent.type(panel.field(), "Help.");
  await expect.poll(control).toBe("发送");
  const changes: (string | null)[] = [];
  const watcher = new MutationObserver(() => changes.push(actions.getAttribute("data-open")));
  watcher.observe(actions, { attributes: true, attributeFilter: ["data-open"] });
  await userEvent.click(panel.host.querySelector("button.send-button")!);
  await expect.poll(() => panel.creates.length).toBe(1);
  const sending = control();
  panel.releaseCreate();
  await expect.poll(control).toBe("停止");
  await act(async () => {
    panel.watch.last.send({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id,
      status: "cancelled" });
    panel.watch.last.end();
  });
  await expect.poll(() => actions.getAttribute("data-open")).toBe("false");
  watcher.disconnect();

  // The place closes one time, at the end of the work.
  expect({ sending, changes }).toEqual({ sending: null, changes: ["false"] });
});

it("shows the current model after the Server refuses an effort that it does not list, and the next send sends an effort"
  + " that it lists", async () => {
  const panel = await openPanel();
  await panel.choose("high");
  panel.answer({ model: CURRENT });
  const first = await panel.send("Help.");
  await expect.poll(() => panel.view().button).toBe("豆包 Seed 2.1 Pro 低");
  await expect.poll(() => sendShown(panel)).toBe(true);
  const refused = { status: statusLine(panel), text: panel.field().value };
  await userEvent.click(panel.host.querySelector("button.send-button")!);
  await expect.poll(() => panel.creates.length).toBe(2);

  expect({ first, refused, next: panel.creates[1]!.create_agent_run_input.reasoning_effort })
    .toEqual({ first: "high", refused: { status: REFUSED, text: "Help." }, next: "low" });
});

it("keeps the held model when the assistance read after another refusal fails", async () => {
  const panel = await openPanel();
  await panel.choose("high");
  panel.answer({ model: CURRENT });
  panel.answer("failed");
  await panel.send("Help.");
  await expect.poll(() => statusLine(panel)).toBe(REFUSED);
  await expect.poll(() => sendShown(panel)).toBe(true);

  expect(panel.view().button).toBe("豆包 Seed 2.1 Pro 高");
});

it("shows no choice button and no menu after a refused send whose assistance read gave an assistance that is not"
  + " available while the menu was open", async () => {
  const panel = await openPanel({ model: MODEL }, { saving: true });
  panel.answer("not available");
  await userEvent.type(panel.field(), "Help.{Enter}");
  await userEvent.click(panel.button()!);
  await expect.poll(() => panel.view().menu).toBe(true);
  await panel.saved();
  await expect.poll(() => panel.view().button).toBeNull();

  expect(panel.view()).toEqual({ button: null, menu: false, skillList: false, lines: [] });
});
