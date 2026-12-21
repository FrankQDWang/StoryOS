import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import { NO_RESULT_SENTENCE } from "../../src/assistant-run-outcome.ts";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import steerFixture from "../../../../generated/golden-wire/storyos-public-release-1/steer-agent-run.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { RELEASE_1_OPERATIONS } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import {
  addDraftReferences, clearDraftReferences, draftEntries, selectionReferencesKey,
} from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { runWatchFake } from "./run-watch-fake.ts";
import { authorCanSend } from "./send-control.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// The versions of a turn in the assistant panel (#2407, ADR 0137 to ADR 0139): the row of each turn, 重新生成, and
// the change of the version; and a branch of a Conversation (#2408, ADR 0140). The panel shows one path and follows
// only its last Run.
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const P = `/api/v1/projects/${PROJECT}`;
const CONVERSATION = agentRunFixture.conversation_id;
const id = (suffix: string) => `018f0000-0000-7001-8000-0000000240${suffix}`;
const [EARLIER, FIRST, SECOND, LATER] = [id("01"), id("02"), id("03"), id("04")];
// The Run of a new version, which the Server creates after each Run of the original.
const NEW = id("06");
/** The admission of a 重新生成 of the Server: 202, and the new Run in the operation and in the effect. */
const admittedVersion = (effect: object = {}) => jsonResponse({ ...createFixture, project_scope: scope,
  conversation_id: CONVERSATION, operation_ref: { kind: "agent_run", run_id: NEW },
  effect: { ...createFixture.effect, conversation_id: CONVERSATION, run_id: NEW, ...effect } }, 202);
// A branch and its first Run, whose Run ID comes after each Run of the original.
const [BRANCH, BRANCH_RUN] = [id("21"), id("22")];
// A second branch, of a turn that the branch `BRANCH` has from its original.
const NEXT_BRANCH = id("23");
// A version of the turn of `EARLIER` in the original, admitted after `LATER`.
const NEWEST = id("05");
const KEPT = `reasoning_effort:${OWNER}:${PROJECT}`;
const OTHER_CHAPTER = "这一轮是在另一章提问的，请回到那一章后再重新生成。";
const REGENERATE_FAILED = "没能重新生成，请稍后再试。";
const problem = (code: string, status: number) => jsonResponse({ schema_id: "storyos.problem.v1", code,
  message: "No." }, status);

// A completed Run has its final answer also as its `answer` result, as the Server gives it.
const answered = (runId: string, text: string, status = "completed") => ({ ...agentRunFixture, project_scope: scope,
  run_id: runId, conversation_id: CONVERSATION, status,
  results: status === "completed" ? [{ kind: "answer", decision_id: id("90"), text }] : [],
  decision: status === "completed" ? { kind: "advisory", decision_id: id("90"), selected: true, text,
    continuation: { kind: "absent" } } : { kind: "absent" } });
const row = (runId: string, message: string, text: string, versions?: string[]) => ({
  ...conversationFixture.runs[0], run_id: runId, conversation_id: CONVERSATION, chapter_id: CHAPTER,
  author_message: message, status: "completed", results: answered(runId, text).results,
  decision: answered(runId, text).decision, ...(versions === undefined ? {} : { versions }) });

type Answer = (init: RequestInit | undefined) => Response | Promise<Response>;
let cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const step of cleanup.reverse()) await step();
  cleanup = [];
  localStorage.removeItem(KEPT);
});

/**
 * Opens the panel on the stored path `EARLIER` → `SECOND` (the second of two versions), with a fake Server that answers
 * only the exact requests of the test: each request takes the next answer of its queue, and each other request fails.
 */
async function openPanel(current: object = answered(SECOND, "Second answer."),
  { canSubmit = true, waitsForSave = false, record = {}, first }: { canSubmit?: boolean; waitsForSave?: boolean;
    record?: object; first?: (serve: (name: string, ...answers: (Answer | object)[]) => void) => void } = {}) {
  const queues = new Map<string, Answer[]>();
  const unexpected: string[] = [];
  // Each request of the panel, by its method and its path, in its order.
  const asked: string[] = [];
  const bodies: Record<string, unknown>[] = [];
  const sourceReads: string[] = [];
  const serve = (name: string, ...answers: (Answer | object)[]) => queues.set(name, [...queues.get(name) ?? [],
    ...answers.map((answer) => typeof answer === "function" ? answer as Answer : () => jsonResponse(answer))]);
  /** Holds the next answer of `name` until the test gives it. */
  const hold = (name: string) => {
    let give: (answer: Response) => void = () => {};
    const given = new Promise<Response>((resolve) => { give = resolve; });
    const state = { asked: false };
    serve(name, () => {
      state.asked = true;
      return given;
    });
    return { state, give };
  };
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const name = `${init?.method ?? "GET"} ${url.pathname}${url.search}`;
    // The current turn of a settled Run reads its research sources one time; these Runs have none.
    const sources = [EARLIER, FIRST, SECOND, LATER, NEWEST, NEW, BRANCH_RUN].find((runId) =>
      name === `GET ${P}/agent-runs/${runId}/research-sources`);
    asked.push(name);
    if (sources !== undefined && !sourceReads.includes(sources)) {
      sourceReads.push(sources);
      return jsonResponse({ ...sourcesFixture, project_scope: scope, run_id: sources, snapshots: [], gaps: [],
        unknown_calls: [] });
    }
    const answer = queues.get(name)?.shift();
    if (answer === undefined) {
      unexpected.push(name);
      throw new TypeError(`unexpected request ${name}`);
    }
    if (init?.body !== undefined) bodies.push(JSON.parse(String(init.body)) as Record<string, unknown>);
    return await answer(init);
  };
  serve(`GET ${P}/assistance`, { ...assistanceFixture, project_scope: scope });
  serve(`GET ${P}/skills`, { ...skillsFixture, project_scope: scope, skills: [] });
  serve(`GET ${P}/agent-runs/${SECOND}`, current);
  // The answers of the requests that the panel sends before the test has it.
  first?.(serve);
  seedProseRequest({ scope, chapterId: CHAPTER, conversationId: CONVERSATION, message: "Second question.",
    correlationId: id("11"), idempotencyKey: id("12"), snapshotId: id("13"), runId: SECOND, versions: [FIRST, SECOND],
    history: [{ requestId: id("14"), chapterId: CHAPTER, conversationId: CONVERSATION, runId: EARLIER,
      run: answered(EARLIER, "Earlier answer."), message: "Earlier question.", status: "completed",
      result: "Earlier answer." }], ...record });
  const panelHost = openPanelHost();
  const { host } = panelHost;
  cleanup.push(async () => {
    await panelHost.close();
    expect(unexpected).toEqual([]);
  });
  // The context of the panel: during the automatic save, a send waits for its end.
  const render = (state: { canSubmit: boolean; waitsForSave: boolean }) => act(async () => {
    panelHost.root.render(createElement(WritingAssistantPanel, { collapsed: false,
      context: { scope, chapterId: CHAPTER, ...state, baseUrl: location.origin, fetchImpl, cryptoImpl: crypto } }));
  });
  await render({ canSubmit, waitsForSave });
  const currentTurn = () => host.querySelector("[data-assistant-current-run]");
  const history = () => host.querySelector(`[data-assistant-history-run="${EARLIER}"]`);
  /**
   * The controls of the row of a turn by their names, with `off` for a control that is off, and the shown text of its
   * counter. A row with a counter also has the name that a screen reader reads.
   */
  const rowOf = (turn: Element | null) => {
    const actions = turn?.querySelector("[data-answer-actions]");
    if (actions == null) return null;
    const group = actions.querySelector("[role=group]");
    return { controls: [...actions.querySelectorAll("button")].map((button) =>
      `${button.getAttribute("aria-label")}${button.disabled ? " off" : ""}`),
    counter: actions.querySelector("[data-version-counter]")?.textContent ?? null,
    ...(group === null ? {} : { named: group.getAttribute("aria-label") }) };
  };
  const answers = (turn: Element | null) => [...turn?.querySelectorAll(".assistant-result, [data-assistant-result-loading], [data-assistant-run-status]") ?? []]
    .map((line) => line.textContent);
  await expect.poll(() => answers(currentTurn())).toEqual([(current as { status: string }).status === "completed"
    ? "Second answer." : "正在处理…"]);
  return { host, serve, hold, bodies, unexpected, requests: () => [...asked], current: currentTurn, history, row: rowOf,
    answers, render,
    /** A reload: a new root on the host with the same session storage, and the panel again. */
    reload: async () => {
      serve(`GET ${P}/assistance`, { ...assistanceFixture, project_scope: scope });
      serve(`GET ${P}/skills`, { ...skillsFixture, project_scope: scope, skills: [] });
      await panelHost.reload();
      await render({ canSubmit, waitsForSave });
    },
    /** The number of the answers of `name` that no request took yet. */
    left: (name: string) => queues.get(name)?.length ?? 0,
    status: () => host.querySelector("[role=status]")?.textContent ?? null,
    click: async (turn: Element | null, name: string) => {
      await userEvent.click(turn!.querySelector<HTMLButtonElement>(`[data-answer-actions] [aria-label="${name}"]`)!);
    } };
}
type Panel = Awaited<ReturnType<typeof openPanel>>;

