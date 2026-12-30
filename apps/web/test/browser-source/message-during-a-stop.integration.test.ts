import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import cancelFixture from "../../../../generated/golden-wire/storyos-public-release-1/cancel-agent-run.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { composerPortOf } from "../../src/composer-port.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest, settle } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// A message that the author sends while 停止 of a Run has no answer (docs/design/ui-standards.md, "Composer").
const RUN = "018f0000-0000-7001-8000-000000000d71";
const NEXT_RUN = createFixture.effect.run_id;
const CONVERSATION = agentRunFixture.conversation_id;
const OTHER = "018f0000-0000-7001-8000-000000000d61";
const OTHER_RUN = "018f0000-0000-7001-8000-000000000d62";
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const PREFIX = `/api/v1/projects/${PROJECT}`;
const MESSAGE = "换个写法。";
const PROCESSING = "正在处理…";
const STOPPING = "正在停止…";

type Save = "saved" | "saving" | "not saved";
const SAVE = { saved: { canSubmit: true, waitsForSave: false }, saving: { canSubmit: false, waitsForSave: true },
  "not saved": { canSubmit: false, waitsForSave: false } };
/** The answer of the Server to 停止. `conflicted`: the Run ended by itself. `lost`: no answer comes. */
type Answer = "cancelled" | "conflicted" | "refused" | "lost";

const closers: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (closers.length > 0) await closers.pop()!();
  vi.useRealTimers();
});

