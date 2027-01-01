import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { composerPortOf, takeKeptTexts } from "../../src/composer-port.ts";
import { clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import "../support/short-poll.ts";
import { messageField, send, sendMessage } from "./assistant-workspace.ts";
import { AUTHOR_EDITS, JUMP, LOCATION, P, PROPOSAL, RUN, RUN_START, refusedSave, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// A message that the author sends while 停止 of a Run has no answer (docs/design/ui-standards.md, "Composer").
useArrivalWorkspace();
const scope = { owner_user_id: OWNER, project_id: PROJECT };
beforeEach(() => {
  takeKeptTexts(scope);
  clearDraftReferences(scope, draftEntries(scope).map((entry) => entry.key));
});
afterEach(() => { vi.useRealTimers(); });

const id = (suffix: string) => `018f0000-0000-7001-8000-000000${suffix}`;
const NEXT_RUN = id("010b01");
// Another Conversation with one completed Run.
const [OTHER, OTHER_RUN] = [id("010b02"), id("000b03")];
const DECISION = id("010b04");
const CANCEL = `POST ${P}/agent-runs/${RUN}/cancel`;
const FIRST = "帮我看看这一段。";
const MESSAGE = "换个写法。";
const PROCESSING = "正在处理…";
const STOPPING = "正在停止…";

const panel = () => document.querySelector<HTMLElement>("[data-writing-assistant]")!;
const control = () => panel().querySelector<HTMLButtonElement>(".composer-controls :is(.send-button, .stop-button):not(:disabled)");
const named = (name: string) => panel().querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)!;
const texts = (selector: string, root: Element = panel()) => [...root.querySelectorAll(selector)].map((element) => element.textContent);
const shown = () => ({ field: messageField().value, control: control()?.getAttribute("aria-label") ?? null,
  lines: [...panel().querySelectorAll(".work-live")].map((line) => (line.querySelector(".work-text") ?? line).textContent),
  status: texts("[role=status]"), messages: texts(".assistant-author-message") });
const first = () => panel().querySelector(`[data-assistant-history-run="${RUN}"]`)!;

/** The workspace with the Run `RUN` that works. The first 停止 of it waits for `release(CANCEL)`. */
async function works(options: Parameters<typeof sendMessage>[0] = {}) {
  const { workspace, give } = await sendMessage({ runIds: [RUN, NEXT_RUN], message: FIRST, ...options });
  const { server } = workspace;
  await expect.poll(() => control()?.getAttribute("aria-label")).toBe("停止");
  server.hold(CANCEL);
  return { workspace, server, give,
    /** Each command about a Run after the first message, in the order of the page. */
    commands: () => server.requests.filter((name) => name.startsWith(`POST ${P}/agent-runs`)).slice(1)
      .map((name) => name === RUN_START ? "message" : name.split("/").at(-1)),
    places: () => server.runRequests.slice(1).map(({ body }) =>
      (body.create_agent_run_input as { conversation: object }).conversation),
    stop: async () => {
      control()!.click();
      await expect.poll(() => server.isHeld(CANCEL)).toBe(true);
    } };
}

/** 停止 of the Run, then the message with Enter, with no answer to 停止. */
async function messageDuringStop(options?: Parameters<typeof sendMessage>[0]) {
  const page = await works(options);
  await page.stop();
  await send(MESSAGE);
  await expect.poll(shown).toEqual(WAITS);
  return page;
}
const AFTER = { kind: "existing", conversation_id: agentRunFixture.conversation_id, after_run_id: RUN };
const WAITS = { field: "", control: "停止", lines: [PROCESSING], status: [], messages: [FIRST, MESSAGE] };
const quiet = () => new Promise((resolve) => setTimeout(resolve, 50));

it("shows one live line from the press of 停止 to the end of the Run, and the arrow for a text", async () => {
  const { server, stop, commands } = await works();
  const now = { field: "", control: null, status: [], messages: [FIRST] };
  await expect.poll(shown).toEqual({ ...now, control: "停止", lines: [PROCESSING] });
  await stop();
  await expect.poll(shown).toEqual({ ...now, lines: [STOPPING] });
  await userEvent.fill(messageField(), MESSAGE);
  await expect.poll(shown).toEqual({ ...now, field: MESSAGE, control: "发送", lines: [STOPPING] });
  server.release(CANCEL);
  await expect.poll(shown).toEqual({ ...now, field: MESSAGE, control: "发送", lines: [], status: ["任务已取消。"] });
  expect({ commands: commands(), unexpected: server.unexpected }).toEqual({ commands: ["cancel"], unexpected: [] });
});

type Page = Awaited<ReturnType<typeof works>>;
it.each<[string, (page: Page) => void]>([
  ["the Server cancelled the Run", ({ server }) => server.release(CANCEL)],
  ["the Run ended by itself before 停止", ({ server }) => {
    server.run = { ...server.run!, status: "completed" };
    server.release(CANCEL);
  }],
  ["the Run Watch tells the end before the answer of 停止", ({ give }) => give({ status: "completed" })],
])("keeps a message in its turn during 停止, and sends it after the Run when %s", async (_, end) => {
  const page = await messageDuringStop();
  const before = page.commands();
  end(page);
  await expect.poll(page.commands).toEqual(["cancel", "message"]);
  await expect.poll(shown).toEqual(WAITS);
  expect({ before, places: page.places(), unexpected: page.server.unexpected })
    .toEqual({ before: ["cancel"], places: [AFTER], unexpected: [] });
});

// The end of the Run completes 停止, also when no answer to it comes.
it.each<[string, (page: Page) => Promise<void>, string[]]>([
  ["the Run Watch told the end of the stopped Run", async ({ give }) => { give({ status: "completed" }); }, [FIRST, MESSAGE]],
  ["新对话", async () => {
    named("新对话").click();
    await expect.poll(() => shown().field).toBe(MESSAGE);
    messageField().focus();
    await userEvent.keyboard("{Enter}");
  }, [MESSAGE]],
])("gives the next Run its square and its steering input after %s, with no answer to 停止", async (_, leave, messages) => {
  const page = await messageDuringStop();
  const { server, commands } = page;
  await leave(page);
  await expect.poll(() => server.requests).toContain(`GET ${P}/agent-runs/${NEXT_RUN}/watch`);
  await expect.poll(shown).toEqual({ ...WAITS, messages });
  await send("短一点。");
  await expect.poll(commands).toEqual(["cancel", "message", "steering-inputs"]);
  await expect.poll(() => control()?.getAttribute("aria-label")).toBe("停止");
  control()!.click();
  await expect.poll(() => server.run!.status).toBe("cancelled");
  server.release(CANCEL);
  await quiet();
  expect({ commands: commands(), unexpected: server.unexpected })
    .toEqual({ commands: ["cancel", "message", "steering-inputs", "cancel"], unexpected: [] });
});

it("gives the message back when the Server refuses 停止, because the Run works on", async () => {
  const { server, commands } = await messageDuringStop();
  server.cancelAnswers.push("refused");
  server.release(CANCEL);
  await expect.poll(shown).toEqual({ field: MESSAGE, control: "发送", lines: [PROCESSING],
    status: ["这次操作未被接收。请检查当前任务和写作权限。"], messages: [FIRST] });
  expect({ commands: commands(), unexpected: server.unexpected }).toEqual({ commands: ["cancel"], unexpected: [] });
});

it("waits through a lost answer of 停止, tells of it after 30 s, and then sends the message", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { server, commands, places } = await messageDuringStop();
  server.cancelAnswers.push("lost");
  server.release(CANCEL);
  server.hold(CANCEL);
  await vi.advanceTimersByTimeAsync(28_000);
  const early = shown();
  await vi.advanceTimersByTimeAsync(3_000);
  await expect.poll(shown).toEqual({ ...WAITS, lines: ["暂时连不上，连上后会自动发出。"] });
  server.release(CANCEL);
  await expect.poll(commands).toEqual(["cancel", "cancel", "message"]);
  expect({ early, places: places(), unexpected: server.unexpected }).toEqual({ early: WAITS, places: [AFTER], unexpected: [] });
});