/** Serves the steps of a command before its answer. */
const commandSteps = (panel: Panel) => {
  panel.serve(`GET ${P}/manuscript/tree`, { ...treeFixture, project_scope: scope,
    snapshot: { ...treeFixture.snapshot, project_scope: scope } });
  panel.serve(`POST ${P}/anti-forgery-challenges`, challengeFixture);
};

/** The shown text of the counter of version `n` of `m`, and the name that a screen reader reads. */
const counted = (n: number, m: number) => ({ counter: `${n}/${m}`, named: `第 ${n} 版，共 ${m} 版` });
const THROUGH = (runId: string) => `GET ${P}/conversations/${CONVERSATION}?through_run_id=${runId}`;
/** A read of the path of `CONVERSATION` with the rows `rows`, the oldest first. */
const pathOf = (...rows: object[]) => ({ ...conversationFixture, project_scope: scope, conversation_id: CONVERSATION,
  completeness: "complete", runs: rows });

it("shows 重新生成 after 复制 only on the last turn, and the counter of a turn with two versions", async () => {
  const panel = await openPanel();

  await expect.poll(() => ({ history: panel.row(panel.history()), current: panel.row(panel.current()) })).toEqual({
    history: { controls: ["复制", "从这里分出新对话"], counter: null },
    current: { controls: ["复制", "重新生成", "从这里分出新对话", "上一版", "下一版 off"], ...counted(2, 2) } });
});

it("shows the counter with the arrows off, and no 重新生成 and no 从这里分出新对话, while the Run of the last turn works",
  async () => {
    const panel = await openPanel(answered(SECOND, "", "claimed"));
    panel.serve(`GET ${P}/agent-runs/${SECOND}/watch`, () => new Promise<Response>(() => {}));

    await expect.poll(() => panel.row(panel.current())).toEqual({ controls: ["上一版 off", "下一版 off"],
      ...counted(2, 2) });
    await expect.poll(() => panel.row(panel.history())).toEqual({ controls: ["复制"], counter: null });
  });

it("shows no 重新生成 when its press could not start, because the composer can neither send nor wait for the save",
  async () => {
    const panel = await openPanel(undefined, { canSubmit: false, waitsForSave: false });

    await expect.poll(() => panel.row(panel.current())).toEqual({ controls: ["复制", "从这里分出新对话", "上一版", "下一版 off"],
      ...counted(2, 2) });
  });

// A waiting Run with no result is settled for the follow, and the Server counts it as in work: no 重新生成 (#2417).
it("shows the sentence of a waiting Run with no result, and no 重新生成 on its turn", async () => {
  const watch = runWatchFake();
  const panel = await openPanel(answered(SECOND, "", "claimed"), { record: { ...PATH, versions: undefined },
    first: (serve) => serve(`GET ${P}/agent-runs/${SECOND}/watch`, (init) => watch.answer(init)) });
  await expect.poll(() => watch.open).toBe(1);

  await act(async () => { watch.last.send(answered(SECOND, "", "waiting")); });
  await expect.poll(() => panel.answers(panel.current())).toEqual([NO_RESULT_SENTENCE]);

  expect(panel.row(panel.current())?.controls.includes("重新生成")).toBe(false);
});

it("sends 重新生成 with the shown effort, and shows the new version as a Run that works with the new count",
  async () => {
    localStorage.setItem(KEPT, "low");
    const panel = await openPanel();
    commandSteps(panel);
    const command = panel.hold(`POST ${P}/agent-runs`);

    await panel.click(panel.current(), "重新生成");
    await expect.poll(() => command.state.asked).toBe(true);
    const atClick = { answers: panel.answers(panel.current()), row: panel.row(panel.current()) };
    panel.serve(`GET ${P}/agent-runs/${NEW}`, answered(NEW, "Third answer."));
    command.give(admittedVersion({ closed_proposal_ids: [id("50")] }));
    await expect.poll(() => panel.answers(panel.current())).toEqual(["Third answer."]);
    const input = panel.bodies.at(-1)?.create_agent_run_input as Record<string, unknown>;

    await expect.poll(() => ({ atClick, conversation: input.conversation, effort: input.reasoning_effort,
      message: input.author_message, row: panel.row(panel.current()) })).toEqual({
      atClick: { answers: ["正在处理…"], row: { controls: ["上一版 off", "下一版 off"], ...counted(3, 3) } },
      conversation: { kind: "version", conversation_id: CONVERSATION, run_id: SECOND },
      effort: "low", message: undefined,
      row: { controls: ["复制", "重新生成", "从这里分出新对话", "上一版", "下一版 off"], ...counted(3, 3) } });
  });

