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
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// ADR 0110 section 4: the choice button of the model and the Reasoning Effort, its menu, and the kept choice.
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

type Assistance = { model: ProjectAssistanceModel } | "no model" | "failed" | "not available";

/**
 * Opens the panel of 390 px on a fake Server, so that the composer is 350 px wide. `assistance` gives the answer of the
 * assistance read: its model, no model, a failed read, or an assistance that is not available. With `saving`, the
 * automatic save of the editor is in progress until `saved`.
 */
async function openPanel(first: Assistance = { model: MODEL }, setup: { saving?: boolean } = {}) {
  let assistance = first;
  let saving = setup.saving === true;
  const creates: CreateAgentRunRequest[] = [];
  const unexpected: string[] = [];
  const project = `/api/v1/projects/${PROJECT}`;
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const route = `${init?.method ?? "GET"} ${path}`;
    if (route === `GET ${project}/assistance`) {
      if (assistance === "failed") return jsonResponse({ schema_id: "storyos.problem.v1",
        code: "project_store_unavailable", message: "The Project store is unavailable." }, 503);
      const { model: _model, ...noModel } = assistanceFixture;
      return jsonResponse(assistance === "no model" ? { ...noModel, project_scope: scope }
        : assistance === "not available" ? { ...assistanceFixture, project_scope: scope,
          assistance: { ...assistanceFixture.assistance, availability: "unavailable" } }
        : { ...assistanceFixture, project_scope: scope, model: assistance.model });
    }
    if (route === `GET ${project}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope, skills: [SKILL] });
    if (route === `GET ${project}/manuscript/tree`) return jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    if (route === `POST ${project}/anti-forgery-challenges`) return jsonResponse(challengeFixture);
    // The admitted Run of the fake stays queued.
    if (route === `GET ${project}/agent-runs/${createFixture.effect.run_id}`) {
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: createFixture.effect.run_id });
    }
    if (route === `POST ${project}/agent-runs`) {
      creates.push(JSON.parse(String(init?.body)) as CreateAgentRunRequest);
      return jsonResponse({ ...createFixture, project_scope: scope,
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
    expect(unexpected).toEqual([]);
  });
  const render = () => act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, {
      collapsed: false, scheduleRefresh: () => () => {},
      context: { scope, chapterId: CHAPTER, canSubmit: !saving, waitsForSave: saving, baseUrl: location.origin,
        fetchImpl, cryptoImpl: crypto },
    }));
  });
  await render();
  const { host } = panelHost;
  await expect.poll(() => host.querySelector("[data-assistant-availability]")
    ?.getAttribute("data-assistant-availability")).toBe(first === "failed" || first === "not available"
    ? "unavailable" : "available");
  const field = () => host.querySelector<HTMLTextAreaElement>("textarea[name=assistant-message]")!;
  const button = () => host.querySelector<HTMLButtonElement>("[data-model-choice]");
  const menu = () => host.querySelector<HTMLElement>("[data-choice-menu]");
  return {
    host, field, button, menu, creates,
    /** The next assistance reads give `next`. */
    answer: (next: Assistance) => { assistance = next; },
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
        `${line.textContent}${line.getAttribute("aria-checked") === "true" ? " ✓" : ""}`) }),
    /** Sends `text` as a new Run and gives the effort of its create request. */
    send: async (text: string) => {
      await userEvent.type(field(), text);
      await userEvent.click(host.querySelector<HTMLButtonElement>("button.send-button")!);
      await expect.poll(() => creates.length).toBeGreaterThan(0);
      return creates.at(-1)!.create_agent_run_input.reasoning_effort;
    },
  };
}

it.each([["fails", "failed"], ["gives no model", "no model"], ["gives an assistance that is not available",
  "not available"]] as const)("shows no choice button when the assistance read %s", async (_case, assistance) => {
  const panel = await openPanel(assistance);

  expect(panel.view()).toEqual({ button: null, menu: false, skillList: false, lines: [] });
});

it("opens the menu above the composer with the model and each effort of the read in its order, and a click on a value"
  + " selects it and closes the menu", async () => {
  // A value with no label shows as its value text.
  const panel = await openPanel({ model: { ...MODEL, reasoning_efforts: [...MODEL.reasoning_efforts, "xhigh"] } });
  const closed = panel.view();
  await userEvent.click(panel.button()!);
  const opened = panel.view();
  const composer = panel.host.querySelector("form.composer")!.getBoundingClientRect();
  const menu = panel.menu()!.getBoundingClientRect();
  const headings = [...panel.menu()!.querySelectorAll(".choice-heading")].map((heading) => heading.textContent);
  await userEvent.click(panel.menu()!.querySelector<HTMLElement>('[data-effort-option="low"]')!);

  expect({ closed, opened, headings, place: { left: menu.left - composer.left, right: menu.right - composer.right,
    gap: composer.top - menu.bottom }, selected: panel.view() }).toEqual({
    closed: { button: "doubao-seed-2.1-pro · 中", menu: false, skillList: false, lines: [] },
    opened: { button: "doubao-seed-2.1-pro · 中", menu: true, skillList: false,
      lines: ["doubao-seed-2.1-pro ✓", "关闭", "低", "中 ✓", "高", "xhigh"] },
    headings: ["模型", "思考强度"],
    place: { left: 0, right: 0, gap: 4 },
    selected: { button: "doubao-seed-2.1-pro · 低", menu: false, skillList: false, lines: [] },
  });
});

it.each([
  ["the Escape key", async () => { await userEvent.keyboard("{Escape}"); }],
  ["a click outside the menu", async (panel: Awaited<ReturnType<typeof openPanel>>) => {
    await userEvent.click(panel.field());
  }],
  ["a second click on the button", async (panel: Awaited<ReturnType<typeof openPanel>>) => {
    await userEvent.click(panel.button()!);
  }],
] as const)("closes the menu with no change at %s", async (_way, close) => {
  const panel = await openPanel();
  await userEvent.click(panel.button()!);
  await expect.poll(() => panel.view().menu).toBe(true);

  await close(panel);

  await expect.poll(panel.view).toEqual({ button: "doubao-seed-2.1-pro · 中", menu: false, skillList: false, lines: [] });
});

it("never shows the menu and the Skill list at the same time", async () => {
  const panel = await openPanel();
  await userEvent.type(panel.field(), "$");
  await expect.poll(() => panel.view().skillList).toBe(true);
  const typed = panel.view();
  // The click on the button opens the menu, and the Skill list goes.
  await userEvent.click(panel.button()!);
  const opened = panel.view();
  // After the menu closes, the Skill list of the trigger shows again.
  await userEvent.keyboard("{Escape}");
  await expect.poll(() => panel.view().skillList).toBe(true);

  expect([typed, opened, panel.view()].map(({ menu, skillList }) => [menu, skillList]))
    .toEqual([[false, true], [true, false], [false, true]]);
});

it("shows and sends the default effort of the read when the kept value is one that the read does not list", async () => {
  localStorage.setItem(KEPT, "max");
  const panel = await openPanel();
  const shown = panel.view().button;

  expect({ shown, sent: await panel.send("Help.") }).toEqual({ shown: "doubao-seed-2.1-pro · 中", sent: "medium" });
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
      .toEqual({ shown: "doubao-seed-2.1-pro · 中", selected: "doubao-seed-2.1-pro · 低", sent: "low" });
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
  await userEvent.keyboard("{Shift>}{Tab}{/Shift}{Enter}");
  const selected = { ...panel.view(), focus: document.activeElement === panel.button() };
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => panel.view().menu).toBe(true);
  const reopened = focused();
  // The Tab key goes from the last value to the message field, which is outside the menu.
  await userEvent.keyboard("{Tab}{Tab}{Tab}");
  const left = { menu: panel.view().menu, focus: focused() };
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => panel.creates.length).toBe(1);

  expect({ opened, selected, reopened, left, sent: panel.creates[0]!.create_agent_run_input.reasoning_effort })
    .toEqual({
      opened: "medium",
      selected: { button: "doubao-seed-2.1-pro · 低", menu: false, skillList: false, lines: [], focus: true },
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
      .toEqual({ waiting: 0, sent: "low", shown: "doubao-seed-2.1-pro · 高" });
  });

it.each<[string, string | undefined, Assistance, string | undefined, string | null]>([
  ["a model that does not list the selected effort", "high", { model: { ...MODEL, reasoning_efforts: ["low", "medium"],
    default_reasoning_effort: "low" } }, "low", "doubao-seed-2.1-pro · 低"],
  ["another default after no choice", undefined, { model: { ...MODEL, default_reasoning_effort: "low" } }, "low",
    "doubao-seed-2.1-pro · 低"],
  ["no model", "high", "no model", undefined, null],
])("shows and sends the answer of the assistance read of the send when it gives %s",
  async (_case, choice, next, sent, shown) => {
    const panel = await openPanel();
    if (choice !== undefined) await panel.choose(choice);
    panel.answer(next);

    expect({ sent: await panel.send("Help."), shown: panel.view().button }).toEqual({ sent, shown });
  });

it("shows no choice button after the assistance read of a send fails", async () => {
  const panel = await openPanel();
  panel.answer("failed");
  await userEvent.type(panel.field(), "Help.");
  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("button.send-button")!);
  await expect.poll(() => panel.host.querySelector("[role=status]")?.textContent).toBe("无法提交请求，请稍后再试。");

  expect({ button: panel.view().button, creates: panel.creates.length }).toEqual({ button: null, creates: 0 });
});

it("keeps the menu closed at a later send after the assistance read of a send failed while the menu was open",
  async () => {
    const panel = await openPanel({ model: MODEL }, { saving: true });
    panel.answer("failed");
    await userEvent.type(panel.field(), "Help.{Enter}");
    await userEvent.click(panel.button()!);
    await expect.poll(() => panel.view().menu).toBe(true);
    await panel.saved();
    await expect.poll(() => panel.host.querySelector("[role=status]")?.textContent).toBe("无法提交请求，请稍后再试。");
    const failed = panel.view();
    panel.answer({ model: MODEL });
    await userEvent.click(panel.host.querySelector<HTMLButtonElement>("button.send-button")!);
    await expect.poll(() => panel.creates.length).toBe(1);

    expect({ failed, retried: panel.view() }).toEqual({
      failed: { button: null, menu: false, skillList: false, lines: [] },
      retried: { button: "doubao-seed-2.1-pro · 中", menu: false, skillList: false, lines: [] },
    });
  });