/** The page waits for the answer to a save, and the message waits for the save and for the end of the Run. */
async function messageDuringSave() {
  const page = await works();
  await page.stop();
  page.server.hold(AUTHOR_EDITS);
  await page.workspace.typeAtEnd("!");
  await expect.poll(() => page.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await send(MESSAGE);
  await expect.poll(shown).toEqual(WAITS);
  return page;
}

it("waits for the save too, and shows the end of the Run in the turn before", async () => {
  const { server, commands, places } = await messageDuringSave();
  server.release(CANCEL);
  await expect.poll(() => texts(".assistant-result", first())).toEqual(["任务已取消。"]);
  const during = { commands: commands(), ...shown() };
  server.release(AUTHOR_EDITS);
  await expect.poll(commands).toEqual(["cancel", "message"]);
  expect({ during, places: places(), unexpected: server.unexpected })
    .toEqual({ during: { commands: ["cancel"], ...WAITS }, places: [AFTER], unexpected: [] });
});

it.each(["before", "after"])("gives the message back at a failed save %s the answer of 停止", async (order) => {
  const { server, commands, workspace } = await messageDuringSave();
  if (order === "after") {
    server.release(CANCEL);
    await expect.poll(() => texts(".assistant-result", first())).toEqual(["任务已取消。"]);
  }
  server.saveAnswer = refusedSave;
  server.release(AUTHOR_EDITS);
  await expect.poll(workspace.saveState).toBe("needs_attention");
  await expect.poll(() => shown().field).toBe(MESSAGE);
  if (order === "before") {
    server.release(CANCEL);
    await expect.poll(() => shown().status).toContain("任务已取消。");
  }
  await quiet();
  expect({ field: shown().field, messages: shown().messages, commands: commands(), unexpected: server.unexpected })
    .toEqual({ field: MESSAGE, messages: [FIRST], commands: ["cancel"], unexpected: [] });
});

it("gives the message with its Skill back at 停止, and takes it again", async () => {
  const { server, stop, commands, places } = await works({ skills: skillsFixture.skills });
  await stop();
  await expect.poll(() => composerPortOf(scope)!.skills.length).toBeGreaterThan(0);
  composerPortOf(scope)!.addSkill(composerPortOf(scope)!.skills[0]!.reference);
  const chips = () => panel().querySelectorAll("[data-skill-chip]").length;
  await expect.poll(chips).toBe(1);
  await send(MESSAGE);
  await expect.poll(() => [shown().field, chips()]).toEqual(["", 0]);
  control()!.click();
  await expect.poll(() => [shown(), chips()]).toEqual([{ field: MESSAGE, control: "发送", lines: [STOPPING], status: [],
    messages: [FIRST] }, 1]);
  messageField().focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => [shown().field, chips()]).toEqual(["", 0]);
  server.release(CANCEL);
  await expect.poll(commands).toEqual(["cancel", "message"]);
  expect({ places: places(), unexpected: server.unexpected }).toEqual({ places: [AFTER], unexpected: [] });
});