it.each([
  ["invalid_chapter_join", 422, OTHER_CHAPTER],
  ["turn_request_unreadable", 422, REGENERATE_FAILED],
  ["resource_unavailable", 404, REGENERATE_FAILED],
])("shows the earlier version again with its sentence after the refusal %s (%i) of 重新生成", async (code, status,
  sentence) => {
  const panel = await openPanel();
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, () => problem(code, status));
  // A refusal of the command reads the assistance again, as a refused send does.
  panel.serve(`GET ${P}/assistance`, { ...assistanceFixture, project_scope: scope });

  await panel.click(panel.current(), "重新生成");
  await expect.poll(panel.status).toBe(sentence);
  await expect.poll(() => panel.left(`GET ${P}/assistance`)).toBe(0);

  await expect.poll(() => ({ answers: panel.answers(panel.current()), row: panel.row(panel.current()) })).toEqual({
    answers: ["Second answer."], row: { controls: ["复制", "重新生成", "从这里分出新对话", "上一版", "下一版 off"], ...counted(2, 2) } });
});

it("searches the Run of a 重新生成 after an answer 503, and shows the earlier version with its sentence when the "
  + "search finds none", async () => {
  const panel = await openPanel();
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, () => problem("unavailable", 503));
  panel.serve(`GET ${P}/activity?snapshot_id=${treeFixture.snapshot.snapshot_id}`
    + "&protocol_release=storyos.public.release.1",
  () => new Response("", { headers: { "content-type": "text/event-stream" } }));
  panel.serve(THROUGH(SECOND), pathOf(row(EARLIER, "Earlier question.", "Earlier answer."),
    row(SECOND, "Second question.", "Second answer.", [FIRST, SECOND])));
  panel.serve(`GET ${P}/agent-runs/${SECOND}`, answered(SECOND, "Second answer."));

  await panel.click(panel.current(), "重新生成");
  await expect.poll(panel.status).toBe(REGENERATE_FAILED);
  await expect.poll(() => panel.left(`GET ${P}/agent-runs/${SECOND}`)).toBe(0);

  await expect.poll(() => ({ answers: panel.answers(panel.current()), row: panel.row(panel.current()) })).toEqual({
    answers: ["Second answer."], row: { controls: ["复制", "重新生成", "从这里分出新对话", "上一版", "下一版 off"], ...counted(2, 2) } });
});

it("puts the message and its reference back into the input when the Server refuses it after a Run that has a "
  + "following turn, and shows the newest path", async () => {
  const panel = await openPanel();
  addDraftReferences(scope, [{ moved: false, label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1,
    last: 1 } }, reference: { kind: "chapter_text", chapter_id: CHAPTER, base_authoritative_revision_id: REVISION,
    coordinate_profile: "storyos.editor.utf16-code-unit.v1", start: { manuscript_block_id: BLOCK, offset: 0 },
    end: { manuscript_block_id: BLOCK, offset: 4 } } }]);
  cleanup.push(async () => { clearDraftReferences(scope, draftEntries(scope).map(({ key }) => key)); });
  const labels = () => [...panel.host.querySelectorAll("[data-selection-reference-label]")]
    .map((label) => label.textContent);
  await expect.poll(labels).toEqual(["第 1 章 渡口（第 1 段）"]);
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, () => problem("run_has_following_turn", 409));
  panel.serve(`GET ${P}/conversations/${CONVERSATION}`, pathOf(row(EARLIER, "Earlier question.", "Earlier answer."),
    row(SECOND, "Second question.", "Second answer.", [FIRST, SECOND]), row(LATER, "Later question.", "Later answer.")));
  panel.serve(`GET ${P}/agent-runs/${LATER}`, answered(LATER, "Later answer."));
  const field = panel.host.querySelector("textarea")!;

  await userEvent.type(field, "Next question.");
  await userEvent.click(panel.host.querySelector("button.send-button")!);
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Later answer."]);

  expect({ status: panel.status(), text: field.value, labels: labels(),
    conversation: (panel.bodies.at(-1)?.create_agent_run_input as Record<string, unknown>).conversation }).toEqual({
    status: "这段对话有了新的消息，已显示最新内容。你的消息已放回输入框。", text: "Next question.",
    labels: ["第 1 章 渡口（第 1 段）"],
    conversation: { kind: "existing", conversation_id: CONVERSATION, after_run_id: SECOND } });
});

