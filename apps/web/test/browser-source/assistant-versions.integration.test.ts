import { act, createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import challengeFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-project-command-challenge.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import createFixture from "../../../../generated/golden-wire/storyos-public-release-1/create-agent-run.json";
import listFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-project-conversations.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import sourcesFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-research-sources.json";
import treeFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-manuscript-tree.json";
import { RELEASE_1_OPERATIONS } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { addDraftReferences, clearDraftReferences, draftEntries } from "../../src/selection-reference-draft.ts";
import { WritingAssistantPanel } from "../../src/writing-assistant-panel.tsx";
import { openPanelHost, seedProseRequest } from "./assistant-panel-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, REVISION, jsonResponse } from "./scenario.ts";

// The versions of a turn in the assistant panel (#2407, ADR 0137 to ADR 0139): the row of each turn, 重新生成, and
// the change of the version; and a branch of a Conversation (#2408, ADR 0140). The panel shows one path and follows
// only its last Run.
const scope = { owner_user_id: OWNER, project_id: PROJECT };
const P = `/api/v1/projects/${PROJECT}`;
const CONVERSATION = agentRunFixture.conversation_id;
const id = (suffix: string) => `018f0000-0000-7001-8000-0000000240${suffix}`;
const [EARLIER, FIRST, SECOND, LATER, NEW] = [id("01"), id("02"), id("03"), id("04"), createFixture.effect.run_id];
// A branch and its first Run, whose Run ID comes after each Run of the original.
const [BRANCH, BRANCH_RUN] = [id("21"), id("22")];
const KEPT = `reasoning_effort:${OWNER}:${PROJECT}`;
const OTHER_CHAPTER = "这一轮是在另一章提问的，请回到那一章后再重新生成。";
const REGENERATE_FAILED = "没能重新生成，请稍后再试。";
const problem = (code: string, status: number) => jsonResponse({ schema_id: "storyos.problem.v1", code,
  message: "No." }, status);

const answered = (runId: string, text: string, status = "completed") => ({ ...agentRunFixture, project_scope: scope,
  run_id: runId, conversation_id: CONVERSATION, status, results: [], steering_inputs: [],
  decision: status === "completed" ? { kind: "advisory", decision_id: id("90"), selected: true, text,
    continuation: { kind: "absent" } } : { kind: "absent" } });
const row = (runId: string, message: string, text: string, versions?: string[]) => ({
  ...conversationFixture.runs[0], run_id: runId, conversation_id: CONVERSATION, chapter_id: CHAPTER,
  author_message: message, status: "completed", steering_inputs: [], results: [],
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
  { canSubmit = true, waitsForSave = false, record = {} }: { canSubmit?: boolean; waitsForSave?: boolean;
    record?: object } = {}) {
  const queues = new Map<string, Answer[]>();
  const unexpected: string[] = [];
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
    const sources = [EARLIER, FIRST, SECOND, LATER, NEW, BRANCH_RUN].find((runId) =>
      name === `GET ${P}/agent-runs/${runId}/research-sources`);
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
  return { host, serve, hold, bodies, unexpected, current: currentTurn, history, row: rowOf, answers, render,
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

  expect({ history: panel.row(panel.history()), current: panel.row(panel.current()) }).toEqual({
    history: { controls: ["复制", "从这里分出新对话"], counter: null },
    current: { controls: ["复制", "重新生成", "从这里分出新对话", "上一版", "下一版 off"], ...counted(2, 2) } });
});

it("shows the counter with the arrows off, and no 重新生成 and no 从这里分出新对话, while the Run of the last turn works",
  async () => {
    const panel = await openPanel(answered(SECOND, "", "claimed"));
    panel.serve(`GET ${P}/agent-runs/${SECOND}/watch`, () => new Promise<Response>(() => {}));

    await expect.poll(() => panel.row(panel.current())).toEqual({ controls: ["上一版 off", "下一版 off"],
      ...counted(2, 2) });
    expect(panel.row(panel.history())).toEqual({ controls: ["复制"], counter: null });
  });

it("shows no 重新生成 when its press could not start, because the composer can neither send nor wait for the save",
  async () => {
    const panel = await openPanel(undefined, { canSubmit: false, waitsForSave: false });

    expect(panel.row(panel.current())).toEqual({ controls: ["复制", "从这里分出新对话", "上一版", "下一版 off"],
      ...counted(2, 2) });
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
    command.give(jsonResponse({ ...createFixture, project_scope: scope, conversation_id: CONVERSATION,
      effect: { ...createFixture.effect, conversation_id: CONVERSATION, closed_proposal_ids: [id("50")] } }, 202));
    await expect.poll(() => panel.answers(panel.current())).toEqual(["Third answer."]);
    const input = panel.bodies.at(-1)?.create_agent_run_input as Record<string, unknown>;

    expect({ atClick, conversation: input.conversation, effort: input.reasoning_effort,
      message: input.author_message, row: panel.row(panel.current()) }).toEqual({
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

  expect({ answers: panel.answers(panel.current()), row: panel.row(panel.current()) }).toEqual({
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

  expect({ answers: panel.answers(panel.current()), row: panel.row(panel.current()) }).toEqual({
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

  expect({ atClick, row: panel.row(panel.current()), history: panel.answers(panel.history()),
    followed: panel.host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-run-id") }).toEqual({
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

  expect({ version: panel.row(version), current: panel.row(panel.current()),
    followed: panel.host.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-run-id") }).toEqual({
    version: { controls: ["复制", "从这里分出新对话", "上一版 off", "下一版"], ...counted(1, 2) },
    current: { controls: ["复制", "重新生成", "从这里分出新对话"], counter: null }, followed: LATER });
});

it("keeps the shown version with its sentence when the read of another version fails", async () => {
  const panel = await openPanel();
  panel.serve(THROUGH(FIRST), () => problem("resource_unavailable", 404));

  await panel.click(panel.current(), "上一版");
  await expect.poll(panel.status).toBe("无法切换到这个版本，请稍后再试。");

  expect({ answers: panel.answers(panel.current()), row: panel.row(panel.current()) }).toEqual({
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
    command.give(jsonResponse({ ...createFixture, project_scope: scope, conversation_id: CONVERSATION,
      effect: { ...createFixture.effect, conversation_id: CONVERSATION } }, 202));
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
  panel.serve(`POST ${P}/agent-runs`, () => jsonResponse({ ...createFixture, project_scope: scope,
    conversation_id: CONVERSATION, effect: { ...createFixture.effect, conversation_id: CONVERSATION } }, 202));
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

  expect({ answers: panel.answers(panel.current()), row: panel.row(panel.current()), bodies: panel.bodies.length })
    .toEqual({ answers: ["Second answer."], row: { controls: ["复制", "从这里分出新对话", "上一版", "下一版 off"], ...counted(2, 2) },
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
    panel.serve(`POST ${P}/agent-runs`, () => jsonResponse({ ...createFixture, project_scope: scope,
      conversation_id: CONVERSATION, effect: { ...createFixture.effect, conversation_id: CONVERSATION } }, 202));
    panel.serve(`GET ${P}/agent-runs/${NEW}`, answered(NEW, "Third answer."));

    await panel.click(panel.current(), "重新生成");
    await expect.poll(() => panel.answers(panel.current())).toEqual(["Third answer."]);

    expect({ stored: sessionStorage.getItem(key) !== null, text: field.value,
      message: (panel.bodies.at(-1)?.create_agent_run_input as Record<string, unknown>).author_message }).toEqual({
      stored: true, text: "Waiting guidance.", message: undefined });
  });

/** A completed Run of `conversationId` with the final answer `text`, as the Server gives it: also as its result. */
const final = (runId: string, text: string, conversationId = CONVERSATION) => ({ ...agentRunFixture,
  project_scope: scope, run_id: runId, conversation_id: conversationId, status: "completed", steering_inputs: [],
  decision: { kind: "advisory", decision_id: id("90"), selected: true, text, continuation: { kind: "absent" } },
  results: [{ kind: "answer", decision_id: id("90"), text }] });
/** The stored path `EARLIER` → `SECOND` with the Runs as the Server gives them. */
const FINAL_PATH = { history: [{ requestId: id("14"), chapterId: CHAPTER, conversationId: CONVERSATION,
  runId: EARLIER, run: final(EARLIER, "Earlier answer."), message: "Earlier question.", status: "completed",
  result: "Earlier answer." }] };
/** The shown turns of the panel: the earlier turns, the answer of the current turn, the line of a branch with the turn
 * above it, whether the row of the current turn always shows, and the focus. */
const branchState = (panel: Panel) => {
  const line = panel.host.querySelector("[data-assistant-branch-line]");
  const above = line?.previousElementSibling;
  return {
    turns: [...panel.host.querySelectorAll("[data-assistant-history-run]")]
      .map((turn) => turn.getAttribute("data-assistant-history-run")),
    current: panel.current() === null ? null : panel.answers(panel.current()),
    line: line == null ? null : { text: line.textContent, after: above?.hasAttribute("data-assistant-current-run")
      ? "current" : above?.getAttribute("data-assistant-history-run") ?? null,
    origin: line.querySelector<HTMLButtonElement>("[data-assistant-branch-origin]")?.disabled === false },
    rowShows: panel.current()?.querySelector("[data-answer-actions]")?.hasAttribute("data-newest") ?? null,
    focused: document.activeElement === panel.host.querySelector("textarea"),
  };
};
const field = (panel: Panel) => panel.host.querySelector<HTMLTextAreaElement>("textarea")!;
const send = async (panel: Panel) => {
  await userEvent.click(panel.host.querySelector<HTMLButtonElement>(
    "form[data-writing-assistant-composer] button.send-button")!);
};
/** The admission of the first message of a branch: the new Conversation and its Run. */
const branchAdmission = () => jsonResponse({ ...createFixture, project_scope: scope, conversation_id: BRANCH,
  operation_ref: { kind: "agent_run", run_id: BRANCH_RUN },
  effect: { ...createFixture.effect, conversation_id: BRANCH, run_id: BRANCH_RUN } }, 202);

it.each([
  ["the last turn", "current", [EARLIER], "Second answer."],
  ["an earlier turn", "history", [], "Earlier answer."],
] as const)("shows the branch view at the click of 从这里分出新对话 on %s: that turn is the last turn, with the line "
  + "below it, and 新对话 leaves it", async (_, place, turns, answer) => {
  const panel = await openPanel(final(SECOND, "Second answer."), { record: FINAL_PATH });
  // The turn of an earlier Run gets one Run read: the Run of the view. Until it answers, its turn says so.
  const runRead = place === "history" ? panel.hold(`GET ${P}/agent-runs/${EARLIER}`) : undefined;

  await panel.click(place === "current" ? panel.current() : panel.history(), "从这里分出新对话");
  if (runRead !== undefined) {
    await expect.poll(() => runRead.state.asked).toBe(true);
    await expect.poll(() => panel.answers(panel.current())).toEqual(["正在读取结果…"]);
    runRead.give(jsonResponse(final(EARLIER, "Earlier answer.")));
  }
  await expect.poll(() => panel.answers(panel.current())).toEqual([answer]);
  const atClick = { ...branchState(panel), row: panel.row(panel.current()) };
  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-new-conversation]")!);

  expect({ atClick, left: branchState(panel) }).toEqual({
    // The branch point has no 重新生成 and no version switch in the view.
    atClick: { turns, current: [answer], line: { text: "分自原对话", after: "current", origin: true }, rowShows: true,
      focused: true, row: { controls: ["复制", "从这里分出新对话"], counter: null } },
    left: { turns: [], current: null, line: null, rowShows: null, focused: false } });
});

it("sends the first message of the branch, shows the view again with the message back after a refusal, and shows "
  + "the branch with its line after the admission", async () => {
  const panel = await openPanel(final(SECOND, "Second answer."), { record: FINAL_PATH });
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
  const refused = { ...branchState(panel), message: field(panel).value };
  commandSteps(panel);
  panel.serve(`POST ${P}/agent-runs`, branchAdmission);
  panel.serve(`GET ${P}/agent-runs/${BRANCH_RUN}`, final(BRANCH_RUN, "Branch answer.", BRANCH));
  await send(panel);
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Branch answer."]);
  const sent = panel.bodies.filter((body) => "create_agent_run_input" in body)
    .map((body) => (body.create_agent_run_input as { conversation: unknown }).conversation);

  expect({ waiting, refused, sent, branch: { ...branchState(panel), focused: undefined },
    rows: [panel.host.querySelector(`[data-assistant-history-run="${SECOND}"]`), panel.current()].map(panel.row) })
    .toEqual({
      // While the send waits, no turn has 从这里分出新对话, and 原对话 is off.
      waiting: { rows: [{ controls: ["复制"], counter: null }, { controls: ["复制"], counter: null }], origin: false },
      refused: { turns: [EARLIER], current: ["Second answer."], line: { text: "分自原对话", after: "current",
        origin: true }, rowShows: true, focused: true, message: "Branch question." },
      sent: [{ kind: "branch", run_id: SECOND }, { kind: "branch", run_id: SECOND }],
      branch: { turns: [EARLIER, SECOND], current: ["Branch answer."],
        line: { text: "分自原对话", after: SECOND, origin: true }, rowShows: true, focused: undefined },
      // A turn from the original has no 重新生成 and no version switch.
      rows: [{ controls: ["复制", "从这里分出新对话"], counter: null },
        { controls: ["复制", "重新生成", "从这里分出新对话"], counter: null }] });
});

it("opens a stored branch with its line, and 原对话 opens the newest path of the original", async () => {
  // The turn from the original has two versions, and no version switch in the branch.
  const panel = await openPanel(final(SECOND, "Second answer.", BRANCH),
    { record: { history: [{ ...FINAL_PATH.history[0]!, versions: [id("05"), EARLIER] }], conversationId: BRANCH,
      versions: undefined,
      branchedFrom: { conversationId: CONVERSATION, runId: EARLIER } } });
  const stored = { ...branchState(panel), rows: [panel.history(), panel.current()].map(panel.row) };
  panel.serve(`GET ${P}/conversations/${CONVERSATION}`, pathOf(row(EARLIER, "Earlier question.", "Earlier answer."),
    row(LATER, "Later question.", "Later answer.")));
  panel.serve(`GET ${P}/agent-runs/${LATER}`, final(LATER, "Later answer."));

  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-branch-origin]")!);
  await expect.poll(() => panel.answers(panel.current())).toEqual(["Later answer."]);

  expect({ stored, original: branchState(panel) }).toEqual({
    stored: { turns: [EARLIER], current: ["Second answer."], line: { text: "分自原对话", after: EARLIER, origin: true },
      rowShows: true, focused: false, rows: [{ controls: ["复制", "从这里分出新对话"], counter: null },
        { controls: ["复制", "重新生成", "从这里分出新对话"], counter: null }] },
    original: { turns: [EARLIER], current: ["Later answer."], line: null, rowShows: true, focused: false } });
});

it("shows the line at the top when the shown turns of a branch do not reach its branch point", async () => {
  const panel = await openPanel(final(SECOND, "Second answer.", BRANCH), { record: { conversationId: BRANCH,
    versions: undefined, branchedFrom: { conversationId: CONVERSATION, runId: id("00") },
    history: [{ ...FINAL_PATH.history[0]!, conversationId: BRANCH, run: final(EARLIER, "Earlier answer.", BRANCH) }] } });
  const line = panel.host.querySelector("[data-assistant-branch-line]");

  expect({ ...branchState(panel), before: line?.nextElementSibling?.getAttribute("data-assistant-history-run") })
    .toEqual({ turns: [EARLIER], current: ["Second answer."], line: { text: "分自原对话", after: null, origin: true },
      rowShows: true, focused: false, before: EARLIER });
});

it("shows the fork with the name 分出的对话 before the label of a branch in 历史对话, and the check of the current "
  + "branch", async () => {
  const panel = await openPanel(final(SECOND, "Second answer.", BRANCH),
    { record: { ...FINAL_PATH, conversationId: BRANCH, versions: undefined,
      branchedFrom: { conversationId: CONVERSATION, runId: EARLIER } } });
  const entry = listFixture.conversations[0]!;
  panel.serve(`GET ${P}/conversations`, { ...listFixture, project_scope: scope, conversations: [
    { ...entry, conversation_id: BRANCH, label: "Second question.",
      branched_from: { conversation_id: CONVERSATION, run_id: EARLIER } },
    { ...entry, conversation_id: CONVERSATION, label: "Earlier question." }] });

  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-conversation-history]")!);
  await expect.poll(() => document.querySelectorAll("[data-assistant-conversation-entry]").length).toBe(2);
  const rows = [...document.querySelectorAll("[data-assistant-conversation-entry]")].map((entryRow) => ({
    fork: entryRow.querySelector("svg[role=img]")?.getAttribute("aria-label") ?? null,
    label: entryRow.querySelector(".menu-label")?.textContent, checked: entryRow.getAttribute("aria-checked") }));

  expect(rows).toEqual([{ fork: "分出的对话", label: "Second question.", checked: "true" },
    { fork: null, label: "Earlier question.", checked: "false" }]);
});

it("shows no check in 历史对话 in the branch view", async () => {
  const panel = await openPanel(final(SECOND, "Second answer."), { record: FINAL_PATH });
  await panel.click(panel.current(), "从这里分出新对话");
  panel.serve(`GET ${P}/conversations`, { ...listFixture, project_scope: scope,
    conversations: [{ ...listFixture.conversations[0]!, conversation_id: CONVERSATION, label: "Earlier question." }] });

  await userEvent.click(panel.host.querySelector<HTMLButtonElement>("[data-assistant-conversation-history]")!);
  await expect.poll(() => document.querySelectorAll("[data-assistant-conversation-entry]").length).toBe(1);

  expect(document.querySelector(`[data-assistant-conversation-entry="${CONVERSATION}"]`)?.getAttribute("aria-checked"))
    .toBe("false");
});