// The 8 references of the stopped Run are not of the new message, which starts a new turn.
it("takes a message with its reference from the card of selected text after 停止 of a Run with 8 references", async () => {
  const { server, workspace, stop, commands, places } = await works();
  const entry = (start: number, end: number) => ({ moved: false, label: { chapter: "第 1 章",
    part: { kind: "paragraphs" as const, first: 1, last: 1 } }, reference: { kind: "chapter_text" as const, chapter_id: CHAPTER,
    base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1" as const,
    start: { manuscript_block_id: BLOCK, offset: start }, end: { manuscript_block_id: BLOCK, offset: end } } });
  const eight = [[0, 1], [0, 2], [0, 3], [0, 4], [1, 2], [1, 3], [1, 4], [2, 3]].map(([start, end]) => entry(start!, end!));
  expect(composerPortOf(scope)!.send("看这几处。", eight, new Set())).toBe(true);
  // The steering input has its answer.
  await expect.poll(() => [commands(), draftEntries(scope).length]).toEqual([["steering-inputs"], 0]);
  await stop();

  workspace.editor().focus();
  await userEvent.keyboard("{Shift}");
  const text = workspace.editor().querySelector(":scope > p")!.firstChild!;
  getSelection()!.setBaseAndExtent(text, 2, text, 4);
  const field = () => document.querySelector<HTMLInputElement>("[data-selection-card] input");
  await expect.poll(field).not.toBeNull();
  await userEvent.fill(field()!, MESSAGE);
  await userEvent.keyboard("{Enter}");
  await expect.poll(() => shown().messages.at(-1)).toContain(MESSAGE);
  server.release(CANCEL);
  await expect.poll(commands).toEqual(["steering-inputs", "cancel", "message"]);
  const { working_target: { references } } = server.runRequests[1]!.body.create_agent_run_input as {
    working_target: { references: { start: { offset: number }; end: { offset: number } }[] } };
  expect({ references: references.map(({ start, end }) => [start.offset, end.offset]), places: places(),
    unexpected: server.unexpected }).toEqual({ references: [[2, 4]], places: [AFTER], unexpected: [] });
});