it("shows 正在读取结果… from the click of 上一版 until the read, then the path through that version", async () => {
  const panel = await openPanel();
  const read = panel.hold(THROUGH(FIRST));

  await panel.click(panel.current(), "上一版");
  await expect.poll(() => read.state.asked).toBe(true);
  const atClick = { answers: panel.answers(panel.current()), row: panel.row(panel.current()),
    history: panel.answers(panel.history()) };
  panel.serve(`GET ${P}/agent-runs/${FIRST}`, answered(FIRST, "First answer."));
  read.give(jsonResponse(pathOf(row(EARLIER, "Earlier question.", "Earlier answer."),
    row(FIRST, "Second question.", "First answer.", [FIRST, SECOND]))));
  await expect.poll(() => panel.answers(panel.current())).toEqual(["First answer."]);

  await expect.poll(() => ({ atClick, row: panel.row(panel.current()), history: panel.answers(panel.history()),
    followed: panel.host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-run-id") })).toEqual({
    atClick: { answers: ["正在读取结果…"], row: { controls: ["上一版 off", "下一版"], ...counted(1, 2) },
      history: ["Earlier answer."] },
    row: { controls: ["复制", "重新生成", "从这里分出新对话", "上一版 off", "下一版"], ...counted(1, 2) },
    history: ["Earlier answer."], followed: FIRST });
});

it("shows the turns after another version, and follows the Run of the last turn of that path", async () => {
  const panel = await openPanel();
  panel.serve(THROUGH(FIRST), pathOf(row(EARLIER, "Earlier question.", "Earlier answer."),
    row(FIRST, "Second question.", "First answer.", [FIRST, SECOND]), row(LATER, "Later question.", "Later answer.")));
  panel.serve(`GET ${P}/agent-runs/${LATER}`, answered(LATER, "Later answer."));

  await panel.click(panel.current(), "上一版");
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Later answer."]);
  const version = panel.host.querySelector(`[data-assistant-history-run="${FIRST}"]`);

  await expect.poll(() => ({ version: panel.row(version), current: panel.row(panel.current()),
    followed: panel.host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-run-id") })).toEqual({
    version: { controls: ["复制", "从这里分出新对话", "上一版 off", "下一版"], ...counted(1, 2) },
    current: { controls: ["复制", "重新生成", "从这里分出新对话"], counter: null }, followed: LATER });
});

it("keeps the shown version with its sentence when the read of another version fails", async () => {
  const panel = await openPanel();
  panel.serve(THROUGH(FIRST), () => problem("resource_unavailable", 404));

  await panel.click(panel.current(), "上一版");
  await expect.poll(panel.status).toBe("无法切换到这个版本，请稍后再试。");

  await expect.poll(() => ({ answers: panel.answers(panel.current()), row: panel.row(panel.current()) })).toEqual({
    answers: ["Second answer."], row: { controls: ["复制", "重新生成", "从这里分出新对话", "上一版", "下一版 off"], ...counted(2, 2) } });
});

it("gives each version its own state of 复制: a refused copy of the earlier version does not stay on the new one",
  async () => {
    const write = vi.spyOn(navigator.clipboard, "writeText")
      .mockRejectedValue(new DOMException("The page has no clipboard access.", "NotAllowedError"));
    cleanup.push(async () => { write.mockRestore(); });
    const panel = await openPanel();
    const refusal = () => panel.current()?.querySelector("[data-answer-actions] [role=status]")?.textContent ?? null;
    commandSteps(panel);
    const command = panel.hold(`POST ${P}/agent-runs`);

    await panel.click(panel.current(), "复制");
    await expect.poll(refusal).toBe("没能复制，请选中文字后手动复制。");
    await panel.click(panel.current(), "重新生成");
    await expect.poll(() => command.state.asked).toBe(true);
    const atClick = { refusal: refusal(), counter: panel.row(panel.current())?.counter };
    panel.serve(`GET ${P}/agent-runs/${NEW}`, answered(NEW, "Third answer."));
    command.give(admittedVersion());
    await expect.poll(() => panel.answers(panel.current())).toEqual(["Third answer."]);

    expect({ atClick, refusal: refusal(), writes: write.mock.calls.length }).toEqual({
      atClick: { refusal: null, counter: "3/3" }, refusal: null, writes: 1 });
  });

it("waits for the automatic save before it sends 重新生成, as a message does", async () => {
  const panel = await openPanel(undefined, { canSubmit: false, waitsForSave: true });

  await panel.click(panel.current(), "重新生成");
  await expect.poll(() => panel.row(panel.current())?.counter).toBe("3/3");
  const waiting = { answers: panel.answers(panel.current()), bodies: panel.bodies.length };
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, () => admittedVersion());
  panel.serve(`GET ${P}/agent-runs/${NEW}`, answered(NEW, "Third answer."));
  await panel.render({ canSubmit: true, waitsForSave: false });
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Third answer."]);

  expect({ waiting, conversation: (panel.bodies.at(-1)?.create_agent_run_input as Record<string, unknown>).conversation })
    .toEqual({ waiting: { answers: ["正在处理…"], bodies: 0 },
      conversation: { kind: "version", conversation_id: CONVERSATION, run_id: SECOND } });
});

it("shows the earlier version with its sentence when the save that a held 重新生成 waits for fails", async () => {
  const panel = await openPanel(undefined, { canSubmit: false, waitsForSave: true });

  await panel.click(panel.current(), "重新生成");
  await expect.poll(() => panel.row(panel.current())?.counter).toBe("3/3");
  await panel.render({ canSubmit: false, waitsForSave: false });
  await expect.poll(panel.status).toBe(REGENERATE_FAILED);

  await expect.poll(() => ({ answers: panel.answers(panel.current()), row: panel.row(panel.current()),
    bodies: panel.bodies.length })).toEqual({ answers: ["Second answer."], row: { controls: ["复制", "从这里分出新对话", "上一版", "下一版 off"], ...counted(2, 2) },
      bodies: 0 });
});

it("keeps the stored steering input that waits for its resend, and its text in the input, through a 重新生成",
  async () => {
    const key = `run_control:${OWNER}:${PROJECT}`;
    sessionStorage.setItem(key, JSON.stringify({ kind: "guidance", resend: true, scope, runId: SECOND,
      conversationId: CONVERSATION, idempotencyKey: id("21"), request: {
        command_schema: RELEASE_1_OPERATIONS.steerAgentRun.requestSchema, steer_agent_run_input: {
          conversation_id: CONVERSATION, correlation_id: id("22"), author_message: { text: "Waiting guidance." } } } }));
    cleanup.push(async () => { sessionStorage.removeItem(key); });
    const panel = await openPanel();
    const field = panel.host.querySelector("textarea")!;
    await expect.poll(() => field.value).toBe("Waiting guidance.");
    commandSteps(panel);
    panel.serve(`POST ${P}/agent-runs`, () => admittedVersion());
    panel.serve(`GET ${P}/agent-runs/${NEW}`, answered(NEW, "Third answer."));

    await panel.click(panel.current(), "重新生成");
    await expect.poll(() => panel.answers(panel.current())).toEqual(["Third answer."]);

    expect({ stored: sessionStorage.getItem(key) !== null, text: field.value,
      message: (panel.bodies.at(-1)?.create_agent_run_input as Record<string, unknown>).author_message }).toEqual({
      stored: true, text: "Waiting guidance.", message: undefined });
  });

/** A completed Run of `conversationId` with the final answer `text`, as the Server gives it: also as its result. */
const final = (runId: string, text: string, conversationId = CONVERSATION) => ({ ...answered(runId, text),
  conversation_id: conversationId });
/** The stored path `EARLIER` → `SECOND`. */
const PATH = { history: [{ requestId: id("14"), chapterId: CHAPTER, conversationId: CONVERSATION,
  runId: EARLIER, run: final(EARLIER, "Earlier answer."), message: "Earlier question.", status: "completed",
  result: "Earlier answer." }] };
/** Gives the panel the styles of the workspace, so that a test reads what shows. */
const styled = async () => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  cleanup.push(async () => { styles.remove(); });
};
/** The shown turns of the panel: the earlier turns, the answer of the current turn, the line of a branch with the turn
 * above it, whether the row of the current turn shows, and the focus. */
