import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { digestCreateAgentRun } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { CreateAgentRunRequest, SkillCatalogEntry, SkillUseInspect, SteerAgentRunRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import { addDraftReferences } from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// ADR 0089 sections 5, 7, and 8 and ADR 0108 section 1: the author selects Skills with the $ or / picker, Enter sends
// the message, and no view shows a digest.
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const CONVERSATION = agentRunFixture.conversation_id;
const RUN_IN_PROGRESS = "018f0000-0000-7001-8000-000000000c81";
const RUNS = ["018f0000-0000-7001-8000-000000000c82", "018f0000-0000-7001-8000-000000000c83"];
const UNAVAILABLE = "所选技能现在不可用，消息没有发送。请重新选择技能，或直接发送。";
const skill = (name: string, digit: string): SkillCatalogEntry => ({
  // The description does not have the name, so that a match by the name is not a match by the description.
  reference: { name, package_digest: `sha256:${digit.repeat(64)}` }, description: `第 ${digit} 个技能的用法说明。` });
const DIALOGUE = skill("dialogue-style-guide", "a");
const COMMS = skill("internal-comms", "b");
const reference: ChapterTextReference = { kind: "chapter_text", chapter_id: CHAPTER,
  base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
  start: { manuscript_block_id: BLOCK, offset: 0 }, end: { manuscript_block_id: BLOCK, offset: 4 } };
const REFERENCE_LABEL = "第 1 章 渡口（第 1 段）";
const addReference = () => addDraftReferences(scope, [{ reference, moved: false,
  label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1, last: 1 } } }]);

/** The create input that the panel sends for a message of a new Conversation. */
const createInput = (text: string, extra: Record<string, unknown>, correlationId: unknown) => ({
  conversation: { kind: "new" }, author_message: { text }, instruction: { kind: "absent" },
  cause: { kind: "author_request" },
  client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
  security_policy_revision: "storyos.web-security-policy.release-1.v1", correlation_id: correlationId,
  working_target: { kind: "current_chapter", chapter_id: CHAPTER }, ...extra,
});

/** The body of one command or challenge request. */
type Post = { route: string;
  body: Partial<CreateAgentRunRequest & SteerAgentRunRequest> & { canonical_command_digest?: unknown } };
let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup) await step();
  cleanup = [];
  sessionStorage.clear();
});

/**
 * Opens the panel on a fake Server. `skills` is the answer of listSkills, `claimed` stores a Run in
 * progress, and `create` gives the answer of each createAgentRun in order (the default admits the Run).
 */