it("keeps the row of a suggestion that the Run made before 停止", async () => {
  const { server, give, stop } = await works({ proposals: [{ proposalId: PROPOSAL, decisionId: DECISION }] });
  give({ results: [{ kind: "proposal", decision_id: DECISION, proposal_id: PROPOSAL, locations: [LOCATION] }] });
  const rows = () => panel().querySelectorAll(JUMP).length;
  await expect.poll(rows).toBe(1);
  const seen = new Set<number>();
  const watch = new MutationObserver(() => { seen.add(rows()); });
  watch.observe(panel(), { childList: true, subtree: true });
  await stop();
  await send(MESSAGE);
  await expect.poll(() => shown().messages).toEqual([FIRST, MESSAGE]);
  server.release(CANCEL);
  await expect.poll(() => server.runRequests.length).toBe(2);
  await expect.poll(() => texts(".assistant-result", first())).toContain("任务已取消。");
  watch.disconnect();
  expect({ rows: [...seen], unexpected: server.unexpected }).toEqual({ rows: [1], unexpected: [] });
});

it("shows the work after 停止 as the work of a cancelled Run after a reload", async () => {
  const { server, workspace, give, stop } = await works();
  const read = (key: string, state: object) => ({ kind: "tool_use", tool_call_id: id(key),
    tool_use: { kind: "chapter_read", number: 1, ...state } });
  give({ timeline: [read("010b11", { state: "done", chapter_id: CHAPTER, title: "渡口" }), read("010b12", { state: "working" }),
    { kind: "subrun", subrun: { subrun_id: id("010b13"), title: "通读前五章", state: "working" } }] });
  await expect.poll(() => texts(".assistant-steps > button")).toEqual(["正在做子任务「通读前五章」…"]);
  panel().querySelector<HTMLElement>(".assistant-steps > button")!.click();
  const work = () => [texts(".assistant-steps > button"), texts("[data-assistant-tool-uses] > li")];
  await stop();
  const ended = [["读了 1 章"], ["读了「渡口」", "子任务：通读前五章已停止"]];
  await expect.poll(work).toEqual(ended);
  await send(MESSAGE);
  await expect.poll(() => shown().messages).toEqual([FIRST, MESSAGE]);
  const waits = texts(".assistant-steps > button");
  control()!.click();
  await expect.poll(() => shown().field).toBe(MESSAGE);
  server.release(CANCEL);
  await expect.poll(() => shown().status).toEqual(["任务已取消。"]);
  await workspace.reload();
  await expect.poll(work).toEqual(ended);
  expect({ waits, unexpected: server.unexpected }).toEqual({ waits: ["读了 1 章"], unexpected: [] });
});

it.each(["before", "after"])("starts a new Conversation with `新对话` during the wait, with the answer of 停止 %s the message", async (order) => {
  const { server, commands, places } = await messageDuringStop();
  named("新对话").click();
  await expect.poll(shown).toEqual({ field: MESSAGE, control: "发送", lines: [], status: [], messages: [] });
  if (order === "before") server.release(CANCEL);
  messageField().focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(commands).toEqual(["cancel", "message"]);
  if (order === "after") server.release(CANCEL);
  await expect.poll(shown).toEqual({ ...WAITS, messages: [MESSAGE] });
  await expect.poll(() => server.earlierRuns.get(RUN)!.status).toBe("cancelled");
  expect({ places: places(), unexpected: server.unexpected }).toEqual({ places: [{ kind: "new" }], unexpected: [] });
});

const EMPTY = { field: MESSAGE, control: "发送", lines: [], status: [], messages: [] };

it("follows the stopped Run no more after `新对话`, and shows no failure of its reads", async () => {
  const { server } = await messageDuringStop();
  const read = `GET ${P}/agent-runs/${RUN}`;
  const { last } = server.watch;
  named("新对话").click();
  await expect.poll(shown).toEqual(EMPTY);
  const open = server.watch.open;
  const reads = server.requests.filter((name) => name === read).length;
  server.refuse.add(read);
  if (!last.closed) last.end();
  await new Promise((resolve) => setTimeout(resolve, 300));
  const after = server.requests.filter((name) => name === read).length - reads;
  const view = shown();
  // The read of the stopped Run for the editor goes on alone, and a failure of it shows nothing.
  server.release(CANCEL);
  await expect.poll(() => server.requests.filter((name) => name === read).length).toBe(reads + after + 1);
  await quiet();
  expect({ open, after, view, late: shown(), unexpected: server.unexpected })
    .toEqual({ open: 0, after: 0, view: EMPTY, late: EMPTY, unexpected: [] });
});

it("shows no failure from before `新对话` in the empty view", async () => {
  const { server } = await messageDuringStop();
  server.refuse.add(`GET ${P}/agent-runs/${RUN}`);
  server.watch.last.end();
  await expect.poll(() => shown().status).toEqual(["请求结果暂不可读取，请重新加载页面。"]);
  named("新对话").click();
  await expect.poll(shown).toEqual(EMPTY);
  expect(server.unexpected).toEqual([]);
});