const branchState = (panel: Panel) => {
  const line = panel.host.querySelector("[data-assistant-branch-line]");
  const above = line?.previousElementSibling;
  const actions = panel.current()?.querySelector("[data-answer-actions]");
  return {
    turns: [...panel.host.querySelectorAll("[data-assistant-history-run]")]
      .map((turn) => turn.getAttribute("data-assistant-history-run")),
    current: panel.current() === null ? null : panel.answers(panel.current()),
    line: line == null ? null : { text: line.textContent, after: above?.hasAttribute("data-assistant-current-run")
      ? "current" : above?.getAttribute("data-assistant-history-run") ?? null,
    origin: line.querySelector<HTMLButtonElement>("[data-assistant-branch-origin]")?.disabled === false },
    rowShows: actions == null ? null : getComputedStyle(actions).opacity === "1",
    focused: document.activeElement === panel.host.querySelector("textarea"),
  };
};
/** The exits of the panel and its send: 新对话, 历史对话, 原对话, and the send button with a message. */
const exitsOf = async (panel: Panel) => {
  const draft = field(panel).value;
  await userEvent.fill(field(panel), "Can I send?");
  const exits = {
    newConversation: panel.host.querySelector<HTMLButtonElement>("[data-assistant-new-conversation]")?.disabled === false,
    history: panel.host.querySelector<HTMLButtonElement>("[data-assistant-conversation-history]")?.disabled === false,
    origin: panel.host.querySelector<HTMLButtonElement>("[data-assistant-branch-origin]")?.disabled === false,
    send: authorCanSend(panel.host),
  };
  await userEvent.fill(field(panel), draft);
  return exits;
};
const field = (panel: Panel) => panel.host.querySelector<HTMLTextAreaElement>("textarea")!;
const send = async (panel: Panel) => {
  await userEvent.click(panel.host.querySelector<HTMLButtonElement>(
    "form[data-writing-assistant-composer] button.send-button")!);
};
/** The admission of the first message of a branch: the new Conversation `conversation` and its Run. */
const admissionOf = (conversation: string) => () => jsonResponse({ ...createFixture, project_scope: scope,
  conversation_id: conversation, operation_ref: { kind: "agent_run", run_id: BRANCH_RUN },
  effect: { ...createFixture.effect, conversation_id: conversation, run_id: BRANCH_RUN } }, 202);
const branchAdmission = admissionOf(BRANCH);

it.each([
  ["the last turn", "current", [EARLIER], "Second answer."],
  ["an earlier turn", "history", [], "Earlier answer."],
] as const)("shows the branch view at the click of 从这里分出新对话 on %s with no request: that turn is the last turn, "
  + "with its row and the line below it, the exits are open, and 新对话 leaves it", async (_, place, turns, answer) => {
  await styled();
  const panel = await openPanel(final(SECOND, "Second answer."), { record: PATH });
  const asked = panel.requests();

  await panel.click(place === "current" ? panel.current() : panel.history(), "从这里分出新对话");
  await userEvent.unhover(panel.host);
  const atClick = { ...branchState(panel), row: panel.row(panel.current()), exits: await exitsOf(panel),
    requests: panel.requests().slice(asked.length) };
  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-new-conversation]")!);

  expect({ atClick, left: branchState(panel) }).toEqual({
    // The branch point has no 重新生成 and no version switch in the view.
    // "No request" is no command and no read that the view waits for. Each current turn reads its research sources
    // one time, so a view at an earlier turn reads those of that turn, and nothing else.
    atClick: { turns, current: [answer], line: { text: "分自原对话", after: "current", origin: true }, rowShows: true,
      focused: true, row: { controls: ["复制", "从这里分出新对话"], counter: null },
      exits: { newConversation: true, history: true, origin: true, send: true },
      requests: place === "history" ? [`GET ${P}/agent-runs/${EARLIER}/research-sources`] : [] },
    left: { turns: [], current: null, line: null, rowShows: null, focused: false } });
});

// The view of a turn that is not the current turn has no Run read: its Run is the data of the page. The author can
// press 从这里分出新对话 on it again and send. After a reload whose read of that Run waits or fails, the author sends
// from the record that the reload restored.
it.each([
  ["an earlier turn", "page"],
  ["a turn that a stored branch has from its original", "page"],
  ["an earlier turn, after a reload whose read of its Run waits", "held"],
  ["an earlier turn, after a reload whose read of its Run fails", "failed"],
] as const)("sends the first message of the branch view at %s as a branch at that turn", async (place, reload) => {
  const original = place.startsWith("a turn that");
  const panel = await openPanel(final(SECOND, "Second answer.", original ? BRANCH : CONVERSATION), { record: original
    ? { ...PATH, conversationId: BRANCH, versions: undefined, branchedFrom: { conversationId: CONVERSATION,
      runId: EARLIER } } : PATH });
  await panel.click(panel.history(), "从这里分出新对话");
  const read = reload === "held" ? panel.hold(`GET ${P}/agent-runs/${EARLIER}`) : undefined;
  if (reload === "failed") panel.serve(`GET ${P}/agent-runs/${EARLIER}`, () => problem("resource_unavailable", 404));
  if (reload !== "page") {
    await panel.reload();
    await expect.poll(() => panel.left(`GET ${P}/agent-runs/${EARLIER}`)).toBe(0);
  }
  if (read !== undefined) await expect.poll(() => read.state.asked).toBe(true);
  const asked = panel.requests().length;
  const identity = () => panel.host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-request-id");
  const first = identity();
  // In the page, the second press starts the same view again, as a record with a new identity.
  if (reload === "page") await panel.click(panel.current(), "从这里分出新对话");
  const view = { ...branchState(panel), again: identity() !== first, rowShows: undefined, focused: undefined,
    row: panel.row(panel.current()),
    exits: await exitsOf(panel), requests: panel.requests().slice(asked),
    status: reload === "failed" ? panel.status() !== null : false };
  // The new branch of a turn from the original is another Conversation than the branch that has that turn.
  const branch = original ? NEXT_BRANCH : BRANCH;
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, admissionOf(branch));
  panel.serve(`GET ${P}/agent-runs/${BRANCH_RUN}`, final(BRANCH_RUN, "Branch answer.", branch));
  await userEvent.fill(field(panel), "Branch question.");

  await userEvent.keyboard("{Enter}");
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Branch answer."]);
  const sent = panel.bodies.filter((body) => "create_agent_run_input" in body)
    .map((body) => (body.create_agent_run_input as { conversation: unknown }).conversation);

  expect({ view, sent, turns: branchState(panel).turns }).toEqual({
    view: { turns: [], current: ["Earlier answer."], line: { text: "分自原对话", after: "current", origin: true },
      again: reload === "page", rowShows: undefined, focused: undefined,
      row: { controls: ["复制", "从这里分出新对话"], counter: null },
      exits: { newConversation: true, history: true, origin: true, send: true }, requests: [],
      // A failed read of its Run shows its sentence in the restored view.
      status: reload === "failed" },
    sent: [{ kind: "branch", run_id: EARLIER }], turns: [EARLIER] });
});

