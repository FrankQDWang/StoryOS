import { act, createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import type { CreateAgentRunRequest, SkillCatalogEntry, SkillUseInspect, SteerAgentRunRequest }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { composerPortOf } from "../../src/composer-port.ts";
import { writeMessageDraft } from "../../src/message-draft.ts";
import type { ChapterTextReference } from "../../src/selection-reference.ts";
import { addDraftReferences, clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { openPanelHost, seedProseRequest, settle } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse, noConversations } from "./scenario.ts";
import { authorCanSend } from "./send-control.ts";

// ADR 0089: the author selects Skills with the $ or / picker, Enter sends
// the message, and no view shows a digest.
const problem = (code: string, status: number) => jsonResponse({ schema_id: "storyos.problem.v1", code,
  message: "No." }, status);
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const CONVERSATION = agentRunFixture.conversation_id;
const RUN_IN_PROGRESS = "018f0000-0000-7001-8000-000000000c81";
const RUNS = ["018f0000-0000-7001-8000-000000000c82", "018f0000-0000-7001-8000-000000000c83"];
const UNAVAILABLE = "所选技能现在不可用，消息没有发送。请重新选择技能，或直接发送。";
const OTHER_REFUSAL = "本次请求未被接收。请检查当前章节和写作助手状态。";
/** The answer of each settled Run of the fake. */
const RESULT = "Keep the second sentence.";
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

/**
 * The create input that the panel sends for a message of a new Conversation. The assistance read of the fake gives
 * the default effort `medium`, and each new Run of the author has its effort (ADR 0110).
 */
const createInput = (text: string, extra: Record<string, unknown>, correlationId: unknown) => ({
  conversation: { kind: "new" }, author_message: { text }, instruction: { kind: "absent" },
  cause: { kind: "author_request" }, reasoning_effort: "medium",
  client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
  security_policy_revision: "storyos.web-security-policy.release-1.v1", correlation_id: correlationId,
  working_target: { kind: "current_chapter", chapter_id: CHAPTER }, ...extra,
});

/** The body of one command. */
type Post = { route: string; body: Partial<CreateAgentRunRequest & SteerAgentRunRequest> };
let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup) await step();
  cleanup = [];
  clearDraftReferences(scope, draftEntries(scope).map((entry) => entry.key));
  sessionStorage.clear();
});

/**
 * Opens the panel on a fake Server. `skills` is the answer of listSkills, `claimed` stores a Run in
 * progress, and `create` gives the answer of each createAgentRun in order (the default admits the Run).
 */