/** The panel on the Run `RUN` that works. Each answer to 停止 waits for `answer`. */
async function openPanel() {
  seedProseRequest({ scope, message: "帮我看看这一段。", chapterId: CHAPTER,
    correlationId: "018f0000-0000-7001-8000-000000000d72", idempotencyKey: "018f0000-0000-7001-8000-000000000d73",
    runId: RUN, conversationId: CONVERSATION });
  let status = "claimed";
  // The Conversation of the message.
  let conversationId = CONVERSATION;
  let save: Save = "saved";
  const cancels: Array<(answer: Answer) => void> = [];
  const commands: string[] = [];
  const conversations: unknown[] = [];
  const messages: string[] = [];
  const unexpected: string[] = [];
  const watch = runWatchFake();
  const runOf = (runId: string) => ({ ...agentRunFixture, project_scope: scope, run_id: runId,
    conversation_id: runId === OTHER_RUN ? OTHER : runId === NEXT_RUN ? conversationId : CONVERSATION,
    status: runId === RUN ? status : runId === NEXT_RUN ? "queued" : "completed", decision: { kind: "absent" },
    original_result_retrieval: { kind: "absent" }, unknown_create_successor: { kind: "absent" } });
  const fetchImpl: typeof fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    const request = `${init?.method ?? "GET"} ${path}`;
    if (request === `GET ${PREFIX}/assistance`) return jsonResponse({ ...assistanceFixture, project_scope: scope });
    if (request === `GET ${PREFIX}/skills`) return jsonResponse({ ...skillsFixture, project_scope: scope });
    if (request === `GET ${PREFIX}/conversations`) return jsonResponse({ ...listFixture, project_scope: scope,
      completeness: "complete", conversations: [{ conversation_id: OTHER, label: "另一个对话",
        first_run_created_at: "2026-11-27T09:00:00.000Z", newest_run_created_at: "2026-11-27T09:00:00.000Z",
        newest_run_status: "completed" }] });
    if (request === `GET ${PREFIX}/conversations/${OTHER}`) return jsonResponse({ ...conversationFixture,
      project_scope: scope, conversation_id: OTHER, completeness: "complete", runs: [{ run_id: OTHER_RUN,
        author_message: "另一个问题", chapter_id: CHAPTER, status: "completed", created_at: "2026-11-27T09:30:00.000Z",
        decision: { kind: "absent" }, results: [], unknown_create_successor: { kind: "absent" } }] });
    for (const runId of [RUN, NEXT_RUN, OTHER_RUN]) {
      if (request === `GET ${PREFIX}/agent-runs/${runId}`) return jsonResponse(runOf(runId));
      if (request === `GET ${PREFIX}/agent-runs/${runId}/watch` && runId !== OTHER_RUN) return watch.answer(init);
    }
    if (request === `POST ${PREFIX}/agent-runs/${RUN}/cancel`) {
      commands.push("cancel");
      const answer = await new Promise<Answer>((resolve) => { cancels.push(resolve); });
      if (answer === "lost") throw new TypeError("Failed to fetch");
      if (answer === "refused") return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable",
        message: "No." }, 404);
      status = answer === "cancelled" ? "cancelled" : "completed";
      return jsonResponse({ ...cancelFixture, project_scope: scope, receipt: { ...cancelFixture.receipt,
        project_scope: scope, result: answer === "cancelled" ? cancelFixture.receipt.result : "conflicted" },
      effect: answer === "cancelled" ? { ...cancelFixture.effect, run_id: RUN }
        : { kind: "conflicted", reason: "terminal_run" } });
    }
    if (request === `POST ${PREFIX}/agent-runs`) {
      commands.push("message");
      const sent = (JSON.parse(String(init?.body)) as { create_agent_run_input: {
        conversation: { conversation_id?: string }; author_message: { text: string } } }).create_agent_run_input;
      conversations.push(sent.conversation);
      messages.push(sent.author_message.text);
      conversationId = sent.conversation.conversation_id ?? createFixture.effect.conversation_id;
      return jsonResponse({ ...createFixture, project_scope: scope, conversation_id: conversationId,
        effect: { ...createFixture.effect, conversation_id: conversationId } }, 202);
    }
    // A steering input of the stopped Run comes here.
    unexpected.push(request);
    throw new Error(`Unexpected request ${request}`);
  };
  const panel = openPanelHost();
  const { host } = panel;
  closers.push(async () => {
    await panel.close();
    expect({ unexpected, open: watch.open }).toEqual({ unexpected: [], open: 0 });
  });
  const render = async (next: Save = save) => {
    save = next;
    await act(async () => {
      panel.root.render(createElement(WritingAssistantPanel, { collapsed: false, context: { scope, chapterId: CHAPTER,
        ...SAVE[save], baseUrl: location.origin, fetchImpl, cryptoImpl: crypto } }));
    });
    await settle();
  };
  await render();
  const field = () => host.querySelector("textarea")!;
  const control = () => host.querySelector<HTMLButtonElement>(".composer-actions button");
  const click = async (element: Element | null) => {
    await act(async () => { (element as HTMLElement).click(); });
    await settle();
  };
  const result = {
    host, render, click, commands, conversations, messages, watch,
    type: async (text: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(field(), text);
        field().dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
    enter: async () => {
      await act(async () => {
        field().dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
      });
      await settle();
    },
    press: () => click(control()),
    named: (name: string) => click(host.querySelector(`button[aria-label="${name}"]`)),
    /** Gives the oldest 停止 request that waits its answer. */
    answer: async (answer: Answer) => {
      await act(async () => { cancels.shift()!(answer); });
      await settle();
    },
    /** The Run ends, and the Run Watch tells it. */
    runEnds: async () => {
      status = "completed";
      await act(async () => { watch.last.send(runOf(RUN)); });
      await settle();
    },
    reload: async () => {
      await panel.reload();
      await render();
    },
    view: () => ({
      field: field().value,
      control: control()?.getAttribute("aria-label") ?? null,
      lines: [...host.querySelectorAll(".work-live")]
        .map((line) => (line.querySelector(".work-text") ?? line).textContent),
      status: [...host.querySelectorAll("[role=status]")].map((line) => line.textContent),
      messages: [...host.querySelectorAll(".assistant-author-message")].map((message) => message.textContent),
    }),
  };
  return result;
}