it("counts no reference of the guidance of the turn of the branch view toward the next message", async () => {
  const guidance = [{ steeringInputId: id("31"), labels: ["第 1 章 第 1 段"], references: [{ kind: "chapter_text",
    chapter_id: CHAPTER, base_authoritative_revision_id: REVISION, coordinate_profile: "storyos.editor.utf16-code-unit.v1",
    start: { manuscript_block_id: BLOCK, offset: 0 }, end: { manuscript_block_id: BLOCK, offset: 4 } }] }];
  const panel = await openPanel(final(SECOND, "Second answer."),
    { record: { history: [{ ...PATH.history[0]!, guidance }] } });

  await panel.click(panel.history(), "从这里分出新对话");
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Earlier answer."]);

  expect((JSON.parse(sessionStorage.getItem(selectionReferencesKey(scope)) ?? "null") as
    { run: unknown[] } | null)?.run ?? []).toEqual([]);
});

// After a reload whose read of the branch point failed, the refusal of the first message shows its own sentence in
// the restored view.
it("shows the refusal sentence of the first message of a view whose Run read failed after a reload", async () => {
  const panel = await openPanel(final(SECOND, "Second answer."), { record: PATH });
  await panel.click(panel.history(), "从这里分出新对话");
  panel.serve(`GET ${P}/agent-runs/${EARLIER}`, () => problem("resource_unavailable", 404));
  await panel.reload();
  await expect.poll(() => panel.left(`GET ${P}/agent-runs/${EARLIER}`)).toBe(0);
  await expect.poll(() => panel.status()).not.toBe(null);
  const failed = panel.status();
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, () => problem("run_not_completed", 422));
  panel.serve(`GET ${P}/assistance`, { ...assistanceFixture, project_scope: scope });
  await userEvent.fill(field(panel), "Branch question.");

  await send(panel);
  await expect.poll(() => field(panel).value).toBe("Branch question.");

  expect({ failed: failed === "本次请求未被接收。请检查当前章节和写作助手状态。", status: panel.status(),
    view: { ...branchState(panel), rowShows: undefined, focused: undefined } }).toEqual({ failed: false,
    status: "本次请求未被接收。请检查当前章节和写作助手状态。",
    view: { turns: [], current: ["Earlier answer."], line: { text: "分自原对话", after: "current", origin: true },
      rowShows: undefined, focused: undefined } });
});

it("sends the first message of the branch, shows the view again with the message back after a refusal, and shows "
  + "the branch with its line after the admission", async () => {
  const panel = await openPanel(final(SECOND, "Second answer."), { record: PATH });
  await panel.click(panel.current(), "从这里分出新对话");
  commandSteps(panel);
  const refusal = panel.hold(`POST ${P}/agent-runs`);
  // After a refused command, the panel reads the assistance again.
  panel.serve(`GET ${P}/assistance`, { ...assistanceFixture, project_scope: scope });
  await userEvent.fill(field(panel), "Branch question.");

  await send(panel);
  await expect.poll(() => refusal.state.asked).toBe(true);
  const waiting = { rows: [panel.history(), panel.host.querySelector(`[data-assistant-history-run="${SECOND}"]`)]
    .map(panel.row), origin: branchState(panel).line?.origin };
  refusal.give(problem("run_not_completed", 422));
  await expect.poll(() => panel.status()).toBe("本次请求未被接收。请检查当前章节和写作助手状态。");
  const refused = { ...branchState(panel), rowShows: undefined, message: field(panel).value };
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, branchAdmission);
  panel.serve(`GET ${P}/agent-runs/${BRANCH_RUN}`, final(BRANCH_RUN, "Branch answer.", BRANCH));
  await send(panel);
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Branch answer."]);
  const sent = panel.bodies.filter((body) => "create_agent_run_input" in body)
    .map((body) => (body.create_agent_run_input as { conversation: unknown }).conversation);

  await expect.poll(() => ({ waiting, refused, sent, branch: { ...branchState(panel), rowShows: undefined,
    focused: undefined },
    rows: [panel.host.querySelector(`[data-assistant-history-run="${SECOND}"]`), panel.current()].map(panel.row) }))
    .toEqual({
      // While the send waits, no turn has 从这里分出新对话, and 原对话 is off.
      waiting: { rows: [{ controls: ["复制"], counter: null }, { controls: ["复制"], counter: null }], origin: false },
      refused: { turns: [EARLIER], current: ["Second answer."], line: { text: "分自原对话", after: "current",
        origin: true }, rowShows: undefined, focused: true, message: "Branch question." },
      sent: [{ kind: "branch", run_id: SECOND }, { kind: "branch", run_id: SECOND }],
      branch: { turns: [EARLIER, SECOND], current: ["Branch answer."],
        line: { text: "分自原对话", after: SECOND, origin: true }, rowShows: undefined, focused: undefined },
      // A turn from the original has no 重新生成 and no version switch.
      rows: [{ controls: ["复制", "从这里分出新对话"], counter: null },
        { controls: ["复制", "重新生成", "从这里分出新对话"], counter: null }] });
});

/** Opens a panel whose Run works, and sends a steering message with a reference that waits for its answer. */
async function steered() {
  const watch = runWatchFake();
  const panel = await openPanel(answered(SECOND, "", "claimed"), { record: { ...PATH, versions: undefined },
    first: (serve) => serve(`GET ${P}/agent-runs/${SECOND}/watch`, (init) => watch.answer(init)) });
  await expect.poll(() => watch.open).toBe(1);
  addDraftReferences(scope, [{ moved: false, label: { chapter: "第 1 章 渡口", part: { kind: "paragraphs", first: 1,
    last: 1 } }, reference: { kind: "chapter_text", chapter_id: CHAPTER, base_authoritative_revision_id: REVISION,
    coordinate_profile: "storyos.editor.utf16-code-unit.v1", start: { manuscript_block_id: BLOCK, offset: 0 },
    end: { manuscript_block_id: BLOCK, offset: 4 } } }]);
  cleanup.push(async () => { clearDraftReferences(scope, draftEntries(scope).map(({ key }) => key)); });
  panel.serve(`POST ${P}/anti-forgery-challenges`, challengeFixture);
  const steering = panel.hold(`POST ${P}/agent-runs/${SECOND}/steering-inputs`);
  await userEvent.fill(field(panel), "Shorter, please.");
  await send(panel);
  await expect.poll(() => steering.state.asked).toBe(true);
  await act(async () => { watch.last.send(final(SECOND, "Second answer.")); });
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Second answer."]);
  return { panel, steering, watch };
}