async function openPanel(setup: { skills?: SkillCatalogEntry[] | "failed"; claimed?: boolean; holdCreate?: boolean;
  create?: Array<"unavailable" | "refused">; uses?: SkillUseInspect[] } = {}) {
  if (setup.claimed === true) {
    seedProseRequest({
      scope, message: "Help with this passage.", chapterId: CHAPTER,
      correlationId: "018f0000-0000-7001-8000-000000000c84", idempotencyKey: "018f0000-0000-7001-8000-000000000c85",
      snapshotId: "018f0000-0000-7001-8000-000000000c86", runId: RUN_IN_PROGRESS, conversationId: CONVERSATION });
  }
  const posts: Post[] = [];
  const replies = [...setup.create ?? []];
  let skillReads = 0;
  let created = 0;
  // `holdCreate` holds the answer of the first createAgentRun until `release`.
  let release = () => {};
  const held = setup.holdCreate === true ? new Promise<void>((resolve) => { release = resolve; }) : undefined;
  const advisory = { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000000c87", selected: true,
    text: "Keep the second sentence.", continuation: { kind: "absent" } };
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path.endsWith("/assistance")) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (path.endsWith("/skills")) {
      skillReads += 1;
      return setup.skills === "failed" ? jsonResponse({ code: "service_unavailable" }, 503)
        : jsonResponse({ ...skillsFixture, project_scope: scope, skills: setup.skills ?? [DIALOGUE, COMMS] });
    }
    if (path.endsWith("/manuscript/tree")) return jsonResponse({ ...treeFixture, project_scope: scope,
      snapshot: { ...treeFixture.snapshot, project_scope: scope } });
    if (init?.method === "GET") {
      const runId = path.split("/").at(-1)!;
      const inProgress = runId === RUN_IN_PROGRESS && !posts.some((post) => post.route === "steering-inputs");
      // The Run read of the first admitted Run gives `uses`.
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: runId,
        status: inProgress ? "claimed" : "completed", decision: inProgress ? { kind: "absent" } : advisory,
        ...runId === RUNS[0] && setup.uses !== undefined ? { skill_uses: setup.uses } : {} });
    }
    posts.push({ route: path.split("/").at(-1)!, body: JSON.parse(String(init?.body)) as Post["body"] });
    if (path.endsWith("/anti-forgery-challenges")) return jsonResponse(challengeFixture);
    if (path.endsWith("/steering-inputs")) return jsonResponse({ ...steerFixture, project_scope: scope,
      receipt: { ...steerFixture.receipt, project_scope: scope }, effect: { kind: "conflicted", reason: "terminal_run" } });
    if (held !== undefined && created === 0) await held;
    const reply = replies.shift();
    if (reply === "unavailable") return jsonResponse({ code: "skill_selection_unavailable" }, 422);
    if (reply === "refused") return jsonResponse({ code: "invalid_request_shape" }, 422);
    const runId = RUNS[created++]!;
    return jsonResponse({ ...createFixture, project_scope: scope, effect: { ...createFixture.effect, run_id: runId } }, 202);
  };
  const panelHost = openPanelHost();
  const host = panelHost.host;
  const settle = async () => {
    for (let turn = 0; turn < 40; turn += 1) await act(async () => { await Promise.resolve(); });
  };
  const mount = async () => {
    await act(async () => {
      panelHost.root.render(createElement(WritingAssistantPanel, {
        collapsed: false, scheduleRefresh: () => () => {},
        context: { scope, chapterId: CHAPTER, canSubmit: true, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
      }));
    });
    await settle();
  };
  cleanup.push(() => panelHost.close());
  await mount();
  const field = () => host.querySelector("textarea")!;
  const panel = {
    posts,
    release: () => release(),
    skillReads: () => skillReads,
    /** Types with the trusted keyboard of the browser. */
    type: async (text: string) => {
      field().focus();
      await applyTrustedInput({ operation: "insert_text", text });
      await settle();
    },
    enter: async () => {
      field().focus();
      await applyTrustedInput({ operation: "enter" });
      await settle();
    },
    /**
     * Presses keys with the trusted keyboard of the browser, in the syntax of `userEvent.keyboard`. The browser
     * changes the text before the press ends. The test waits for each other result.
     */
    press: async (keys: string) => {
      field().focus();
      await userEvent.keyboard(keys);
    },
    /** Dispatches a key that the page makes, and gives true when a handler stopped its default. */
    key: async (key: string, isComposing = false, keyCode?: number) => {
      const event = new KeyboardEvent("keydown", { key, isComposing, bubbles: true, cancelable: true });
      // The constructor of the browser ignores a key code.
      if (keyCode !== undefined) Object.defineProperty(event, "keyCode", { value: keyCode });
      await act(async () => { field().dispatchEvent(event); });
      return event.defaultPrevented;
    },
    click: async (selector: string) => {
      await act(async () => {
        const target = host.querySelector<HTMLElement>(selector)!;
        target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
        target.click();
      });
      await settle();
    },
    send: async () => {
      await act(async () => { host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
      await settle();
    },
    /** A reload keeps `sessionStorage` and starts a new page. */
    reload: async () => {
      await panelHost.reload();
      await mount();
    },
    /** The outcome sentence and the Skill lines of each turn, each Skill list as its label and the number of
     * elements in it that are not a line, and whether a digest shows. */
    skillTurns: () => ({
      turns: [...host.querySelectorAll("[data-assistant-history-run], [data-assistant-current-run]")].map((section) =>
        [...section.querySelectorAll(".assistant-result, [data-assistant-skill-uses] li")]
          .map((line) => line.textContent)),
      lists: [...host.querySelectorAll("[data-assistant-skill-uses]")].map((list) =>
        [list.getAttribute("aria-label"), list.querySelectorAll(":scope > :not(li), li *").length]),
      digestShown: panel.view().digestShown,
    }),
    view: () => {
      const picker = host.querySelector("[data-skill-picker]");
      const labels = (selector: string) => [...host.querySelectorAll(`${selector} [data-sent-reference-label], `
        + `${selector} [data-sent-skill-label]`)].map((label) => label.textContent);
      return {
        picker: picker === null ? null : {
          role: picker.getAttribute("role"), label: picker.getAttribute("aria-label"),
          options: [...picker.querySelectorAll("[role=option]")].map((option) =>
            [...option.children].map((part) => part.textContent)),
          active: picker.querySelector("[aria-selected=true]")?.id ?? null,
        },
        activeDescendant: field().getAttribute("aria-activedescendant"),
        focused: document.activeElement === field(),
        text: field().value,
        chips: [...host.querySelectorAll("[data-skill-chip]")].map((chip) =>
          [chip.querySelector(".reference-label")?.textContent, chip.querySelector("button")?.getAttribute("aria-label")]),
        references: host.querySelectorAll("[data-selection-reference-label]").length,
        current: host.querySelector("[data-assistant-current-run]") === null ? null : labels("[data-assistant-current-run]"),
        history: [...host.querySelectorAll("[data-assistant-history-run]")].map((section) =>
          [...section.querySelectorAll("[data-sent-reference-label], [data-sent-skill-label]")]
            .map((label) => label.textContent)),
        status: host.querySelector("[role=status]")?.textContent ?? null,
        digestShown: (host.textContent ?? "").includes("sha256:")
          || (host.textContent ?? "").includes("a".repeat(64)),
      };
    },
  };
  return panel;
}

it.each([
  ["a $ at the start of the message", {}, "$", true],
  ["a ￥ after white space", {}, "Help ￥", true],
  ["a $ after a letter", {}, "US$", false],
  ["a / at the start of the message", {}, "/", true],
  ["a / after a space", {}, "Help /", true],
  ["a / after a line feed", {}, "Help\n/", true],
  ["a / after a letter", {}, "and/or", false],
  ["a / after a tab", {}, "Help\t/", false],
  ["an empty Skill list", { skills: [] }, "$", false],
  ["a failed read of the Skills", { skills: "failed" as const }, "$", false],
  ["a steering message for a Run in progress", { claimed: true }, "$", false],
])("opens the picker for %s: %s", async (_, setup, text, open) => {
  const panel = await openPanel(setup);
  await panel.type(text);

  expect({ open: panel.view().picker !== null, text: panel.view().text }).toEqual({ open, text });
});

it("lists the name and the description of each Skill and filters the entries by a part of the name", async () => {
  const panel = await openPanel();
  await panel.type("$");
  const all = panel.view();
  await panel.type("comm");
  const filtered = panel.view().picker;
  await panel.type("x");

  expect({ all: { picker: all.picker, activeDescendant: all.activeDescendant, digestShown: all.digestShown },
    filtered, none: panel.view().picker, reads: panel.skillReads() }).toEqual({
    all: { picker: { role: "listbox", label: "选择技能", active: "skill-option-dialogue-style-guide",
      options: [["dialogue-style-guide", DIALOGUE.description], ["internal-comms", COMMS.description]] },
    activeDescendant: "skill-option-dialogue-style-guide", digestShown: false },
    filtered: { role: "listbox", label: "选择技能", active: "skill-option-internal-comms",
      options: [["internal-comms", COMMS.description]] },
    none: null,
    reads: 1,
  });
});

it("moves the active entry with the arrow keys, takes no key during a composition, and selects with Enter", async () => {
  const panel = await openPanel();
  await panel.type("Help $");
  const steps: Array<[string | null, string | null]> = [];
  const active = () => steps.push([panel.view().picker?.active ?? null, panel.view().activeDescendant]);
  await panel.key("ArrowDown");
  active();
  await panel.key("ArrowDown", true);
  active();
  await panel.key("ArrowUp");
  active();
  await panel.key("ArrowUp");
  active();
  await panel.enter();
  const selected = panel.view();
  await panel.type("$");

  expect({ steps, picker: selected.picker, text: selected.text, chips: selected.chips, focused: selected.focused,
    activeDescendant: selected.activeDescendant, left: panel.view().picker?.options, posts: panel.posts }).toEqual({
    steps: [
      ["skill-option-internal-comms", "skill-option-internal-comms"],
      ["skill-option-internal-comms", "skill-option-internal-comms"],
      ["skill-option-dialogue-style-guide", "skill-option-dialogue-style-guide"],
      ["skill-option-internal-comms", "skill-option-internal-comms"],
    ],
    picker: null, text: "Help ", chips: [["$internal-comms", "移除技能"]], focused: true, activeDescendant: null,
    // A Skill with a chip is not in the picker.
    left: [["dialogue-style-guide", DIALOGUE.description]],
    // The Enter that selects a Skill sends no message.
    posts: [],
  });
});

it("closes the picker with Escape and keeps the text, and selects with a click", async () => {
  const panel = await openPanel();
  await panel.type("Use $");
  await panel.key("Escape");
  const escaped = panel.view();
  await panel.type(" $");
  await panel.click("[data-skill-option=internal-comms]");
  const clicked = panel.view();

  expect({ escaped: [escaped.picker, escaped.text], clicked: [clicked.text, clicked.chips, clicked.focused],
    posts: panel.posts }).toEqual({
    escaped: [null, "Use $"],
    clicked: ["Use $ ", [["$internal-comms", "移除技能"]], true],
    posts: [],
  });
});

it("finds a Skill by a part of its description, with no case difference", async () => {
  const panel = await openPanel({ skills: [{ ...DIALOGUE, description: "对白的写法。" },
    { ...COMMS, description: "The Tone of Memos." }] });
  await panel.type("/对白");
  const dialogue = panel.view().picker?.options;
  await panel.key("Escape");
  await panel.type(" $memo");

  expect({ dialogue, memo: panel.view().picker?.options }).toEqual({
    dialogue: [["dialogue-style-guide", "对白的写法。"]],
    memo: [["internal-comms", "The Tone of Memos."]],
  });
});

/** The author message and the Skills of each createAgentRun request. */
const creates = (posts: Post[]) => posts.filter((post) => post.route === "agent-runs")
  .map((post) => [post.body.create_agent_run_input?.author_message.text,
    post.body.create_agent_run_input?.skill_selections ?? null]);

it("adds a line with Shift+Enter, sends with Enter as the send button does, and empties the field", async () => {
  const panel = await openPanel();
  await panel.type("First");
  await panel.press("{Shift>}{Enter}{/Shift}");
  await panel.type("line");
  const typed = [panel.view().text, panel.posts.length];
  await panel.press("{Enter}");

  await expect.poll(() => panel.view().text).toBe("");
  expect({ typed, creates: creates(panel.posts) }).toEqual({ typed: ["First\nline", 0],
    creates: [["First\nline", null]] });
});

// A Skill that the picker selected would leave the message as "Help " and send the Skill.
it.each([["Cmd+Enter", "{Meta>}{Enter}{/Meta}"], ["Ctrl+Enter", "{Control>}{Enter}{/Control}"]])(
  "sends with %s, also when the picker is open", async (_, keys) => {
    const panel = await openPanel();
    await panel.type("Help $dia");
    const open = panel.view().picker !== null;
    await panel.press(keys);

    await expect.poll(() => panel.view().text).toBe("");
    expect({ open, creates: creates(panel.posts) }).toEqual({ open: true, creates: [["Help $dia", null]] });
  });

it("adds a line at Shift+Enter when the picker is open, and selects no Skill", async () => {
  const panel = await openPanel();
  await panel.type("Help $dia");
  const open = panel.view().picker !== null;
  await panel.press("{Shift>}{Enter}{/Shift}");
  const pressed = panel.view();
  await panel.press("{Enter}");

  await expect.poll(() => panel.view().text).toBe("");
  expect({ open, text: pressed.text, chips: pressed.chips, creates: creates(panel.posts) }).toEqual({
    open: true, text: "Help $dia\n", chips: [], creates: [["Help $dia", null]] });
});

it.each([
  ["an input-method composition", true, undefined],
  ["the key code 229 of an input method", false, 229],
])("leaves Enter to the input method during %s", async (_, isComposing, keyCode) => {
  const panel = await openPanel();
  await panel.type("Help.");
  const prevented = await panel.key("Enter", isComposing, keyCode);

  // The handler stops the default of each Enter that it takes, also when it sends nothing.
  expect({ prevented, text: panel.view().text }).toEqual({ prevented: false, text: "Help." });
});

it("does not send and adds no line at Enter for a message of only white space", async () => {
  const panel = await openPanel();
  await panel.type("  ");
  await panel.press("{Enter}");
  const pressed = panel.view().text;
  await panel.type("Help.");
  await panel.press("{Enter}");

  await expect.poll(() => creates(panel.posts)).toEqual([["Help.", null]]);
  expect(pressed).toBe("  ");
});

it("does not send and adds no line at Enter while the earlier message waits for its answer", async () => {
  const panel = await openPanel({ holdCreate: true });
  await panel.type("First");
  await panel.press("{Enter}");
  await expect.poll(() => creates(panel.posts)).toEqual([["First", null]]);
  await panel.press("{Enter}");
  const pressed = panel.view().text;
  panel.release();

  await expect.poll(() => panel.view().text).toBe("");
  expect({ pressed, creates: creates(panel.posts) }).toEqual({ pressed: "First", creates: [["First", null]] });
});

it("does not pause a Run in progress and adds no line at Enter in an empty field", async () => {
  const panel = await openPanel({ claimed: true });
  await panel.press("{Enter}");
  const pressed = panel.view().text;
  await panel.type("Shorter.");
  await panel.press("{Enter}");

  // The send button is the pause button for the empty field. A pause would come before the steering input.
  await expect.poll(() => panel.posts.length).toBeGreaterThanOrEqual(2);
  expect({ pressed, routes: panel.posts.slice(0, 2).map((post) => post.route) }).toEqual({
    pressed: "", routes: ["anti-forgery-challenges", "steering-inputs"] });
});