/** 停止 of the Run, then the message with Enter, with no answer to 停止. */
async function messageDuringStop() {
  const panel = await openPanel();
  await panel.press();
  await panel.type(MESSAGE);
  await panel.enter();
  return panel;
}

const FIRST = "帮我看看这一段。";
const AFTER = { kind: "existing", conversation_id: CONVERSATION, after_run_id: RUN };
const WAITS = { field: "", control: "停止", lines: [PROCESSING], status: [], messages: [FIRST, MESSAGE] };

it("shows one live line from the press of 停止 to the end of the Run, and the arrow for a text", async () => {
  const panel = await openPanel();
  const works = panel.view();
  await panel.press();
  const stops = panel.view();
  await panel.type(MESSAGE);
  const typed = panel.view();
  await panel.answer("cancelled");
  const now = { field: "", control: null, status: [], messages: [FIRST] };

  expect({ works, stops, typed, ended: panel.view(), commands: panel.commands }).toEqual({
    works: { ...now, control: "停止", lines: [PROCESSING] }, stops: { ...now, lines: [STOPPING] },
    typed: { ...now, field: MESSAGE, control: "发送", lines: [STOPPING] },
    ended: { ...now, field: MESSAGE, control: "发送", lines: [], status: ["任务已取消。"] }, commands: ["cancel"] });
});

it.each<[string, (panel: Awaited<ReturnType<typeof openPanel>>) => Promise<void>, string[]]>([
  ["the Server cancelled the Run", (panel) => panel.answer("cancelled"), ["cancel"]],
  ["the Run ended by itself before 停止", (panel) => panel.answer("conflicted"), ["cancel"]],
  ["the Run Watch tells the end before the answer of 停止", (panel) => panel.runEnds(), ["cancel"]],
])("keeps a message in its turn during 停止, and sends it after the Run when %s", async (_, end, before) => {
  const panel = await messageDuringStop();
  const during = { view: panel.view(), commands: [...panel.commands] };
  await end(panel);
  const { lines, status, messages, field } = panel.view();

  expect({ during, commands: panel.commands, sent: panel.messages, conversations: panel.conversations, lines, status, messages, field })
    .toEqual({ during: { view: WAITS, commands: before }, commands: [...before, "message"], sent: [MESSAGE],
      conversations: [AFTER], lines: [PROCESSING], status: [], messages: [FIRST, MESSAGE], field: "" });
});

it("gives the message back when the Server refuses 停止, because the Run works on", async () => {
  const panel = await messageDuringStop();
  await panel.answer("refused");

  expect({ view: panel.view(), commands: panel.commands }).toEqual({ view: { field: MESSAGE, control: "发送",
    lines: [PROCESSING], status: ["这次操作未被接收。请检查当前任务和写作权限。"], messages: [FIRST] }, commands: ["cancel"] });
});

it("waits through a lost answer of 停止, tells of it after 30 s, and then sends the message", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const panel = await messageDuringStop();
  await panel.answer("lost");
  await act(async () => { await vi.advanceTimersByTimeAsync(29_000); });
  await settle();
  const early = panel.view().lines;
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  await settle();
  const late = panel.view();
  await panel.answer("cancelled");

  expect({ early, late, commands: panel.commands, conversations: panel.conversations }).toEqual({ early: [PROCESSING],
    late: { ...WAITS, lines: ["暂时连不上，连上后会自动发出。"] }, commands: ["cancel", "cancel", "message"],
    conversations: [AFTER] });
});

it("waits for the save too, and gives the message back when the save fails", async () => {
  const results = [];
  for (const end of ["saved", "not saved"] as const) {
    const panel = await openPanel();
    await panel.press();
    await panel.render("saving");
    await panel.type(MESSAGE);
    await panel.enter();
    await panel.answer("cancelled");
    const during = [...panel.commands];
    await panel.render(end);
    results.push({ during, commands: panel.commands, field: panel.view().field });
    await closers.pop()!();
  }

  expect(results).toEqual([{ during: ["cancel"], commands: ["cancel", "message"], field: "" },
    { during: ["cancel"], commands: ["cancel"], field: MESSAGE }]);
});