async function openPanel(setup: { skills?: SkillCatalogEntry[] | "failed"; claimed?: boolean; holdCreate?: boolean;
  create?: Array<"unavailable" | "refused">; uses?: SkillUseInspect[]; saving?: boolean;
  conversation?: "held" | "failed"; settled?: boolean } = {}) {
  // With `saving`, the automatic save of the editor is in progress until `saved` or `saveFailed`.
  let saving = setup.saving === true;
  let saveFailed = false;
  // With `settled`, the browser session has a settled Run, so `新对话` is open.
  if (setup.settled === true) {
    seedProseRequest({
      scope, message: "Help with this passage.", chapterId: CHAPTER,
      correlationId: "018f0000-0000-7001-8000-000000000c88", idempotencyKey: "018f0000-0000-7001-8000-000000000c89",
      runId: RUNS[1], conversationId: CONVERSATION });
  }
  if (setup.claimed === true) {
    seedProseRequest({
      scope, message: "Help with this passage.", chapterId: CHAPTER,
      correlationId: "018f0000-0000-7001-8000-000000000c84", idempotencyKey: "018f0000-0000-7001-8000-000000000c85",
      runId: RUN_IN_PROGRESS, conversationId: CONVERSATION });
  }
  const posts: Post[] = [];
  // The key of each createAgentRun.
  const keys = new Set<string>();
  const replies = [...setup.create ?? []];
  let skillReads = 0;
  let assistanceReads = 0;
  let created = 0;
  // `holdCreate` holds the answer of the first createAgentRun until `release`.
  let release = () => {};
  const held = setup.holdCreate === true
    ? new Promise<void>((resolve) => { release = resolve; }) : undefined;
  // `conversation` makes the read of the Conversation `CONVERSATION` fail, at once or after `answerConversation`.
  let answerConversation = () => {};
  const conversationHeld = new Promise<void>((resolve) => { answerConversation = resolve; });
  const advisory = { kind: "advisory", decision_id: "018f0000-0000-7001-8000-000000000c87", selected: true,
    text: RESULT, continuation: { kind: "absent" } };
  // Each request that the fake does not serve. The cleanup asserts that it stays empty.
  const unexpected: string[] = [];
  const project = `/api/v1/projects/${PROJECT}`;
  const runIds = [RUN_IN_PROGRESS, ...RUNS];
  const watch = runWatchFake();
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const method = init?.method ?? "GET";
    const route = `${method} ${path}`;
    if (route === `GET ${project}/assistance`) {
      assistanceReads += 1;
      return jsonResponse({ ...assistanceFixture, project_scope: scope });
    }
    if (route === `GET ${project}/skills`) {
      skillReads += 1;
      return setup.skills === "failed" ? jsonResponse({ code: "service_unavailable" }, 503)
        : jsonResponse({ ...skillsFixture, project_scope: scope, skills: setup.skills ?? [DIALOGUE, COMMS] });
    }
    if (route === `GET ${project}/conversations`) return jsonResponse(setup.conversation === undefined ? noConversations(scope)
      : { ...listFixture, project_scope: scope, conversations: [{ ...listFixture.conversations[0]!,
        conversation_id: CONVERSATION }] });
    if (setup.conversation !== undefined && route === `GET ${project}/conversations/${CONVERSATION}`) {
      if (setup.conversation === "held") await conversationHeld;
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable", message: "No." }, 503);
    }
    if (runIds.some((id) => route === `GET ${project}/agent-runs/${id}/watch`)) return watch.answer(init);
    const readRun = runIds.find((id) => route === `GET ${project}/agent-runs/${id}`);
    if (readRun !== undefined) {
      const inProgress = readRun === RUN_IN_PROGRESS && !posts.some((post) => post.route === "steering-inputs");
      // The Run read of the first admitted Run gives `uses`.
      return jsonResponse({ ...agentRunFixture, project_scope: scope, run_id: readRun,
        status: inProgress ? "claimed" : "completed", decision: inProgress ? { kind: "absent" } : advisory,
        ...readRun === RUNS[0] && setup.uses !== undefined ? { skill_uses: setup.uses } : {} });
    }
    if (route === `POST ${project}/agent-runs`) keys.add(new Headers(init?.headers).get("idempotency-key") ?? "");
    // As on the Server, a key with no admitted Run closes.
    if ([...keys].some((key) => route === `POST ${project}/agent-run-outcomes/${key}/close`)) return jsonResponse({
      schema_id: "storyos.command.close-agent-run-key.response.v1", correlation_id: "018f0000-0000-7001-8000-000000000c8a",
      project_scope: scope, outcome: { outcome_kind: "closed" } });
    const served = route === `POST ${project}/agent-runs/${RUN_IN_PROGRESS}/steering-inputs`
      || route === `POST ${project}/agent-runs`;
    if (!served) {
      unexpected.push(route);
      throw new TypeError(`unexpected request ${route}`);
    }
    posts.push({ route: path.split("/").at(-1)!, body: JSON.parse(String(init?.body)) as Post["body"] });
    if (path.endsWith("/steering-inputs")) return jsonResponse({ ...steerFixture, project_scope: scope,
      receipt: { ...steerFixture.receipt, project_scope: scope, result: "conflicted" },
      effect: { kind: "conflicted", reason: "terminal_run" } });
    // Only the createAgentRun route is left.
    if (setup.holdCreate === true && created === 0) await held;
    const reply = replies.shift();
    if (reply === "unavailable") return problem("skill_selection_unavailable", 422);
    if (reply === "refused") return problem("invalid_request_shape", 422);
    const runId = RUNS[created++]!;
    return jsonResponse({ ...createFixture, project_scope: scope, effect: { ...createFixture.effect, run_id: runId } }, 202);
  };
  const panelHost = openPanelHost();
  const host = panelHost.host;
  // The panel is ready when it shows the availability and read the Skills, and shows a stored Run in progress.
  // A test element around the panel shows the save state, so that a test sees the commit of a render.
  const element = () => createElement("div", { "data-test-saving": String(saving) },
    createElement(WritingAssistantPanel, {
      collapsed: false,
      context: { scope, chapterId: CHAPTER, canSubmit: !saving && !saveFailed, waitsForSave: saving,
        baseUrl: location.origin, fetchImpl, cryptoImpl: crypto },
    }));
  const render = () => act(async () => { panelHost.root.render(element()); });
  const mount = async () => {
    const reads = skillReads;
    await render();
    await expect.poll(() => host.querySelector("[data-assistant-availability=available]") !== null
      && skillReads > reads && (setup.claimed !== true || host.querySelector("[data-cancel-agent-run]") !== null))
      .toBe(true);
  };
  cleanup.push(async () => {
    await panelHost.close();
    expect(watch.open).toBe(0);
  });
  cleanup.push(async () => { expect(unexpected).toEqual([]); });
  await mount();
  const field = () => host.querySelector("textarea")!;
  const panel = {
    posts,
    /** The number of tree reads, which the messages start. */
    release: () => release(),
    answerConversation: () => act(async () => { answerConversation(); }),
    skillReads: () => skillReads,
    assistanceReads: () => assistanceReads,
    /**
     * Types with the trusted keyboard of the browser. React renders the input before the command answers, so a test
     * reads the text and the picker at once and waits for each other result.
     */
    type: async (text: string) => {
      field().focus();
      await applyTrustedInput({ operation: "insert_text", text });
    },
    enter: async () => {
      field().focus();
      await applyTrustedInput({ operation: "enter" });
    },
    /** Presses keys with the trusted keyboard of the browser, in the syntax of `userEvent.keyboard`, as `type` does. */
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
    },
    /** Presses the send button. Each test waits for the state that its next step needs. */
    send: async () => {
      await act(async () => { host.querySelector<HTMLButtonElement>("button.send-button")!.click(); });
    },
    /** The automatic save ends with no problem. */
    saved: async () => {
      saving = false;
      await render();
    },
    /**
     * The automatic save ends with no problem in a render outside `act`, as on a page. `afterCommit` runs when React
     * committed that render, before its passive effects, which React runs in a later task.
     */
    savedBeforeEffects: async (afterCommit: () => void) => {
      const committed = new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => {
          observer.disconnect();
          afterCommit();
          resolve();
        });
        observer.observe(host, { attributes: true, subtree: true, attributeFilter: ["data-test-saving"] });
      });
      saving = false;
      panelHost.root.render(element());
      await committed;
      await act(async () => {});
    },
    /** The automatic save ends in a problem, so no message can go. */
    saveFailed: async () => {
      saving = false;
      saveFailed = true;
      await render();
    },
    /** The author message and the status line of the current exchange, and `data-assistant-dispatch`. */
    exchange: () => ({
      message: host.querySelector("[data-assistant-current-run] .assistant-author-message")?.textContent ?? null,
      processing: host.querySelector("[data-assistant-current-run] [data-assistant-run-status]") !== null,
      dispatch: host.querySelector("[data-writing-assistant]")!.getAttribute("data-assistant-dispatch"),
    }),
    // The send button shows only when the author can send.
    sendDisabled: () => !authorCanSend(host),
    /** A reload keeps `sessionStorage` and starts a new page. */
    reload: async () => {
      await panelHost.reload();
      await mount();
    },
    /** The result lines of the current turn. */
    results: () => [...host.querySelectorAll("[data-assistant-current-run] .assistant-result")]
      .map((line) => line.textContent),
    /** The outcome sentence and the Skill lines of each turn, each Skill list as its label and the number of
     * elements in it that are not a line, and whether a digest shows. */
    skillTurns: () => ({
      turns: [...host.querySelectorAll("[data-assistant-history-run], [data-assistant-current-run]")].map((section) =>
        [...section.querySelectorAll(".assistant-result, [data-assistant-skill-uses]")]
          .map((line) => line.textContent)),
      lists: [...host.querySelectorAll("[data-assistant-skill-uses]")].map((list) =>
        [list.tagName, list.querySelectorAll("*").length]),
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
            [option.getAttribute("data-skill-option"), option.querySelector(".menu-label")?.textContent]),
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

it("lists the Chinese name of each Skill, else its name, and filters the entries by a part of the name", async () => {
  const panel = await openPanel({ skills: [{ ...DIALOGUE, description: "对白风格：对白的写法。" }, COMMS] });
  await panel.type("$");
  const all = panel.view();
  const composer = document.querySelector("form.composer")!.getBoundingClientRect();
  const list = document.querySelector("[data-skill-picker]")!;
  // The list has the width of the composer, the heading 技能, and the spark at each row.
  const place = { left: list.getBoundingClientRect().left - composer.left, width: list.getBoundingClientRect().width
    - composer.width, heading: list.querySelector(".menu-heading")?.textContent,
  sparks: [...list.querySelectorAll("[role=option]")].map((row) => row.querySelector("svg") !== null) };
  await panel.type("comm");
  const filtered = panel.view().picker;
  await panel.type("x");

  expect({ all: { picker: all.picker, activeDescendant: all.activeDescendant, digestShown: all.digestShown },
    place, filtered, none: panel.view().picker, reads: panel.skillReads() }).toEqual({
    all: { picker: { role: "listbox", label: "选择技能", active: "skill-picker-dialogue-style-guide",
      options: [["dialogue-style-guide", "对白风格"], ["internal-comms", "internal-comms"]] },
    activeDescendant: "skill-picker-dialogue-style-guide", digestShown: false },
    place: { left: 0, width: 0, heading: "技能", sparks: [true, true] },
    filtered: { role: "listbox", label: "选择技能", active: "skill-picker-internal-comms",
      options: [["internal-comms", "internal-comms"]] },
    none: null,
    reads: 1,
  });
});

it("trims the Chinese name, shows the name of the Skill when no text stays, and shows the same name in the chip",
  async () => {
    const panel = await openPanel({ skills: [{ ...DIALOGUE, description: "  ：对白的写法。" },
      { ...COMMS, description: " 备忘录 ：语气。" }] });
    await panel.type("$");
    const options = panel.view().picker?.options;
    await panel.press("{ArrowDown}{Enter}");

    expect({ options, chips: panel.view().chips,
      keys: [...document.querySelectorAll("[data-skill-chip]")].map((chip) => chip.getAttribute("data-skill-chip")) })
      .toEqual({ options: [["dialogue-style-guide", "dialogue-style-guide"], ["internal-comms", "备忘录"]],
        chips: [["备忘录", "移除技能"]], keys: ["internal-comms"] });
  });

it("moves the active entry with the pointer, so that Enter selects the entry that the author sees", async () => {
  const panel = await openPanel();
  await panel.type("$");
  // The panel of this file has no style sheet, so the list is low above the composer: the pointer event comes from
  // the page.
  await act(async () => document.querySelector("[data-skill-option=internal-comms]")!
    .dispatchEvent(new PointerEvent("pointermove", { bubbles: true })));
  const pointed = [panel.view().picker?.active, panel.view().activeDescendant];
  await panel.enter();

  expect({ pointed, chips: panel.view().chips, focused: panel.view().focused }).toEqual({
    pointed: ["skill-picker-internal-comms", "skill-picker-internal-comms"],
    chips: [["internal-comms", "移除技能"]], focused: true });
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
      ["skill-picker-internal-comms", "skill-picker-internal-comms"],
      ["skill-picker-internal-comms", "skill-picker-internal-comms"],
      ["skill-picker-dialogue-style-guide", "skill-picker-dialogue-style-guide"],
      ["skill-picker-internal-comms", "skill-picker-internal-comms"],
    ],
    picker: null, text: "Help ", chips: [["internal-comms", "移除技能"]], focused: true, activeDescendant: null,
    // A Skill with a chip is not in the picker.
    left: [["dialogue-style-guide", "dialogue-style-guide"]],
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
    clicked: ["Use $ ", [["internal-comms", "移除技能"]], true],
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
    dialogue: [["dialogue-style-guide", "dialogue-style-guide"]],
    memo: [["internal-comms", "internal-comms"]],
  });
});

