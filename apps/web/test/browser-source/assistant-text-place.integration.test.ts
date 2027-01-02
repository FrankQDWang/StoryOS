import { expect, it, vi } from "vitest";
import "../support/short-poll.ts";
import { CANCELLED_SENTENCE, NO_RESULT_SENTENCE } from "../../src/assistant-run-outcome.ts";
import { P, RUN, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { lastInput, send, sendMessage, sendSteering } from "./assistant-workspace.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";

// Each text of the assistant keeps its place (issue 2770, ADR 0177). Each test gives the reads of the Run Watch in the
// order of the Server, and takes one sample of the turn in each animation frame, from the send to the end.
useArrivalWorkspace();

const id = (suffix: number) => `018f0000-0000-7001-8000-${suffix.toString(16).padStart(12, "0")}`;
const NEXT_RUN = id(0x11f01);
const [PROPOSAL, DECISION, ANSWERED] = [id(0x11f02), id(0x11f03), id(0x11f04)];
const SAID = "我先读这一章，看等船的那一段是不是太长。";
const FIRST = "第三章的等船写得太长，船夫的话可以只留两句，林舟的铜铃要早一点出现，这样读者会更快担心他。";
const SECOND = "结尾我收短了，只留铜铃和江雾两个画面，对岸的灯我删掉了，因为下一章开头又写了一次。";
const GUIDANCE = "那结尾呢？";
const SUGGESTION = "这次修改涉及 1 个章节、1 处文字，具体建议在下方。";
const REPLACES = "把全书的「船家」换成「船夫」。";

const use = (key: number, toolUse: object) => ({ kind: "tool_use", tool_call_id: id(key), tool_use: toolUse });
const chapter = (key: number) => use(key, { kind: "chapter_read", state: "done", number: 3, chapter_id: CHAPTER, title: "渡口" });
const change = (key: number) => use(key, { kind: "change_proposal", state: "done" });
const note = (key: number, text: string) => ({ kind: "work_note", tool_call_id: id(key), text });
const kept = (text: string) => ({ kind: "kept_text", model_attempt_id: id(0x11f05), text });
const proposal = (key: number) => ({ kind: "proposal", tool_call_id: id(key), decision_id: DECISION, proposal_id: PROPOSAL,
  locations: [{ chapter_id: CHAPTER, manuscript_block_id: id(0x11f06), base_authoritative_revision_id: id(0x11f07),
    candidate_text: "林舟把铜铃攥紧。", explanation: "收短结尾。", current: null, outcome: { kind: "opened",
      proposal_id: PROPOSAL, operation_id: id(0x11f08), revision_id: id(0x11f09), validation_receipt_id: id(0x11f0a) } }] });
const replacement = (key: number) => ({ kind: "replacement", tool_call_id: id(key), decision_id: id(0x11f0b), summary: REPLACES,
  state: "refused", counts: ["3"], pairs: [{ text: "船家", replacement: "船夫" }] });
const answer = (text: string) => ({ kind: "answer", decision_id: ANSWERED, text });
const writes = (text: string) => ({ run_preview: { work_notes: [text] } });
const ended = (text: string) => ({ status: "completed", run_preview: undefined,
  decision: { kind: "advisory", decision_id: ANSWERED, selected: true, text, continuation: { kind: "absent" } } });

/** A steering input that a RunStep read. */
const lastRead = { kind: "steering_input", steering_input: { steering_input_id: id(0x11f0c), input_position: "1",
  author_message: GUIDANCE, input_snapshot_id: id(0x11f0d), model_attempt_id: id(0x11f0e) } };

const turn = (run?: string) => document.querySelector(run === undefined ? "[data-assistant-current-run]"
  : `[data-assistant-history-run="${run}"]`);
/** A part of the turn by its first characters, so a text that grows is one part. */
const partOf = (element: Element) => {
  const text = (element.matches(".assistant-steps") ? element.querySelector(":scope > button")! : element).textContent ?? "";
  if (element.matches(".assistant-steps, .work-live")) return text.startsWith("正在") ? "live" : `fold:${text}`;
  return element.matches(".text-blocks") ? [SAID, FIRST, SECOND].find((known) => text !== "" && known.startsWith(text)) ?? text : text;
};
/** The parts of a turn in their order on the page, with no message, no row, no place of a change, and no card. */
const parts = (shown: Element | null = turn()) =>
  [...shown?.querySelectorAll(".assistant-steps, .work-live, .text-blocks, .assistant-result, [data-steering-input]") ?? []]
    .filter((element) => element.parentElement?.closest(".assistant-steps") === null && !element.matches("button"))
    .map(partOf).filter((text) => text !== "");
const textOf = (start: string) => [...turn()?.querySelectorAll(".text-blocks") ?? []]
  .find((element) => element.textContent !== "" && start.startsWith(element.textContent!));
const grown = (text: string, least: number) => expect.poll(() => textOf(text)?.textContent?.length ?? 0, { interval: 1 })
  .toBeGreaterThan(least);

/** Samples the turn in each animation frame. `faults` gives each text that went or that changed its order. */
function watchTurn() {
  const samples: string[][] = [];
  let on = true;
  const next = () => {
    if (!on) return;
    samples.push(parts());
    requestAnimationFrame(next);
  };
  requestAnimationFrame(next);
  return { async faults(folds: readonly string[] = []) {
    await frames(3);
    on = false;
    const faults = new Set<string>();
    const before = new Map<string, Set<string>>();
    let shown: string[] = [];
    for (const sample of samples) {
      const fixed = sample.filter((part) => part !== "live" && !part.startsWith("fold:"));
      for (const part of shown) if (!fixed.includes(part) && !folds.includes(part)) faults.add(`gone: ${part}`);
      if (new Set(fixed).size !== fixed.length) faults.add(`two times: ${fixed.join("|")}`);
      fixed.forEach((part, at) => {
        for (const above of fixed.slice(0, at)) {
          if (before.get(above)?.has(part) === true) faults.add(`moved: ${above} / ${part}`);
          before.set(part, (before.get(part) ?? new Set()).add(above));
        }
      });
      shown = fixed;
    }
    return { frames: samples.length > 5, faults: [...faults] };
  } };
}
const STILL = { frames: true, faults: [] };

/** The parts after a reload, and as an earlier turn after the next message. */
async function laterParts(workspace: Awaited<ReturnType<typeof sendMessage>>["workspace"], expected: string[]) {
  await workspace.reload();
  await expect.poll(() => parts()).toEqual(expected);
  await send("再短一点。");
  await expect.poll(() => parts(turn(RUN))).toEqual(expected);
}

it.each([
  ["a suggestion", proposal, SUGGESTION],
  ["a replacement", replacement, REPLACES],
] as const)("keeps the live line, the next step, and the answer below %s from its first frame", async (_, card, sentence) => {
  const { workspace, give } = await sendMessage({ runIds: [RUN, NEXT_RUN], proposals: [{ proposalId: PROPOSAL, decisionId: DECISION }] });
  const watched = watchTurn();
  give({ run_preview: { work_notes: [SAID], change_texts: ["林舟"] } });
  await grown(SAID, 5);
  const steps = [note(0x1, SAID), change(0x1)];
  give({ run_preview: undefined, timeline: steps, results: [card(0x1)] });
  await expect.poll(() => parts()).toEqual([SAID, "fold:写了修改建议", sentence, "live"]);
  give({ timeline: [...steps, chapter(0x2)], results: [card(0x1)] });
  await expect.poll(() => parts()).toEqual([SAID, "fold:写了修改建议", sentence, "fold:读了 1 章", "live"]);
  give(writes(FIRST));
  await grown(FIRST, 10);
  const line = textOf(FIRST);
  const growing = parts();
  give({ ...ended(FIRST), results: [card(0x1), answer(FIRST)] });
  await expect.poll(() => turn()?.querySelector("[data-assistant-result].text-blocks")?.textContent).toBe(FIRST);

  expect({ growing, end: parts(), same: textOf(FIRST) === line, ...await watched.faults([SAID]) }).toEqual({
    growing: [SAID, "fold:写了修改建议", sentence, "fold:读了 1 章", FIRST],
    end: ["fold:读了 1 章", sentence, FIRST], same: true, ...STILL });
  await laterParts(workspace, ["fold:读了 1 章", sentence, FIRST]);
  expect(workspace.server.unexpected).toEqual([]);
});

// The response of the first answer has no call, or a suggestion and a `finish` call that the input made without effect.
it.each([
  ["no call", [], [], ["fold:读了 1 章", FIRST, GUIDANCE, SECOND]],
  ["a suggestion beside finish", [change(0x2)], [proposal(0x2)], ["fold:读了 1 章", SUGGESTION, FIRST, GUIDANCE, SECOND]],
] as const)("keeps the answer above a steering input that came before its end, with %s", async (_, calls, cards, expected) => {
  const { workspace, give } = await sendMessage({ runIds: [RUN, NEXT_RUN], proposals: [{ proposalId: PROPOSAL, decisionId: DECISION }] });
  const watched = watchTurn();
  give({ timeline: [chapter(0x1)], ...writes(FIRST.slice(0, 30)) });
  await grown(FIRST, 10);
  const line = textOf(FIRST);
  await sendSteering(workspace, GUIDANCE);
  const { unread, read } = lastInput(workspace);
  give({ timeline: [chapter(0x1), unread], ...writes(FIRST) });
  await expect.poll(() => parts().slice(0, 3)).toEqual(["fold:读了 1 章", FIRST, GUIDANCE]);
  const timeline = [chapter(0x1), kept(FIRST), ...calls, read];
  give({ timeline, results: cards, run_preview: undefined });
  await expect.poll(() => textOf(FIRST)?.textContent).toBe(FIRST);
  give({ timeline, ...writes(SECOND) });
  await grown(SECOND, 10);
  give({ ...ended(SECOND), results: [...cards, answer(SECOND)] });
  await expect.poll(() => textOf(SECOND)?.textContent).toBe(SECOND);

  expect({ end: parts(), same: textOf(FIRST) === line, ...await watched.faults() }).toEqual({ end: expected, same: true, ...STILL });
  await laterParts(workspace, [...expected]);
  expect(workspace.server.unexpected).toEqual([]);
});

it("keeps the characters that show at 停止, copies them, and shows the stored text after the author left the turn", async () => {
  const { workspace, give } = await sendMessage({ runIds: [RUN, NEXT_RUN] });
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  try {
    const watched = watchTurn();
    give({ timeline: [note(0x1, SAID), chapter(0x1)], ...writes(FIRST.slice(0, 30)) });
    await grown(FIRST, 8);
    const cancel = `POST ${P}/agent-runs/${RUN}/cancel`;
    workspace.server.hold(cancel);
    document.querySelector<HTMLButtonElement>("[data-cancel-agent-run]")!.click();
    const atClick = textOf(FIRST)!.textContent!;
    await expect.poll(() => parts()).toEqual(["fold:读了 1 章", FIRST, "live"]);
    // The store has more characters than the page.
    workspace.server.run = { ...workspace.server.run!, ...writes(FIRST) };
    workspace.server.release(cancel);
    await expect.poll(() => parts()).toEqual(["fold:读了 1 章", FIRST, CANCELLED_SENTENCE]);
    await frames(20);
    const shown = textOf(FIRST)!.textContent!;
    turn()!.querySelector<HTMLButtonElement>("[data-copy-answer]")!.click();
    await expect.poll(() => write.mock.calls).toEqual([[shown]]);

    expect({ kept: shown.startsWith(atClick), moved: shown.length - atClick.length <= 3, less: shown.length < 30,
      ...await watched.faults([SAID]) }).toEqual({ kept: true, moved: true, less: true, ...STILL });
    await laterParts(workspace, ["fold:读了 1 章", FIRST, CANCELLED_SENTENCE]);
    expect([turn(RUN)!.querySelector(".text-blocks:not(li)")!.textContent, workspace.server.unexpected]).toEqual([FIRST, []]);
  } finally {
    write.mockRestore();
  }
});

it("lets the text grow again when the Server refuses 停止", async () => {
  const { workspace, give } = await sendMessage();
  workspace.server.cancelAnswers = ["refused"];
  give(writes(FIRST.slice(0, 20)));
  await grown(FIRST, 5);
  document.querySelector<HTMLButtonElement>("[data-cancel-agent-run]")!.click();
  await expect.poll(() => workspace.server.cancelAnswers.length).toBe(0);
  give(writes(FIRST));

  await grown(FIRST, 30);
});

// The author writes the manuscript while the text of the assistant grows (#2825).
it("keeps and saves the letters that the author types while a Run works, and the Run goes on", async () => {
  const { workspace, give } = await sendMessage();
  const { server } = workspace;
  give(writes(FIRST.slice(0, 20)));
  await grown(FIRST, 5);
  await workspace.typeAtEnd("江雾");
  give(writes(FIRST));
  await workspace.typeAtEnd("散了");
  await expect.poll(() => server.texts[CHAPTER]!.body).toBe("Base江雾散了");
  await grown(FIRST, 30);

  expect({ shown: workspace.editor().textContent, status: server.run!.status, open: server.watch.open,
    cancels: server.requests.filter((name) => name.endsWith("/cancel")), unexpected: server.unexpected })
    .toEqual({ shown: "Base江雾散了", status: "claimed", open: 1, cancels: [], unexpected: [] });
  give(ended(FIRST));
  await expect.poll(() => parts()).toEqual([FIRST]);
});

// The states of a Run that ends with a sentence of StoryOS.
it.each([
  ["a completed Run with no answer", [], { status: "completed", decision: { kind: "absent" } }, NO_RESULT_SENTENCE],
  ["a Run that waits after an error", [], { status: "waiting", decision: { kind: "absent" } }, NO_RESULT_SENTENCE],
  ["a Run that 停止 ended after its text was stored", [], { status: "cancelled", results: [], decision: { kind: "advisory",
    decision_id: ANSWERED, selected: true, text: FIRST.slice(0, 30), continuation: { kind: "absent" } } }, CANCELLED_SENTENCE],
  ["a Run with a suggestion that the destination refused", [proposal(0x1)], { status: "refused",
    stop_reason: "destination_refused", decision: { kind: "prose_change", decision_id: DECISION, selected: true, text: SUGGESTION,
      producer_input: "[]", locations: proposal(0x1).locations, continuation: { kind: "absent" }, authoritative: false,
      opened_proposal: { kind: "present", proposal_id: PROPOSAL } } }, "后面的步骤没有完成：模型服务拒绝了请求。"],
] as const)("keeps the text above the sentence of %s", async (_, cards, end, sentence) => {
  const { workspace, give } = await sendMessage({ runIds: [RUN, NEXT_RUN], proposals: [{ proposalId: PROPOSAL, decisionId: DECISION }] });
  const watched = watchTurn();
  const call = cards.length > 0 ? change(0x1) : chapter(0x1);
  give({ timeline: [call], results: cards, ...writes(FIRST.slice(0, 30)) });
  await grown(FIRST, 10);
  give({ ...end, run_preview: undefined, timeline: [call, kept(FIRST.slice(0, 30))] });
  const expected = [...cards.length > 0 ? ["fold:写了修改建议", SUGGESTION] : ["fold:读了 1 章"], FIRST, sentence];
  await expect.poll(() => parts()).toEqual(expected);

  expect({ copy: turn()!.querySelector("[data-copy-answer]") !== null, branch: turn()!.querySelector("[data-branch-turn]"),
    ...await watched.faults() }).toEqual({ copy: true, branch: null, ...STILL });
  await laterParts(workspace, expected);
  expect(workspace.server.unexpected).toEqual([]);
});

it("keeps the text of a Run that waits above a steering input that came after the error", async () => {
  const { give } = await sendMessage();
  const unread = { kind: "steering_input", steering_input: { steering_input_id: id(0x11f0c), input_position: "1", author_message: GUIDANCE } };
  give({ status: "waiting", decision: { kind: "absent" }, timeline: [kept(FIRST), unread] });

  await expect.poll(() => parts()).toEqual([FIRST, GUIDANCE, NO_RESULT_SENTENCE]);
});

// A refused call has no step. The text beside it is in the fold of its segment, and with no fold it stays at its place.
it.each([
  ["with no step", [], [SAID, FIRST]],
  ["with a step", [chapter(0x2)], ["fold:读了 1 章", FIRST]],
] as const)("shows the text beside a refused call at the end of a Run %s", async (_, steps, expected) => {
  const { workspace, give } = await sendMessage({ runIds: [RUN, NEXT_RUN] });
  const timeline = [note(0x1, SAID), ...steps];
  give({ timeline });
  await expect.poll(() => parts()[0]).toBe(SAID);
  give({ ...ended(FIRST), timeline, results: [answer(FIRST)] });

  await expect.poll(() => parts()).toEqual(expected);
  await laterParts(workspace, [...expected]);
});

// A later answer can have the words of an earlier text, and each of them shows.
it.each([
  ["a Work Note", [note(0x1, SAID), chapter(0x1)], [SAID, "fold:读了 1 章", SAID], ["fold:读了 1 章", SAID]],
  ["the answer above a steering input", [kept(SAID), lastRead], [SAID, GUIDANCE, SAID], [SAID, GUIDANCE, SAID]],
] as const)("keeps an answer with the words of %s from its first character to the end", async (_, timeline, growing, expected) => {
  const { workspace, give } = await sendMessage({ runIds: [RUN, NEXT_RUN] });
  const answers = () => [...turn()?.querySelectorAll(".text-blocks:not(li)") ?? []].filter((element) => element.textContent === SAID);
  give({ timeline, ...writes(SAID) });
  await expect.poll(() => [parts(), answers().length], { timeout: 5000 }).toEqual([growing, 2]);
  const line = answers()[1];
  give({ ...ended(SAID), timeline, results: [answer(SAID)] });

  await expect.poll(() => parts()).toEqual(expected);
  expect(answers().at(-1)).toBe(line);
  await laterParts(workspace, [...expected]);
});

/** Moves the clock in steps of 100 ms, and gives the steps with the live line. */
async function liveDuring(milliseconds: number) {
  const seen: number[] = [];
  for (let at = 100; at <= milliseconds; at += 100) {
    await vi.advanceTimersByTimeAsync(100);
    await frames(1);
    if (turn()!.querySelector(".work-live") !== null) seen.push(at);
  }
  return seen;
}

it("shows 正在思考… below a text 2 s after its last character, also below a complete text, and below a step at once", async () => {
  const { give } = await sendMessage();
  give(writes(FIRST.slice(0, 12)));
  await grown(FIRST, 0);
  try {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const between = [];
    for (const end of [24, 36]) {
      give(writes(FIRST.slice(0, end)));
      await grown(FIRST, end - 8);
      between.push(...await liveDuring(1800));
    }
    give({ run_preview: undefined, timeline: [kept(FIRST)] });
    await expect.poll(() => textOf(FIRST)?.textContent).toBe(FIRST);
    await frames(5);
    between.push(...await liveDuring(1800));
    const quiet = await liveDuring(300);
    const below = parts();
    give({ timeline: [kept(FIRST), lastRead], ...writes(SECOND.slice(0, 12)) });
    await expect.poll(() => turn()!.querySelector(".work-live")).toBeNull();
    give({ run_preview: undefined, timeline: [kept(FIRST), lastRead, note(0x1, SECOND.slice(0, 12)), chapter(0x1)] });
    await expect.poll(() => parts().at(-1)).toBe("live");

    expect({ between, quiet: quiet.length > 0, below }).toEqual({ between: [], quiet: true, below: [FIRST, "live"] });
  } finally {
    vi.useRealTimers();
  }
});