it("gives the message with its Skill back at 停止, and takes it again", async () => {
  const panel = await openPanel();
  await panel.press();
  await act(async () => { composerPortOf(scope)!.addSkill(composerPortOf(scope)!.skills[0]!.reference); });
  await panel.type(MESSAGE);
  await panel.enter();
  const chips = () => panel.host.querySelectorAll("[data-skill-chip]").length;
  const during = chips();
  await panel.press();
  const back = { view: panel.view(), chips: chips() };
  await panel.enter();
  const again = { view: panel.view(), chips: chips() };
  await panel.answer("cancelled");

  expect({ during, back, again: { ...again, view: { ...again.view, messages: again.view.messages.length } },
    commands: panel.commands, conversations: panel.conversations }).toEqual({ during: 0,
    back: { view: { field: MESSAGE, control: "发送", lines: [STOPPING], status: [], messages: [FIRST] }, chips: 1 },
    again: { view: { ...WAITS, messages: 2 }, chips: 0 }, commands: ["cancel", "message"], conversations: [AFTER] });
});

it("takes a message of the card of selected text during 停止", async () => {
  const panel = await openPanel();
  await panel.press();
  await act(async () => { composerPortOf(scope)!.send(MESSAGE, [], new Set()); });
  await settle();
  const during = panel.view();
  await panel.answer("cancelled");

  expect({ during, commands: panel.commands, conversations: panel.conversations }).toEqual({ during: WAITS,
    commands: ["cancel", "message"], conversations: [AFTER] });
});

it.each(["before", "after"])("starts a new Conversation with `新对话` during the wait, with the answer of 停止 %s the message", async (order) => {
  const panel = await messageDuringStop();
  await panel.named("新对话");
  const fresh = panel.view();
  if (order === "before") await panel.answer("cancelled");
  await panel.enter();
  const sent = [...panel.commands];
  if (order === "after") await panel.answer("cancelled");
  const { status, messages } = panel.view();

  expect({ fresh, sent, commands: panel.commands, conversations: panel.conversations, status, messages }).toEqual({
    fresh: { field: MESSAGE, control: "发送", lines: [], status: [], messages: [] }, sent: ["cancel", "message"],
    commands: ["cancel", "message"], conversations: [{ kind: "new" }], status: [], messages: [MESSAGE] });
});

it.each(["before", "after"])("sends the message in a Conversation of `历史对话`, with the answer of 停止 %s the message", async (order) => {
  const panel = await messageDuringStop();
  await panel.named("历史对话");
  await panel.click(document.querySelector(`[data-assistant-conversation-entry="${OTHER}"]`));
  const opened = panel.view();
  if (order === "before") await panel.answer("cancelled");
  await panel.enter();
  if (order === "after") await panel.answer("cancelled");

  expect({ opened, commands: panel.commands, conversations: panel.conversations }).toEqual({
    opened: { field: MESSAGE, control: "发送", lines: [], status: [], messages: ["另一个问题"] },
    commands: ["cancel", "message"],
    conversations: [{ kind: "existing", conversation_id: OTHER, after_run_id: OTHER_RUN }] });
});

it("has the message in the field after a reload, and the same 停止 goes again", async () => {
  const panel = await messageDuringStop();
  await panel.reload();
  const loaded = panel.view();
  await panel.enter();
  const during = panel.view();
  await panel.answer("lost");
  await panel.answer("cancelled");

  expect({ loaded, during, commands: panel.commands, conversations: panel.conversations }).toEqual({
    loaded: { field: MESSAGE, control: "发送", lines: [STOPPING], status: [], messages: [FIRST] }, during: WAITS,
    commands: ["cancel", "cancel", "message"], conversations: [AFTER] });
});