/** The author message and the Skills of each createAgentRun request. */
const creates = (posts: Post[]) => posts.filter((post) => post.route === "agent-runs")
  .map((post) => [post.body.create_agent_run_input?.author_message?.text,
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

it("selects a Skill at Alt+Enter when the picker is open, as at Enter", async () => {
  const panel = await openPanel();
  await panel.type("Help $dia");
  await panel.press("{Alt>}{Enter}{/Alt}");

  expect({ text: panel.view().text, chips: panel.view().chips, posts: panel.posts.length }).toEqual({
    text: "Help ", chips: [["dialogue-style-guide", "移除技能"]], posts: 0 });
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

it("does not send at Alt+Enter when the picker is closed", async () => {
  const panel = await openPanel();
  await panel.type("Help.");
  await panel.press("{Alt>}{Enter}{/Alt}");
  const pressed = panel.view().text;
  await panel.type(" More.");
  await panel.press("{Enter}");

  // A send at Alt+Enter would be the first request, with the message "Help.".
  await expect.poll(() => creates(panel.posts).length).toBe(1);
  expect(creates(panel.posts)).toEqual([[`${pressed} More.`.trim(), null]]);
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
  await expect.poll(panel.results).toEqual([RESULT]);

  // The input is empty from the click (ADR 0123), and Enter adds no line.
  expect({ pressed, text: panel.view().text, creates: creates(panel.posts) }).toEqual({ pressed: "", text: "",
    creates: [["First", null]] });
});

it("sends no command and adds no line at Enter in an empty field during a Run in progress", async () => {
  const panel = await openPanel({ claimed: true });
  await panel.press("{Enter}");
  const pressed = panel.view().text;
  await panel.type("Shorter.");
  await panel.press("{Enter}");

  // A command of the empty field would come before the steering input.
  await expect.poll(() => panel.posts.length).toBeGreaterThanOrEqual(1);
  expect({ pressed, routes: panel.posts.slice(0, 1).map((post) => post.route) }).toEqual({
    pressed: "", routes: ["steering-inputs"] });
});

it("opens no picker with 8 chips, removes a chip, and keeps the chips at a reload", async () => {
  const many = [..."123456789"].map((digit) => skill(`skill-${digit}`, digit));
  const panel = await openPanel({ skills: many });
  for (let count = 0; count < 8; count += 1) {
    await panel.type("$");
    await panel.key("Enter");
  }
  await panel.type("$");
  const full = panel.view();
  await panel.click("[data-skill-chip=skill-1] [data-remove-skill]");
  const removed = panel.view();
  await panel.reload();

  expect({ full: [full.picker, full.chips.length], removed: [removed.chips.length, removed.picker?.options],
    reloaded: panel.view().chips.length }).toEqual({
    full: [null, 8],
    removed: [7, [["skill-1", "skill-1"], ["skill-9", "skill-9"]]],
    reloaded: 7,
  });
});

it("sends the Skill chips in skill_selections and keeps their labels at a reload", async () => {
  const panel = await openPanel();
  addReference();
  await panel.type("Help $dia");
  await panel.key("Enter");
  await panel.type("with the dialogue.");
  await panel.send();
  await expect.poll(panel.results).toEqual([RESULT]);
  const admitted = panel.view();
  await panel.reload();
  // The send of the next message needs the Run read of the stored request.
  await expect.poll(panel.results).toEqual([RESULT]);
  const reloaded = panel.view();
  // A $ with no chip selects nothing.
  await panel.type("Price $5 now.");
  await panel.send();
  await expect.poll(() => [panel.view().history.length, panel.results()]).toEqual([1, [RESULT]]);
  const [first, second] = panel.posts;
  const input = (post: Post | undefined) => post?.body.create_agent_run_input;

  expect({
    routes: panel.posts.map((post) => post.route),
    first: input(first),
    second: input(second),
    admitted: [admitted.text, admitted.chips, admitted.current],
    reloaded: [reloaded.chips, reloaded.current],
    turns: [panel.view().history, panel.view().current],
    digestShown: [admitted.digestShown, reloaded.digestShown, panel.view().digestShown],
  }).toEqual({
    routes: ["agent-runs", "agent-runs"],
    first: createInput("Help with the dialogue.", { skill_selections: [DIALOGUE.reference],
      working_target: { kind: "selection_references", source_chapter_id: CHAPTER, references: [reference] } },
    input(first)?.correlation_id),
    second: createInput("Price $5 now.", { conversation: { kind: "existing", conversation_id: CONVERSATION,
      after_run_id: RUNS[0] } },
      input(second)?.correlation_id),
    admitted: ["", [], [REFERENCE_LABEL, "dialogue-style-guide"]],
    reloaded: [[], [REFERENCE_LABEL, "dialogue-style-guide"]],
    turns: [[[REFERENCE_LABEL, "dialogue-style-guide"]], []],
    digestShown: [false, false, false],
  });
});

it("sends no Skill with a steering message or with its resend as a new Run", async () => {
  const panel = await openPanel({ claimed: true });
  await panel.type("Shorter $dia");
  const picker = panel.view().picker;
  await panel.send();
  // The conflicted steering message goes again as a new Run, whose read shows its result.
  await expect.poll(panel.results).toEqual([RESULT]);
  const [steer, create] = panel.posts;
  // A steering message to a Run that works does not change its effort, so it has no `reasoning_effort` (ADR 0110).
  // Its resend is a new Run, which has the effort.

  expect({ picker, routes: panel.posts.map((post) => post.route), steer: steer?.body.steer_agent_run_input,
    create: create?.body.create_agent_run_input }).toEqual({
    picker: null,
    routes: ["steering-inputs", "agent-runs"],
    steer: { conversation_id: CONVERSATION, author_message: { text: "Shorter $dia" },
      client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
      security_policy_revision: "storyos.web-security-policy.release-1.v1",
      correlation_id: steer?.body.steer_agent_run_input?.correlation_id },
    create: createInput("Shorter $dia", { conversation: { kind: "existing", conversation_id: CONVERSATION,
      after_run_id: RUN_IN_PROGRESS } },
      create?.body.create_agent_run_input?.correlation_id),
  });
});

it("keeps the message and its references and removes the Skill chips when the Server refuses the selection", async () => {
  const panel = await openPanel({ create: ["refused", "unavailable"] });
  addReference();
  await panel.type("$");
  await panel.key("Enter");
  await panel.type("Help.");
  await panel.send();
  // The send ends after the assistance read of the refusal (#2059).
  await expect.poll(() => [panel.view().status, panel.sendDisabled()]).toEqual([OTHER_REFUSAL, false]);
  const other = panel.view();
  await panel.send();
  await expect.poll(() => [panel.view().status, panel.skillReads(), panel.sendDisabled()]).toEqual([UNAVAILABLE, 2, false]);
  const refused = panel.view();
  await panel.send();
  await expect.poll(panel.results).toEqual([RESULT]);
  const creates = panel.posts.filter((post) => post.route === "agent-runs")
    .map((post) => post.body.create_agent_run_input?.skill_selections ?? null);

  expect({ other: [other.status, other.text, other.chips], refused, creates, reads: panel.skillReads(),
    assistanceReads: panel.assistanceReads() }).toEqual({
    // Each other refusal keeps its sentence of today and the chips.
    other: [OTHER_REFUSAL, "Help.", [["dialogue-style-guide", "移除技能"]]],
    refused: { picker: null, activeDescendant: null, focused: true, text: "Help.", chips: [], references: 1,
      current: null, history: [], status: UNAVAILABLE, digestShown: false },
    creates: [[DIALOGUE.reference], [DIALOGUE.reference], null],
    reads: 2,
    // The read of the open, and one read after each refusal.
    assistanceReads: 3,
  });
});

it("names the Skills of a turn after its outcome sentence as plain text, and its history turn keeps them at a reload",
  async () => {
    const reason = "保持**对白**简短，参见 [指南](https://example.org/guide)。";
    const panel = await openPanel({ uses: [{ provenance: "author_selected", name: "dialogue-style-guide" },
      { provenance: "agent_selected", name: "internal-comms", reason }] });
    const lines = [RESULT, "用了技能：dialogue-style-guide、internal-comms"];
    await panel.type("Help with the dialogue.");
    await panel.send();
    await expect.poll(() => panel.skillTurns().turns).toEqual([lines]);
    const current = panel.skillTurns();
    await panel.type("Next.");
    await panel.send();
    await expect.poll(() => panel.skillTurns().turns).toEqual([lines, [RESULT]]);
    await panel.reload();

    // The second Run used no Skill, so its turn shows no list.
    await expect.poll(() => panel.skillTurns().turns).toEqual([lines, [RESULT]]);
    expect({ current, reloaded: panel.skillTurns() }).toEqual({
      current: { turns: [lines], lists: [["P", 0]], digestShown: false },
      reloaded: { turns: [lines, [RESULT]], lists: [["P", 0]], digestShown: false },
    });
  });

// #1994: a message sent during the automatic save waits for that save.
// ADR 0123: the message shows at the click, and the save does not change `data-assistant-dispatch`.
it("shows a message that waits for the save at the click, sends it after the save, and keeps the text that the "
  + "author typed during the wait", async () => {
  const panel = await openPanel({ saving: true });
  addReference();
  await panel.type("$");
  await panel.key("Enter");
  await panel.type("Help.");
  await panel.press("{Enter}");
  await panel.type("More.");
  const view = panel.view();
  const waiting = { text: view.text, chips: view.chips, references: view.references, current: view.current,
    exchange: panel.exchange(), posts: panel.posts.length };
  await panel.saved();
  await expect.poll(() => creates(panel.posts)).toEqual([["Help.", [DIALOGUE.reference]]]);
  await expect.poll(panel.results).toEqual([RESULT]);

  expect({ waiting, text: panel.view().text, references: panel.view().references }).toEqual({
    waiting: { text: "More.", chips: [], references: 0, current: [REFERENCE_LABEL, "dialogue-style-guide"],
      exchange: { message: "Help.", processing: true, dispatch: "idle" }, posts: 0 },
    text: "More.", references: 0 });
});

it("gives the message, its references, and its Skills back with no sentence when the save of the wait fails",
  async () => {
    const panel = await openPanel({ saving: true });
    addReference();
    await panel.type("$");
    await panel.key("Enter");
    await panel.type("Help.");
    await panel.press("{Enter}");
    const waiting = { text: panel.view().text, exchange: panel.exchange() };
    await panel.saveFailed();
    const view = panel.view();

    expect({ waiting, ended: { text: view.text, chips: view.chips, references: view.references, current: view.current,
      status: view.status }, posts: panel.posts.length }).toEqual({
      waiting: { text: "", exchange: { message: "Help.", processing: true, dispatch: "idle" } },
      ended: { text: "Help.", chips: [["dialogue-style-guide", "移除技能"]], references: 1, current: null,
        status: null },
      posts: 0 });
  });

it("gives the message, its references, and its Skills back at 停止 during the wait for the save, and the save sends nothing",
  async () => {
    const panel = await openPanel({ saving: true });
    addReference();
    await panel.type("$");
    await panel.key("Enter");
    await panel.type("Help.");
    await panel.press("{Enter}");
    await panel.type("More.");
    await panel.click('[data-cancel-agent-run]');
    const view = panel.view();
    const stopped = { text: view.text, chips: view.chips, references: view.references, current: view.current,
      status: view.status };
    await panel.saved();
    await settle();

    expect({ stopped, posts: panel.posts.length, text: panel.view().text }).toEqual({
      stopped: { text: "Help.\nMore.", chips: [["dialogue-style-guide", "移除技能"]], references: 1, current: null,
        status: null }, posts: 0, text: "Help.\nMore." });
  });

it("selects no Skill while a message waits for the save or goes to the Server, and takes its Skills at the click",
  async () => {
    const panel = await openPanel({ saving: true, holdCreate: true });
    await panel.type("Help $dia");
    await panel.key("Enter");
    await panel.type("now.");
    await panel.press("{Enter}");
    await panel.type(" $");
    const waiting = { picker: panel.view().picker, posts: panel.posts.length };
    await panel.saved();
    await expect.poll(() => creates(panel.posts).length).toBe(1);
    await panel.type(" $");
    const admitting = panel.view().picker;
    panel.release();
    await expect.poll(() => [creates(panel.posts), panel.sendDisabled()])
      .toEqual([[["Help now.", [DIALOGUE.reference]]], false]);

    expect({ waiting, admitting, chips: panel.view().chips, text: panel.view().text }).toEqual({
      waiting: { picker: null, posts: 0 }, admitting: null, chips: [], text: " $ $" });
  });

// ADR 0123: the open removes the shown exchange of a message that waits for the save, so the message goes back at once.
it.each([["while the Conversation read waits", "held"], ["when the open fails", "failed"]] as const)(
  "gives the message, its references, and its Skills back at the open of an earlier Conversation %s while the "
  + "message waits for the save", async (_, conversation) => {
    const panel = await openPanel({ saving: true, conversation });
    addReference();
    await panel.type("$");
    await panel.key("Enter");
    await panel.type("Help.");
    await panel.press("{Enter}");
    const waiting = { text: panel.view().text, message: panel.exchange().message };
    await panel.click("[data-assistant-conversation-history]");
    await expect.poll(() => document.querySelector("[data-assistant-conversation-entry]")).not.toBeNull();
    await panel.click("[data-assistant-conversation-entry]");
    if (conversation === "failed") await expect.poll(() => panel.view().status).toBe("无法打开这段对话，请稍后再试。");
    const view = panel.view();
    const opened = { text: view.text, chips: view.chips, references: view.references, current: view.current };
    if (conversation === "held") await panel.answerConversation();
    await panel.saved();
    await expect.poll(() => panel.sendDisabled()).toBe(false);

    expect({ waiting, opened, text: panel.view().text, posts: panel.posts.length }).toEqual({
      waiting: { text: "", message: "Help." },
      opened: { text: "Help.", chips: [["dialogue-style-guide", "移除技能"]], references: 1, current: null },
      text: "Help.", posts: 0 });
  });

// The order of fix 1 of the cross review: the save render commits, and the author clicks `新对话` before the passive
// effects of that render run. The message went back, so the effect of that render with its old wait sends nothing.
it("sends nothing when the author clicks 新对话 after the commit of the end of the save and before its effects",
  async () => {
    const panel = await openPanel({ saving: true, settled: true });
    await expect.poll(panel.results).toEqual([RESULT]);
    await panel.type("$");
    await panel.key("Enter");
    await panel.type("Help.");
    await panel.press("{Enter}");
    const waiting = { text: panel.view().text, message: panel.exchange().message };

    await panel.savedBeforeEffects(() => {
      document.querySelector<HTMLButtonElement>("[data-assistant-new-conversation]")!.click();
    });
    await expect.poll(() => panel.sendDisabled()).toBe(false);
    await new Promise((resolve) => { setTimeout(resolve, 50); });

    expect({ waiting, text: panel.view().text, chips: panel.view().chips, current: panel.view().current,
      posts: panel.posts.length }).toEqual({ waiting: { text: "", message: "Help." }, text: "Help.",
      chips: [["dialogue-style-guide", "移除技能"]], current: null, posts: 0 });
  });

// A message with only a Skill (docs/design/ui-standards.md, "Composer"): the text is the shown name of the Skill.
const CHECK: SkillCatalogEntry = { ...skill("consistency-check", "c"), description: "核对前后矛盾：找出前后不合的地方。" };
const PLAN: SkillCatalogEntry = { ...skill("align-first", "d"), description: "先对齐再动笔：先问清楚。" };
/** The text and the Skills of each create command. */
const sentCreates = (posts: readonly Post[]) => posts.map(({ body }) => {
  const input = body.create_agent_run_input;
  return [input?.author_message?.text, input?.skill_selections, input?.working_target?.kind];
});

it.each([
  { name: "a Skill, with the send button", skills: 1, spaces: "", references: false, enter: false },
  { name: "a Skill, with Enter", skills: 1, spaces: "", references: false, enter: true },
  { name: "a Skill and a Selection Reference", skills: 1, spaces: "", references: true, enter: true },
  { name: "a Skill and only spaces", skills: 1, spaces: "  ", references: false, enter: true },
  { name: "two Skills", skills: 2, spaces: "", references: false, enter: true },
])("sends a message with only $name, and its turn has the labels and no bubble", async ({ skills, spaces, references, enter }) => {
  const panel = await openPanel({ skills: [CHECK, PLAN] });
  if (references) addReference();
  for (let count = 0; count < skills; count += 1) {
    await panel.type("$");
    await panel.key("Enter");
  }
  if (spaces !== "") await panel.type(spaces);
  if (enter) await panel.press("{Enter}");
  else await panel.send();
  await expect.poll(panel.results).toEqual([RESULT]);
  const sent = { text: panel.view().text, chips: panel.view().chips, labels: panel.view().current, message: panel.exchange().message };
  await panel.reload();
  await expect.poll(panel.results).toEqual([RESULT]);

  const names = [CHECK, PLAN].slice(0, skills).map(({ description }) => description.split("：")[0]!);
  const labels = [...references ? [REFERENCE_LABEL] : [], ...names];
  expect({ creates: sentCreates(panel.posts), sent, reloaded: [panel.view().current, panel.exchange().message] }).toEqual({
    // The Server gives the Skills of a message in the order of their package names, and the text has this order.
    creates: [[(skills === 1 ? names : [names[1], names[0]]).join("、"), [CHECK, PLAN].slice(0, skills).map(({ reference: package_ }) => package_),
      references ? "selection_references" : "current_chapter"]],
    sent: { text: "", chips: [], labels, message: null }, reloaded: [labels, null] });
});

it("does not send a Selection Reference with no Skill and no text, and a Skill with no text to a Run that works", async () => {
  const alone = await openPanel({ skills: [CHECK] });
  addReference();
  await expect.poll(() => alone.view().references).toBe(1);
  const reference = alone.sendDisabled();
  await alone.press("{Enter}");
  await settle();
  const posts = alone.posts.length;
  sessionStorage.clear();
  writeMessageDraft(scope, { field: { text: "", skills: [CHECK.reference] } });
  const works = await openPanel({ skills: [CHECK], claimed: true });
  await works.press("{Enter}");
  await settle();

  expect({ reference, posts, works: [works.view().chips.length, works.sendDisabled(), works.posts.length] })
    .toEqual({ reference: true, posts: 0, works: [1, true, 0] });
});

it("keeps a message with only a Skill during the save, and gives the Skill back with no text", async () => {
  const panel = await openPanel({ skills: [CHECK], saving: true, create: ["refused"] });
  await panel.type("$");
  await panel.key("Enter");
  await panel.press("{Enter}");
  await panel.type("再说。");
  const waiting = { posts: panel.posts.length, labels: panel.view().current, message: panel.exchange().message };
  await panel.click("[data-cancel-agent-run]");
  const stopped = [panel.view().text, panel.view().chips.length];
  await panel.press("{Backspace}{Backspace}{Backspace}{Enter}");
  await panel.saved();
  await expect.poll(() => [panel.view().status, panel.sendDisabled()]).toEqual([OTHER_REFUSAL, false]);

  expect({ waiting, stopped, creates: sentCreates(panel.posts).map(([text]) => text),
    refused: [panel.view().text, panel.view().chips.map(([name]) => name)] }).toEqual({
    waiting: { posts: 0, labels: ["核对前后矛盾"], message: null }, stopped: ["再说。", 1], creates: ["核对前后矛盾"],
    refused: ["", ["核对前后矛盾"]] });
});

it("gives the Skill back with no text when the Server refuses the message after a reload", async () => {
  // The page after the reload sends the same command again.
  const panel = await openPanel({ skills: [CHECK], holdCreate: true, create: ["refused", "refused"] });
  await panel.type("$");
  await panel.key("Enter");
  await panel.press("{Enter}");
  await expect.poll(() => panel.posts.length).toBe(1);
  await panel.reload();
  panel.release();
  await expect.poll(() => panel.view().status).toBe(OTHER_REFUSAL);
  expect([panel.view().text, panel.view().chips.map(([name]) => name)]).toEqual(["", ["核对前后矛盾"]]);
});

it("sends with Enter right after a press on a Skill in the card of selected text", async () => {
  const panel = await openPanel({ skills: [CHECK] });
  addReference();
  await act(async () => { composerPortOf(scope)!.addSkill(CHECK.reference); });
  const focused = panel.view().focused;
  await userEvent.keyboard("{Enter}");
  await expect.poll(panel.results).toEqual([RESULT]);
  expect({ focused, creates: sentCreates(panel.posts) })
    .toEqual({ focused: true, creates: [["核对前后矛盾", [CHECK.reference], "selection_references"]] });
});