const steerAnswer = (effect: "retained" | "conflicted") => jsonResponse({ ...steerFixture, project_scope: scope,
  receipt: { ...steerFixture.receipt, project_scope: scope,
    ...(effect === "conflicted" ? { result: "conflicted" } : {}) },
  effect: effect === "retained" ? { ...steerFixture.effect, run_id: SECOND } : { kind: "conflicted", reason: "terminal_run" } });
const storedControl = () => sessionStorage.getItem(`run_control:${OWNER}:${PROJECT}`);
/** True for each shown turn that has 从这里分出新对话. */
const forks = (panel: Panel) => [panel.history(), panel.current()]
  .map((turn) => panel.row(turn)?.controls.includes("从这里分出新对话") === true);

// 从这里分出新对话 does not show while a run control of the record waits for its answer, also after a failed answer and
// after a reload that sends it again, so no control goes into a branch view (#2408). It shows after the answer. A
// stored message that waits for its resend holds it too, from the first render until the page load takes it.
it.each([["while the answer waits", "waits"], ["after a failed answer", "failure"],
  ["after a reload that sends it again", "reload"], ["until a retained answer", "retained"],
  ["after a reload, until the page load takes a stored message", "resend"],
  ["after a reload, until an edit removes a stored message", "edit"]] as const)(
  "shows no 从这里分出新对话 while a steering message of the Run waits for its answer, %s", async (_, order) => {
    const { panel, steering } = await steered();
    let again = steering;
    if (order === "failure") {
      steering.give(jsonResponse({ code: "project_store_unavailable" }, 503));
      await expect.poll(() => panel.status()).toBe("操作结果待确认。重新打开后将检查同一条操作，不会创建新任务。");
    } else if (order === "reload") {
      panel.serve(`GET ${P}/agent-runs/${SECOND}`, final(SECOND, "Second answer."));
      panel.serve(`POST ${P}/anti-forgery-challenges`, challengeFixture);
      again = panel.hold(`POST ${P}/agent-runs/${SECOND}/steering-inputs`);
      await panel.reload();
      await expect.poll(() => again.state.asked).toBe(true);
    } else if (order === "resend" || order === "edit") {
      // The page ended after a conflicted answer and before the resend: its message waits in the storage.
      sessionStorage.setItem(`run_control:${OWNER}:${PROJECT}`,
        JSON.stringify({ ...JSON.parse(storedControl()!) as object, resend: true }));
      // The Run read ends before the read of the assistance, which the page load waits for.
      panel.serve(`GET ${P}/agent-runs/${SECOND}`, final(SECOND, "Second answer."));
      const assistance = panel.hold(`GET ${P}/assistance`);
      await panel.reload();
      await expect.poll(() => panel.answers(panel.current())).toEqual(["Second answer."]);
      await expect.poll(() => assistance.state.asked).toBe(true);
      const waiting = forks(panel);
      if (order === "edit") {
        // The edit removes the stored message, as before #2408, so nothing holds the branch before the page load.
        await userEvent.type(field(panel), "!");
        await expect.poll(() => storedControl()).toBe(null);
        expect({ waiting, after: forks(panel) }).toEqual({ waiting: [false, false], after: [true, true] });
        assistance.give(jsonResponse({ ...assistanceFixture, project_scope: scope }));
        return;
      }
      assistance.give(jsonResponse({ ...assistanceFixture, project_scope: scope }));
      await expect.poll(() => panel.status()).toBe("上次的消息未发送，已放回输入框。请检查后重新发送。");

      expect({ waiting, after: forks(panel), message: field(panel).value })
        .toEqual({ waiting: [false, false], after: [true, true], message: "Shorter, please." });
      return;
    }
    const waiting = forks(panel);
    if (order === "retained") {
      again.give(steerAnswer("retained"));
      await expect.poll(() => storedControl()).toBe(null);
    }

    expect({ waiting, after: forks(panel) }).toEqual({ waiting: [false, false],
      after: order === "retained" ? [true, true] : [false, false] });
  });

// 新对话 while a steering message of the Run before it waits: the record selects no control of that Run, so a late
// answer sends nothing as the first message of the new Conversation and writes nothing to it. The composer handles the
// control as before #2408: a retained message leaves the draft with its references; after a reload, the composer sends
// the stored control again, or gives its message back into the field with its sentence.
it.each(["conflicted", "retained", "conflicted, then a reload", "conflicted after a reload", "retained after a reload",
] as const)(
  "sends nothing as the first message of 新对话 for a steering message of the Run before it, with the answer %s",
  async (order) => {
    const { panel, steering, watch } = await steered();
    const sent = storedControl();
    await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-new-conversation]")!);
    let answering = steering;
    if (order.endsWith("after a reload")) {
      // The record of 新对话 reads the Run that it keeps, and the composer sends the stored control again.
      panel.serve(`GET ${P}/agent-runs/${SECOND}`, final(SECOND, "Second answer."));
      panel.serve(`POST ${P}/anti-forgery-challenges`, challengeFixture);
      answering = panel.hold(`POST ${P}/agent-runs/${SECOND}/steering-inputs`);
      await panel.reload();
      await expect.poll(() => answering.state.asked).toBe(true);
    }
    const retained = order.startsWith("retained");
    answering.give(steerAnswer(retained ? "retained" : "conflicted"));
    // A conflicted message stays stored for a resend of its own Run, and a retained one goes.
    await expect.poll(() => retained ? storedControl() === null
      : (JSON.parse(storedControl() ?? "null") as { resend?: boolean } | null)?.resend === true
        && storedControl() !== sent).toBe(true);
    await act(async () => { await Promise.resolve(); });
    if (order === "conflicted, then a reload") {
      panel.serve(`GET ${P}/agent-runs/${SECOND}`, final(SECOND, "Second answer."));
      await panel.reload();
      await expect.poll(() => panel.left(`GET ${P}/agent-runs/${SECOND}`)).toBe(0);
    }
    await act(async () => { await Promise.resolve(); });
    const record = JSON.parse(sessionStorage.getItem(`prose_request:${OWNER}:${PROJECT}`) ?? "null") as
      { guidance?: unknown } | null;
    const again = order.endsWith("after a reload")
      ? [`POST ${P}/agent-runs/${SECOND}/steering-inputs`, `POST ${P}/anti-forgery-challenges`] : [];

    // The references are read before `exitsOf`, whose edit of the field does not change them.
    const references = draftEntries(scope).length;
    expect({ status: panel.status(), message: field(panel).value, references, guidance: record?.guidance,
      exits: await exitsOf(panel),
      commands: panel.requests().filter((name) => name.startsWith("POST")).sort(), open: watch.open }).toEqual({
      // A stored message of a conflicted answer comes back into the field after a reload, with its sentence.
      status: order === "conflicted, then a reload" || order === "conflicted after a reload"
        ? "上次的消息未发送，已放回输入框。请检查后重新发送。" : null,
      message: retained ? "" : "Shorter, please.", references: retained ? 0 : 1, guidance: undefined,
      // The empty view of 新对话 is already new, and has no line.
      exits: { newConversation: false, history: true, origin: false, send: true },
      commands: [`POST ${P}/agent-runs/${SECOND}/steering-inputs`, `POST ${P}/anti-forgery-challenges`, ...again].sort(),
      open: 0 });
  });