it("shows the empty view of `新对话` after a reload, and sends at once while a read of the stopped Run has no answer", async () => {
  const { server, workspace, commands, places } = await messageDuringStop();
  const read = `GET ${P}/agent-runs/${RUN}`;
  named("新对话").click();
  await expect.poll(shown).toEqual(EMPTY);
  const reads = server.requests.filter((name) => name === read).length;
  await workspace.reload(false, { between: async () => {
    server.hold(CANCEL);
    server.silent = (name) => name === read;
  } });
  await expect.poll(shown).toEqual(EMPTY);
  const again = server.requests.filter((name) => name === read).length - reads;
  messageField().focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(commands).toEqual(["cancel", "cancel", "message"]);
  await expect.poll(shown).toEqual({ ...WAITS, messages: [MESSAGE] });
  expect({ again, places: places(), unexpected: server.unexpected }).toEqual({ again: 0, places: [{ kind: "new" }], unexpected: [] });
});

/** Another Conversation is in 历史对话. */
function withOther({ server }: Page) {
  const time = "2026-11-27T09:00:00.000Z";
  server.conversations = [{ conversation_id: OTHER, label: "另一个对话", first_run_created_at: time, newest_run_created_at: time,
    newest_run_status: "completed" }];
  const newest = { ...server.run!, run_id: OTHER_RUN, conversation_id: OTHER, status: "completed" as const };
  server.routes.set(`GET ${P}/conversations/${OTHER}`, () => jsonResponse({ ...conversationFixture, project_scope: scope,
    conversation_id: OTHER, completeness: "complete", runs: [{ run_id: OTHER_RUN, author_message: "另一个问题", chapter_id: CHAPTER,
      status: "completed", created_at: time, decision: { kind: "absent" }, results: [], unknown_create_successor: { kind: "absent" } }],
    newest_run: newest }));
}
async function openOther() {
  named("历史对话").click();
  const row = () => document.querySelector<HTMLElement>(`[data-assistant-conversation-entry="${OTHER}"]`);
  await expect.poll(row).not.toBeNull();
  row()!.click();
}

it.each(["before", "after"])("sends the message in a Conversation of `历史对话`, with the answer of 停止 %s the message", async (order) => {
  const page = await messageDuringStop();
  const { server, commands, places } = page;
  withOther(page);
  await openOther();
  await expect.poll(shown).toEqual({ field: MESSAGE, control: "发送", lines: [], status: [], messages: ["另一个问题"] });
  if (order === "before") server.release(CANCEL);
  messageField().focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(commands).toEqual(["cancel", "message"]);
  if (order === "after") server.release(CANCEL);
  await expect.poll(() => server.earlierRuns.get(RUN)!.status).toBe("cancelled");
  await expect.poll(() => shown().control).toBe("停止");
  expect({ places: places(), unexpected: server.unexpected }).toEqual({
    places: [{ kind: "existing", conversation_id: OTHER, after_run_id: OTHER_RUN }], unexpected: [] });
});

// The Run can have made a suggestion in the last second before its end.
it("reads the suggestion of the stopped Run when the author opens another Conversation during its last read", async () => {
  const page = await messageDuringStop({ proposals: [{ proposalId: PROPOSAL, decisionId: DECISION }] });
  const { server } = page;
  withOther(page);
  const read = `GET ${P}/agent-runs/${RUN}`;
  server.hold(read);
  server.run = { ...server.run!, results: [{ kind: "proposal", decision_id: DECISION, proposal_id: PROPOSAL, locations: [LOCATION] }] };
  server.release(CANCEL);
  await expect.poll(() => server.isHeld(read)).toBe(true);
  await openOther();
  await expect.poll(() => shown().messages).toEqual(["另一个问题"]);
  server.release(read);
  await expect.poll(() => server.requests).toContain(`GET ${P}/proposals/${PROPOSAL}`);
  expect(server.unexpected).toEqual([]);
});

it("has the message in the field after a reload, and the same 停止 goes again", async () => {
  const { server, workspace, commands, places } = await messageDuringStop();
  await workspace.reload(false, { between: async () => { server.hold(CANCEL); } });
  await expect.poll(shown).toEqual({ field: MESSAGE, control: "发送", lines: [STOPPING], status: [], messages: [FIRST] });
  messageField().focus();
  await userEvent.keyboard("{Enter}");
  await expect.poll(shown).toEqual(WAITS);
  server.releaseAll();
  await expect.poll(commands).toEqual(["cancel", "cancel", "message"]);
  expect({ places: places(), unexpected: server.unexpected }).toEqual({ places: [AFTER], unexpected: [] });
});