it("opens a stored branch with its line, and 原对话 opens the newest path of the original", async () => {
  // The turn from the original has two versions, and no version switch in the branch.
  const panel = await openPanel(final(SECOND, "Second answer.", BRANCH),
    { record: { history: [{ ...PATH.history[0]!, versions: [EARLIER, NEWEST] }], conversationId: BRANCH,
      versions: undefined, branchedFrom: { conversationId: CONVERSATION, runId: EARLIER } } });
  const stored = { ...branchState(panel), rowShows: undefined,
    rows: [panel.history(), panel.current()].map(panel.row) };
  // The newest path of the original goes through the newest version of its first turn, which has no later turn: the
  // turn `LATER` follows `EARLIER` and is not on it.
  panel.serve(`GET ${P}/conversations/${CONVERSATION}`,
    pathOf(row(NEWEST, "Earlier question.", "Newest answer.", [EARLIER, NEWEST])));
  panel.serve(`GET ${P}/agent-runs/${NEWEST}`, final(NEWEST, "Newest answer."));

  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-branch-origin]")!);
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Newest answer."]);

  await expect.poll(() => ({ stored, original: { ...branchState(panel), rowShows: undefined },
    row: panel.row(panel.current()) })).toEqual({
      stored: { turns: [EARLIER], current: ["Second answer."], line: { text: "分自原对话", after: EARLIER, origin: true },
        rowShows: undefined, focused: false, rows: [{ controls: ["复制", "从这里分出新对话"], counter: null },
          { controls: ["复制", "重新生成", "从这里分出新对话"], counter: null }] },
      original: { turns: [], current: ["Newest answer."], line: null, rowShows: undefined, focused: false },
      row: { controls: ["复制", "重新生成", "从这里分出新对话", "上一版", "下一版 off"], ...counted(2, 2) } });
});

it("shows the line at the top of an opened branch whose truncated read does not reach its branch point", async () => {
  const panel = await openPanel(final(SECOND, "Second answer."), { record: PATH });
  const entry = listFixture.conversations[0]!;
  panel.serve(`GET ${P}/conversations`, { ...listFixture, project_scope: scope, conversations: [
    { ...entry, conversation_id: BRANCH, label: "Branch question.",
      branched_from: { conversation_id: CONVERSATION, run_id: EARLIER } }] });
  panel.serve(`GET ${P}/conversations/${BRANCH}`, { ...pathOf({ ...row(LATER, "Later question.", "Later answer."),
    conversation_id: BRANCH }, { ...row(BRANCH_RUN, "Branch question.", "Branch answer."), conversation_id: BRANCH }),
  conversation_id: BRANCH, completeness: "truncated", branched_from: { conversation_id: CONVERSATION, run_id: EARLIER } });
  panel.serve(`GET ${P}/agent-runs/${BRANCH_RUN}`, final(BRANCH_RUN, "Branch answer.", BRANCH));

  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-conversation-history]")!);
  const entryOf = `[data-assistant-conversation-entry="${BRANCH}"]`;
  await expect.poll(() => document.querySelector(entryOf) !== null).toBe(true);
  await userEvent.click(document.querySelector<HTMLElement>(entryOf)!);
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Branch answer."]);
  const line = panel.host.querySelector("[data-assistant-branch-line]");
  const below = line?.nextElementSibling;

  expect({ ...branchState(panel), rowShows: undefined, below: below?.getAttribute("data-assistant-history-run"),
    hidden: below?.querySelector("[data-assistant-earlier-hidden]")?.textContent }).toEqual({
    turns: [LATER], current: ["Branch answer."], line: { text: "分自原对话", after: null, origin: true },
    rowShows: undefined, focused: false, below: LATER, hidden: "更早的消息没有显示。" });
});

it("shows the fork with the name 分出的对话 before the label of a branch in 历史对话, and the check of the current "
  + "branch", async () => {
  const panel = await openPanel(final(SECOND, "Second answer.", BRANCH),
    { record: { ...PATH, conversationId: BRANCH, versions: undefined,
      branchedFrom: { conversationId: CONVERSATION, runId: EARLIER } } });
  const entry = listFixture.conversations[0]!;
  panel.serve(`GET ${P}/conversations`, { ...listFixture, project_scope: scope, conversations: [
    { ...entry, conversation_id: BRANCH, label: "Second question.",
      branched_from: { conversation_id: CONVERSATION, run_id: EARLIER } },
    { ...entry, conversation_id: CONVERSATION, label: "Earlier question." }] });

  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-conversation-history]")!);
  await expect.poll(() => document.querySelectorAll("[data-assistant-conversation-entry]").length).toBe(2);
  // The first part of each row is the fork with its name for a screen reader, then the label; and the check.
  const rows = [...document.querySelectorAll("[data-assistant-conversation-entry]")].map((entryRow) => {
    const first = entryRow.firstElementChild;
    return { fork: first?.getAttribute("role") === "img" ? first.getAttribute("aria-label") : null,
      label: entryRow.querySelector(".menu-label")?.textContent, checked: entryRow.getAttribute("aria-checked") };
  });

  expect(rows).toEqual([{ fork: "分出的对话", label: "Second question.", checked: "true" },
    { fork: null, label: "Earlier question.", checked: "false" }]);
});

it("shows no check in 历史对话 in the branch view", async () => {
  const panel = await openPanel(final(SECOND, "Second answer."), { record: PATH });
  await panel.click(panel.current(), "从这里分出新对话");
  panel.serve(`GET ${P}/conversations`, { ...listFixture, project_scope: scope,
    conversations: [{ ...listFixture.conversations[0]!, conversation_id: CONVERSATION, label: "Earlier question." }] });

  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-conversation-history]")!);
  await expect.poll(() => document.querySelectorAll("[data-assistant-conversation-entry]").length).toBe(1);

  expect(document.querySelector(`[data-assistant-conversation-entry="${CONVERSATION}"]`)?.getAttribute("aria-checked"))
    .toBe("false");
});
