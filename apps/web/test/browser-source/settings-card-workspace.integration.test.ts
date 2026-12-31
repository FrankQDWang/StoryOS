import type { TiptapEditorHTMLElement } from "@tiptap/core";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import agentRunFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-agent-run.json";
import conversationFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-conversation.json";
import type { MemoryEntryInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { ADDRESS_CHAPTER_NOT_FOUND_SENTENCE } from "../../src/address-chapter.ts";
import { CONVERSATION_BUSY_SENTENCE } from "../../src/writing-assistant-panel.tsx";
import { beginTreeAction } from "../support/inline-chapter-creation.ts";
import {
  AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, READ_B, RUN, openWorkspace, refusedSave, seedRun, useArrivalWorkspace,
} from "./chapter-arrival-harness.ts";
import { memoryCommandAnswer, type MemoryCommandReply } from "./memory-command-answer.ts";
import { cardShown } from "./settings-card-host.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";
import { historyEntries } from "../support/history-entries.ts";

// The settings card over the workspace of the Chapter switch tests (docs/design/ui-standards.md, "Settings card").
useArrivalWorkspace();

const WORKSPACE = `/projects/${PROJECT}`;
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const CONVERSATION = conversationFixture.conversation_id;
const INSTRUCTION = `${P}/instruction`;
const SOURCE = "a[data-memory-entry-origin]";
let startAddress = "";
beforeEach(() => {
  startAddress = location.href;
  history.replaceState(null, "", WORKSPACE);
});
afterEach(() => { history.replaceState(null, "", startAddress); });

const entry = (source: MemoryEntryInspect["source"]): MemoryEntryInspect => ({
  memory_entry_id: "018f0000-0000-7001-8000-0000000a2101", entry_number: "1", version: "1", entry_type: "other",
  title: "铜铃", description: "铃声。", text: "铜铃会再响。", origin: source?.kind ?? "author_request", source,
  changed_at: "2026-11-17T08:30:00.000Z" });
const chapterSource = (chapterId: string) => entry({ kind: "chapter", chapter_id: chapterId, title: "Chapter B",
  availability: "available" });
const conversationSource = entry({ kind: "conversation", conversation_id: CONVERSATION, availability: "available" });

type Server = Awaited<ReturnType<typeof openWorkspace>>["server"];
/** Serves the reads of the settings card, and gives each save of the instruction the next answer of `saves`. */
function settingsRoutes(server: Server, entries: MemoryEntryInspect[], saves: Promise<Response>[] = []) {
  server.assistance = true;
  server.routes.set(`GET ${INSTRUCTION}`, () => jsonResponse({ schema_id: "storyos.query.project-instruction.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000000a2102", project_scope: SCOPE,
    instruction: { instruction_revision_id: "018f0000-0000-7001-8000-0000000a2103", revision: "1", text: "Old rule." } }));
  server.routes.set(`GET ${P}/memory-entries`, () => jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
    correlation_id: "018f0000-0000-7001-8000-0000000a2104", project_scope: SCOPE, entries }));
  server.routes.set(`PUT ${INSTRUCTION}`, () => saves.shift()!);
  server.routes.set(`GET ${P}/conversations/${CONVERSATION}`, () => jsonResponse({ ...conversationFixture,
    project_scope: SCOPE }));
  const run = conversationFixture.runs[0]!.run_id;
  server.routes.set(`GET ${P}/agent-runs/${run}`, () => jsonResponse({ ...agentRunFixture, project_scope: SCOPE,
    run_id: run, conversation_id: CONVERSATION, status: "completed" }));
}

const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
const field = () => document.querySelector<HTMLTextAreaElement>("[data-project-instruction]");
const message = () => document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;
const refused = () => document.querySelector("[data-settings-source-refused]")?.textContent;
function typeInto(element: HTMLTextAreaElement, text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, text);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}
async function openCard(section = "memory") {
  click("[data-project-settings-link]");
  await expect.poll(() => field()?.value).toBe("Old rule.");
  click(`[data-settings-item="${section}"]`);
}
async function send(text: string) {
  typeInto(message(), text);
  message().focus();
  await userEvent.keyboard("{Enter}");
}
const saved = (kind: string) => jsonResponse({ schema_id: "storyos.command.update-project-instruction.response.v1",
  correlation_id: "018f0000-0000-7001-8000-0000000a2105", project_scope: SCOPE, effect: kind === "applied"
    ? { kind: "authoritative_applied", revision: "2", instruction_revision_id: "018f0000-0000-7001-8000-0000000a2106",
      project_activity_position: "7" } : { kind: "conflicted", reason: "stale_instruction_revision" } });

// A source in another Chapter opens as a click in the contents does: the input of the shown Chapter is saved, the
// Chapter opens with the caret at its start, and the editor has the focus. No page loads.
it("opens a source in another Chapter after the input of the shown Chapter, and focuses its editor", async () => {
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    settingsRoutes(server, [chapterSource(CHAPTER_B)]);
  });
  Object.assign(globalThis, { settingsCardMark: true });
  await workspace.typeAtEnd("!", CHAPTER);
  await openCard();
  await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
  click(SOURCE);
  await expect.poll(() => [cardShown(), location.pathname, workspace.shown().title]).toEqual([false, WORKSPACE,
    "Chapter B"]);
  await expect.poll(() => workspace.editor().contains(document.activeElement)).toBe(true);
  await expect.poll(workspace.saveState).toBe("saved");
  const caret = getSelection()!;
  expect({ marked: document.querySelector('.tree-panel button[aria-current="true"]')?.getAttribute("data-chapter-id"),
    caret: [caret.anchorOffset, caret.focusOffset], edits: workspace.server.editRequests.length,
    switches: workspace.server.switches, mark: "settingsCardMark" in globalThis,
    unexpected: workspace.server.unexpected }).toEqual({ marked: CHAPTER_B, caret: [0, 0], edits: 1,
    switches: [[CHAPTER, CHAPTER_B]], mark: true, unexpected: [] });
});

// #2354: the rule of the focus at the open of a Chapter (chapter-open-focus.ts). A key or a press of the author during
// the wait of a source link ends its jump, and a move of the focus by the page keeps the focus where it is.
it.each([
  { act: "types in the composer", go: async () => {
    message().focus();
    await userEvent.keyboard("x");
  }, focus: "composer", text: "x" },
  { act: "presses on the page", go: async () => {
    document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  }, focus: "body", text: "" },
  { act: "has its focus moved to the composer by the page", go: async () => { message().focus(); },
    focus: "composer", text: "" },
])("opens the Chapter of a source with no caret and no focus when the author $act during the wait",
  async ({ go, focus, text }) => {
    const workspace = await openWorkspace((server) => { settingsRoutes(server, [chapterSource(CHAPTER_B)]); });
    await openCard();
    await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
    workspace.server.hold(READ_B);
    click(SOURCE);
    await expect.poll(() => workspace.server.isHeld(READ_B)).toBe(true);
    await go();
    workspace.server.release(READ_B);
    await expect.poll(() => [workspace.shown().title, workspace.server.switches]).toEqual(["Chapter B",
      [[CHAPTER, CHAPTER_B]]]);
    await expect.poll(workspace.saveState).toBe("saved");
    // The editor of the Chapter takes input.
    await expect.poll(() => workspace.shown().editable).toBe(true);
    await new Promise(requestAnimationFrame);

    const active = document.activeElement;
    expect({ editor: workspace.editor().contains(active),
      focus: active === message() ? "composer" : active === document.body ? "body" : active?.outerHTML.slice(0, 80),
      text: message().value, unexpected: workspace.server.unexpected })
      .toEqual({ editor: false, focus, text, unexpected: [] });
  });

it("shows the Chapter of a source at the click during the delete of another one", async () => {
  const remove = `DELETE ${P}/chapters/${CHAPTER_C}`;
  const workspace = await openWorkspace((server) => {
    settingsRoutes(server, [chapterSource(CHAPTER_B)]);
    server.deleteChapter = true;
    server.hold(remove);
  });
  await workspace.copy(CHAPTER_B);
  await beginTreeAction(document, `li[data-chapter-id="${CHAPTER_C}"]`, "[data-delete-chapter]");
  click(`[data-delete-chapter="${CHAPTER_C}"]`);
  await expect.poll(() => document.querySelector(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)).not.toBeNull();
  click(`[data-confirm-delete-chapter="${CHAPTER_C}"]`);
  await expect.poll(() => workspace.server.isHeld(remove)).toBe(true);
  await openCard();
  await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
  click(SOURCE);
  await expect.poll(workspace.shown).toMatchObject({ title: "Chapter B", body: "Beta" });
  expect(workspace.server.isHeld(remove)).toBe(true);
  workspace.server.release(remove);
  await workspace.opened("Chapter B");
});

// The workspace refuses a source that it cannot open now. 离开 then drops nothing: the card, the text that is not
// saved, and the focus stay, and the card shows the sentence.
it.each([
  { name: "a Conversation while a Run works", source: conversationSource, sentence: CONVERSATION_BUSY_SENTENCE,
    prepare: (server: Server) => {
      server.acceptRuns = true;
      server.admitRuns = true;
    },
    before: async () => {
      await send("Help.");
      await expect.poll(() => document.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-run-id"))
        .toBe(RUN);
    } },
  { name: "a Chapter during its delete", source: chapterSource(CHAPTER_C), sentence: ADDRESS_CHAPTER_NOT_FOUND_SENTENCE,
    prepare: (server: Server) => {
      server.deleteChapter = true;
      server.hold(`DELETE ${P}/chapters/${CHAPTER_C}`);
    },
    before: async () => {
      await beginTreeAction(document, `li[data-chapter-id="${CHAPTER_C}"]`, "[data-delete-chapter]");
      click(`[data-delete-chapter="${CHAPTER_C}"]`);
      await expect.poll(() => document.querySelector(`[data-confirm-delete-chapter="${CHAPTER_C}"]`)).not.toBeNull();
      click(`[data-confirm-delete-chapter="${CHAPTER_C}"]`);
    } },
  { name: "a Chapter not in the tree", source: chapterSource("018f0000-0000-7001-8000-0000000a2107"),
    sentence: ADDRESS_CHAPTER_NOT_FOUND_SENTENCE, prepare: () => {}, before: async () => {} },
])("keeps the card, its text, and the focus at a refusal of $name", async ({ source, sentence, prepare, before }) => {
  const workspace = await openWorkspace((server) => {
    settingsRoutes(server, [source]);
    prepare(server);
  });
  await before();
  await openCard("instruction");
  typeInto(field()!, "Unsaved rule.");
  click('[data-settings-item="memory"]');
  await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
  document.querySelector<HTMLElement>(SOURCE)!.focus();
  click(SOURCE);
  await expect.poll(() => document.querySelector("[data-settings-leave]")).not.toBeNull();
  click("[data-settings-leave]");
  await expect.poll(refused).toBe(sentence);
  await expect.poll(() => document.activeElement?.matches(SOURCE)).toBe(true);
  expect({ card: cardShown(), path: location.pathname, value: field()?.value, title: workspace.shown().title,
    switches: workspace.server.switches, unexpected: workspace.server.unexpected }).toEqual({ card: true,
    path: `${WORKSPACE}/settings`, value: "Unsaved rule.", title: "Chapter A", switches: [], unexpected: [] });
});

// A Conversation source opens the Conversation in the panel and focuses the composer, with no page load.
it("opens a Conversation source in the panel and focuses the composer", async () => {
  const workspace = await openWorkspace((server) => { settingsRoutes(server, [conversationSource]); });
  await openCard();
  await expect.poll(() => document.querySelector(SOURCE)).not.toBeNull();
  click(SOURCE);
  await expect.poll(() => document.querySelector("[data-writing-assistant]")!.textContent!
    .includes(conversationFixture.runs[0]!.author_message)).toBe(true);
  expect({ card: cardShown(), path: location.pathname, focused: document.activeElement === message(),
    unexpected: workspace.server.unexpected }).toEqual({ card: false, path: WORKSPACE, focused: true, unexpected: [] });
});

// The workspace works on behind the card: the selection of the editor stays, the automatic save ends, and an AgentRun
// goes on. After the close, each shows as it is.
it("keeps the selection, the save, and a working AgentRun of the workspace behind the card", async () => {
  const workspace = await openWorkspace((server) => {
    server.acceptEdits = true;
    server.sessionBases = true;
    server.acceptRuns = true;
    server.admitRuns = true;
    settingsRoutes(server, []);
  });
  await send("Help.");
  await expect.poll(() => document.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-run-id"))
    .toBe(RUN);
  workspace.server.holdAnswer(AUTHOR_EDITS);
  await workspace.typeAtEnd("!", CHAPTER);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await userEvent.keyboard("{Shift>}{ArrowLeft}{ArrowLeft}{/Shift}");
  // The writing place of the editor, which the focus in the card does not change.
  const selection = () => {
    const state = document.querySelector<TiptapEditorHTMLElement>("[data-manuscript-editor]")!.editor!.state;
    return state.doc.textBetween(state.selection.from, state.selection.to);
  };
  const before = selection();
  await openCard();
  // The search of the manuscript does not open over the card.
  await userEvent.keyboard("{Meta>}{Shift>}f{/Shift}{/Meta}");
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(workspace.saveState).toBe("saved");
  workspace.server.watch.last.send({ ...workspace.server.run, status: "running" });
  await expect.poll(() => document.querySelector("[data-writing-assistant]")?.getAttribute("data-assistant-dispatch"))
    .toBe("running");
  await userEvent.keyboard("{Escape}");
  await expect.poll(cardShown).toBe(false);
  expect({ before, after: selection(), body: workspace.shown().body, unexpected: workspace.server.unexpected,
    search: document.querySelector('input[name="manuscript-search-query"]') })
    .toEqual({ before: "e!", after: "e!", body: "Base!", unexpected: [], search: null });
});

// A message that starts a Run waits for a save of the card, as it waits for the automatic save, so that the AgentRun
// gets the saved instruction. After a failure, the message goes back to the input and no Run starts.
it.each([
  { name: "applied", answer: "applied", runs: [`PUT ${INSTRUCTION}`], left: "" },
  { name: "conflicted", answer: "conflicted", runs: [], left: "Help." },
])("sends a message after the save of the card is $name", async ({ answer, runs, left }) => {
  let give: (response: Response) => void = () => {};
  const workspace = await openWorkspace((server) => {
    server.acceptRuns = true;
    settingsRoutes(server, [], [new Promise<Response>((resolve) => { give = resolve; })]);
  });
  await openCard("instruction");
  typeInto(field()!, "New rule.");
  click("[data-project-instruction-save]");
  await expect.poll(() => workspace.server.requests.includes(`PUT ${INSTRUCTION}`)).toBe(true);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  await send("Help.");
  // The message left the input: it waits.
  await expect.poll(() => message().value).toBe("");
  const waiting = { runs: workspace.server.runRequests.length, send: document.querySelector("button.send-button:not(:disabled)") };
  give(saved(answer));
  if (answer === "applied") await expect.poll(() => workspace.server.runRequests.length).toBe(1);
  else await expect.poll(() => message().value).toBe(left);
  expect({ waiting, runs: workspace.server.runRequests.map((run) => run.answered.filter((name) => name.startsWith("PUT"))),
    card: cardShown(), left: message().value, unexpected: workspace.server.unexpected }).toEqual({
    waiting: { runs: 0, send: null }, runs: runs.length === 0 ? [] : [runs], card: answer !== "applied",
    left: answer === "applied" ? "" : left, unexpected: [] });
});

/**
 * Opens the workspace with a save of the card and a save of the manuscript that wait, and sends "Help.", which waits for
 * the two. `give` answers the save of the card, and `release` lets the save of the manuscript go.
 */
async function sendDuringTwoSaves() {
  let give: (response: Response) => void = () => {};
  const workspace = await openWorkspace((server) => {
    server.acceptRuns = true;
    server.acceptEdits = true;
    server.sessionBases = true;
    settingsRoutes(server, [], [new Promise<Response>((resolve) => { give = resolve; })]);
  });
  await openCard("instruction");
  typeInto(field()!, "New rule.");
  click("[data-project-instruction-save]");
  await expect.poll(() => workspace.server.requests.includes(`PUT ${INSTRUCTION}`)).toBe(true);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  workspace.server.hold(AUTHOR_EDITS);
  await workspace.typeAtEnd("!", CHAPTER);
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  await send("Help.");
  await expect.poll(() => message().value).toBe("");
  return { workspace, give: (answer: string) => give(saved(answer)),
    release: async () => {
      workspace.server.release(AUTHOR_EDITS);
      await expect.poll(workspace.saveState).toBe("saved");
    } };
}

// A message waits for each save. When one of them fails, it goes back at that moment, also while the other one runs,
// and a close of the card after the failure does not send it.
it("gives a message back when the save of the card fails while the save of the manuscript runs", async () => {
  const { workspace, give, release } = await sendDuringTwoSaves();
  give("conflicted");
  await expect.poll(() => message().value).toBe("Help.");
  const back = { card: cardShown(), held: workspace.server.isHeld(AUTHOR_EDITS) };
  // The text of the card is not saved, so the close asks first, and 离开 closes the card.
  click("[data-return-to-writing]");
  await expect.poll(() => document.querySelector("[data-settings-leave]") !== null).toBe(true);
  click("[data-settings-leave]");
  await expect.poll(cardShown).toBe(false);
  await release();
  expect({ back, runs: workspace.server.runRequests.length, left: message().value,
    unexpected: workspace.server.unexpected }).toEqual({ back: { card: true, held: true }, runs: 0, left: "Help.",
    unexpected: [] });
});

it("gives a message back when the save of the manuscript fails while the save of the card runs", async () => {
  const { workspace, give } = await sendDuringTwoSaves();
  // The Server refuses the held Author Edit before it looks at the text, so the page cannot send.
  workspace.server.saveAnswer = refusedSave;
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => message().value).toBe("Help.");
  const back = { state: workspace.saveState(), card: workspace.server.answered.includes(`PUT ${INSTRUCTION}`) };
  give("applied");
  await expect.poll(() => workspace.server.answered.includes(`PUT ${INSTRUCTION}`)).toBe(true);
  expect({ back, runs: workspace.server.runRequests.length, left: message().value,
    unexpected: workspace.server.unexpected }).toEqual({ back: { state: "needs_attention", card: false }, runs: 0,
    left: "Help.", unexpected: [] });
});

it("sends a message that waits for two saves after the second one applies", async () => {
  const { workspace, give, release } = await sendDuringTwoSaves();
  give("applied");
  await expect.poll(cardShown).toBe(false);
  await expect.poll(() => workspace.server.answered.includes(`PUT ${INSTRUCTION}`)).toBe(true);
  const afterCard = workspace.server.runRequests.length;
  await release();
  await expect.poll(() => workspace.server.runRequests.length).toBe(1);
  expect({ afterCard, body: workspace.shown().body, left: message().value, unexpected: workspace.server.unexpected })
    .toEqual({ afterCard: 0, body: "Base!", left: "", unexpected: [] });
});

// The card gives the first failure of its commands at once: a message that waits for the save of the instruction and
// for the delete of a Memory entry goes back when the save fails, also while the delete runs.
/**
 * Holds the answer of the delete of the entry `id` until the test gives it. A reply of `memoryCommandAnswer` gets the
 * idempotency key of the request.
 */
function holdDelete(server: Server, id: string) {
  const hold = { give: (_: MemoryCommandReply | Response) => {} };
  server.routes.set(`DELETE ${P}/memory-entries/${id}`, (init) => new Promise<Response>((resolve) => {
    const key = new Headers(init?.headers).get("idempotency-key") ?? "";
    hold.give = (reply) => { resolve(typeof reply === "function" ? reply(key) : reply); };
  }));
  return hold;
}
const deleteApplied = (id: string) => memoryCommandAnswer("deleteMemoryEntry", { kind: "authoritative_applied",
  memory_entry_id: id, version: "2", memory_revision: "9", project_activity_position: "7" },
  { scope: SCOPE, title: "Project A" });
// The answer of the Server when its Project store is not available (`project_reader`).
const storeUnavailable = () => jsonResponse({ schema_id: "storyos.problem.v1", code: "project_store_unavailable",
  message: "The Project store is unavailable." }, 503);
const second: MemoryEntryInspect = { ...conversationSource, memory_entry_id: "018f0000-0000-7001-8000-0000000a2109",
  entry_number: "2", title: "旧铃" };

it("gives a message back when the save of the instruction fails while a delete of a Memory entry runs", async () => {
  let give: (response: Response) => void = () => {};
  const id = conversationSource.memory_entry_id;
  const deleting = `DELETE ${P}/memory-entries/${id}`;
  let remove!: ReturnType<typeof holdDelete>;
  const workspace = await openWorkspace((server) => {
    server.acceptRuns = true;
    settingsRoutes(server, [conversationSource], [new Promise<Response>((resolve) => { give = resolve; })]);
    remove = holdDelete(server, id);
  });
  await openCard("memory");
  click('[data-memory-entry="1"] [data-memory-delete]');
  click('[data-settings-item="instruction"]');
  typeInto(field()!, "New rule.");
  click("[data-project-instruction-save]");
  await expect.poll(() => workspace.server.requests.includes(`PUT ${INSTRUCTION}`)).toBe(true);
  // The close sends the held delete.
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  await expect.poll(() => workspace.server.requests.includes(deleting)).toBe(true);
  await send("Help.");
  await expect.poll(() => message().value).toBe("");
  give(saved("conflicted"));
  await expect.poll(() => message().value).toBe("Help.");
  const back = workspace.server.answered.includes(deleting);
  remove.give(deleteApplied(id));
  // At the end of the delete, the card shows again with the section of the failure.
  await expect.poll(cardShown).toBe(true);
  expect({ back, runs: workspace.server.runRequests.length, left: message().value,
    unexpected: workspace.server.unexpected }).toEqual({ back: false, runs: 0, left: "Help.", unexpected: [] });
});

/** Presses 删除 of each entry `numbers` of the card, and closes the card: the close sends the held deletes. */
async function deleteAndClose(numbers = ["1"]) {
  for (const number of numbers) {
    await expect.poll(() => document.querySelector(`[data-memory-entry="${number}"] [data-memory-delete]`)).not.toBeNull();
    click(`[data-memory-entry="${number}"] [data-memory-delete]`);
  }
  await expect.poll(() => document.querySelector("[data-memory-foot]")).not.toBeNull();
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
}

// The invariant of #2362 at each close of the host: the one function that hides the card sends one request for each
// held entry, and none before. The cross is in the tests below, and a source in their own tests.
it.each([
  { name: "Esc", go: () => userEvent.keyboard("{Escape}") },
  { name: "a press beside the card", go: async () => {
    const layer = document.querySelector("[data-project-settings]")!.closest("dialog")!;
    layer.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    layer.click();
  } },
  { name: "Back", go: async () => { history.back(); } },
])("sends one request for each held delete at $name, and none before", async ({ go }) => {
  const ids = [conversationSource.memory_entry_id, second.memory_entry_id];
  let removes: ReturnType<typeof holdDelete>[] = [];
  const workspace = await openWorkspace((server) => {
    settingsRoutes(server, [conversationSource, second]);
    removes = ids.map((id) => holdDelete(server, id));
  });
  await openCard("memory");
  for (const number of ["1", "2"]) {
    await expect.poll(() => document.querySelector(`[data-memory-entry="${number}"] [data-memory-delete]`)).not.toBeNull();
    click(`[data-memory-entry="${number}"] [data-memory-delete]`);
  }
  await expect.poll(() => document.querySelector("[data-memory-foot]")?.textContent).toBe("已删除 2 条。撤销");
  const deletes = () => workspace.server.requests.filter((name) => name.startsWith(`DELETE ${P}/memory-entries/`));
  const before = deletes().length;
  await go();
  await expect.poll(cardShown).toBe(false);
  await expect.poll(() => new Set(deletes())).toEqual(new Set(ids.map((id) => `DELETE ${P}/memory-entries/${id}`)));
  for (const [at, remove] of removes.entries()) remove.give(deleteApplied(ids[at]!));
  await expect.poll(() => ids.every((id) => workspace.server.answered.includes(`DELETE ${P}/memory-entries/${id}`)))
    .toBe(true);
  expect({ before, deletes: deletes().length, unexpected: workspace.server.unexpected })
    .toEqual({ before: 0, deletes: 2, unexpected: [] });
});

// The invariant of #2362 at the composer: a held delete is no command that waits, the close sends it, and a message
// that starts a Run goes after its answer. A failure of the delete gives the message back, and the card shows again.
it.each([
  { name: "applied", applied: true },
  { name: "failed", applied: false },
])("holds a message while a delete that the close sent waits, and the delete is $name", async ({ applied }) => {
  const id = conversationSource.memory_entry_id;
  const deleting = `DELETE ${P}/memory-entries/${id}`;
  let remove!: ReturnType<typeof holdDelete>;
  const workspace = await openWorkspace((server) => {
    server.acceptRuns = true;
    settingsRoutes(server, [conversationSource]);
    remove = holdDelete(server, id);
  });
  await openCard("memory");
  await deleteAndClose();
  await send("Help.");
  await expect.poll(() => workspace.server.requests.includes(deleting)).toBe(true);
  await expect.poll(() => message().value).toBe("");
  const waiting = workspace.server.runRequests.length;
  remove.give(applied ? deleteApplied(id) : storeUnavailable());
  if (applied) {
    await expect.poll(() => workspace.server.runRequests.length).toBe(1);
  } else {
    await expect.poll(() => [message().value, cardShown()]).toEqual(["Help.", true]);
  }
  expect({ waiting, runs: workspace.server.runRequests.length,
    after: workspace.server.runRequests[0]?.answered.includes(deleting) ?? null,
    deletes: workspace.server.requests.filter((name) => name === deleting).length,
    unexpected: workspace.server.unexpected }).toEqual({ waiting: 0, runs: applied ? 1 : 0, after: applied ? true : null,
    deletes: 1, unexpected: [] });
});

const OTHER = "018f0000-0000-7001-8000-000000232301";
/** Stops each page load to `paths`, as a page load would end the test, and gives each of their addresses. */
function stopPageLoads(paths: string[]) {
  const loads: string[] = [];
  const stop = (event: Event & { destination: { url: string } }) => {
    const url = new URL(event.destination.url);
    if (!paths.includes(`${url.pathname}${url.search}`)) return;
    loads.push(`${url.pathname}${url.search}`);
    event.preventDefault();
  };
  const navigation = (globalThis as { navigation?: EventTarget }).navigation!;
  navigation.addEventListener("navigate", stop as EventListener);
  return { loads, end: () => { navigation.removeEventListener("navigate", stop as EventListener); } };
}
/** Opens a workspace whose Project menu has another Project, with the settings card at 记忆 and `entries`. */
async function workspaceWithOtherProject(entries: MemoryEntryInspect[], holds: (server: Server) => void) {
  const workspace = await openWorkspace((server) => {
    server.otherProjects = [{ project_scope: { owner_user_id: OWNER, project_id: OTHER }, title: "Project B",
      revision: "1", open: { kind: "empty" }, archived: false }];
    settingsRoutes(server, entries);
    holds(server);
  });
  await openCard("memory");
  return workspace;
}
const menuShown = () => document.querySelector("[data-project-choices]") !== null;
/** Opens the Project menu, and clicks its row `selector`. */
async function chooseInMenu(selector: string) {
  if (!menuShown()) await userEvent.click(document.querySelector("[data-project-menu]")!);
  await expect.poll(() => document.querySelector(selector)).not.toBeNull();
  await userEvent.click(document.querySelector(selector)!);
}

// The invariant of #2362 at a Project switch: the page load waits for the deletes that the close sent, as a message
// does. The menu closes at the click, and the row gets no mark (ADR 0123). A second click takes the place of the
// first. A failure drops the switch, and the card shows again.
it.each([
  { name: "applied", applied: true },
  { name: "failed", applied: false },
])("holds a Project switch while a delete that the close sent waits, and the delete is $name", async ({ applied }) => {
  const id = conversationSource.memory_entry_id;
  let remove!: ReturnType<typeof holdDelete>;
  const workspace = await workspaceWithOtherProject([conversationSource], (server) => {
    remove = holdDelete(server, id);
  });
  const pages = stopPageLoads([`/projects/${OTHER}`, "/"]);
  try {
    await deleteAndClose();
    await expect.poll(() => workspace.server.requests.includes(`DELETE ${P}/memory-entries/${id}`)).toBe(true);
    await chooseInMenu(`[data-project-choice="${OTHER}"]`);
    await expect.poll(menuShown).toBe(false);
    await chooseInMenu("[data-all-projects]");
    await expect.poll(menuShown).toBe(false);
    // The menu closed at each click (above), so no row shows a mark.
    const held = { loads: [...pages.loads] };
    remove.give(applied ? deleteApplied(id) : storeUnavailable());
    if (applied) await expect.poll(() => pages.loads).toEqual(["/"]);
    else await expect.poll(cardShown).toBe(true);
    expect({ held, loads: pages.loads, card: cardShown(), unexpected: workspace.server.unexpected }).toEqual({
      held: { loads: [] }, loads: applied ? ["/"] : [], card: !applied, unexpected: [] });
  } finally {
    pages.end();
  }
});

// A Project switch waits also when one delete failed and another still waits. The failure drops a held switch, and a
// later click is not given to the browser: the card shows again when no delete waits.
it("drops a Project switch at a failure while another delete waits, and gives no later click to the browser", async () => {
  const ids = [conversationSource.memory_entry_id, second.memory_entry_id];
  let removes: ReturnType<typeof holdDelete>[] = [];
  const workspace = await workspaceWithOtherProject([conversationSource, second], (server) => {
    removes = ids.map((id) => holdDelete(server, id));
  });
  const pages = stopPageLoads([`/projects/${OTHER}`]);
  try {
    await deleteAndClose(["1", "2"]);
    await expect.poll(() => ids.every((id) => workspace.server.requests.includes(`DELETE ${P}/memory-entries/${id}`)))
      .toBe(true);
    await chooseInMenu(`[data-project-choice="${OTHER}"]`);
    removes[0]!.give(storeUnavailable());
    await expect.poll(() => workspace.server.answered.includes(`DELETE ${P}/memory-entries/${ids[0]}`)).toBe(true);
    await chooseInMenu(`[data-project-choice="${OTHER}"]`);
    await expect.poll(menuShown).toBe(false);
    const waiting = { card: cardShown(), loads: [...pages.loads] };
    removes[1]!.give(deleteApplied(ids[1]!));
    await expect.poll(cardShown).toBe(true);
    expect({ waiting, loads: pages.loads, unexpected: workspace.server.unexpected }).toEqual({
      waiting: { card: false, loads: [] }, loads: [], unexpected: [] });
  } finally {
    pages.end();
  }
});

// A new open of the card drops a held Project switch: the deletes that the author holds in the card stay with the card.
// Each way that shows the card drops it: the gear, and Forward to the settings address.
it.each([
  { name: "the gear", open: () => { click("[data-project-settings-link]"); } },
  { name: "Forward", open: () => { history.forward(); } },
])("drops a held Project switch at a new open of the card with $name", async ({ open }) => {
  const id = conversationSource.memory_entry_id;
  let remove!: ReturnType<typeof holdDelete>;
  const workspace = await workspaceWithOtherProject([conversationSource, second], (server) => {
    remove = holdDelete(server, id);
  });
  const pages = stopPageLoads([`/projects/${OTHER}`]);
  try {
    await deleteAndClose();
    await chooseInMenu(`[data-project-choice="${OTHER}"]`);
    await expect.poll(menuShown).toBe(false);
    open();
    await expect.poll(cardShown).toBe(true);
    remove.give(deleteApplied(id));
    await expect.poll(() => workspace.server.answered.includes(`DELETE ${P}/memory-entries/${id}`)).toBe(true);
    await expect.poll(() => document.querySelector("[data-memory-entry]")).not.toBeNull();
    expect({ loads: pages.loads, card: cardShown(), unexpected: workspace.server.unexpected }).toEqual({
      loads: [], card: true, unexpected: [] });
  } finally {
    pages.end();
  }
});

// A click with a modifier key or with another button opens a new tab or window: it does not leave the page, so it
// does not wait.
it.each([
  { name: "the Ctrl key", init: { ctrlKey: true } },
  { name: "the Shift key", init: { shiftKey: true } },
  { name: "the middle button", init: { button: 1 } },
])("gives a click with $name on a Project row to the browser while a delete waits", async ({ init }) => {
  const id = conversationSource.memory_entry_id;
  let remove!: ReturnType<typeof holdDelete>;
  const workspace = await workspaceWithOtherProject([conversationSource], (server) => {
    remove = holdDelete(server, id);
  });
  // A held switch would load the other Project after the delete; the test stops that load, and counts it.
  const pages = stopPageLoads([`/projects/${OTHER}`]);
  try {
    await deleteAndClose();
    await userEvent.click(document.querySelector("[data-project-menu]")!);
    await expect.poll(() => document.querySelector(`[data-project-choice="${OTHER}"]`)).not.toBeNull();
    const row = document.querySelector<HTMLElement>(`[data-project-choice="${OTHER}"]`)!;
    // The last listener reads the result of the page, and then stops the browser, so that no tab opens.
    let given: boolean | undefined;
    const read = (event: Event) => {
      given = !event.defaultPrevented;
      event.preventDefault();
    };
    addEventListener("click", read);
    try {
      row.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, ...init }));
    } finally {
      removeEventListener("click", read);
    }
    remove.give(deleteApplied(id));
    await expect.poll(() => workspace.server.answered.includes(`DELETE ${P}/memory-entries/${id}`)).toBe(true);
    // A page load that must not come has no condition to wait for: the test waits 100 ms.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect([given, menuShown(), pages.loads]).toEqual([true, true, []]);
  } finally {
    pages.end();
  }
});

const SETTINGS = `${WORKSPACE}/settings`;
const MARKED = { storyosSettingsCard: true };
const question = () => document.querySelector("[data-settings-leave]") !== null;
/** Runs `go`, and waits for the `popstate` of the move that it starts. */
const move = (go: () => void) => new Promise<void>((done) => {
  addEventListener("popstate", () => { done(); }, { once: true });
  go();
});

// The history of the card (docs/design/ui-standards.md, "Settings card"): the entry of the card has a mark, and the
// address agrees with the card after each move.
it("ends the question of Back as 留下 at Forward and at 留下, and 离开 closes the card at the workspace", async () => {
  const workspace = await openWorkspace((server) => { settingsRoutes(server, []); });
  await openCard("instruction");
  expect([location.pathname, history.state]).toEqual([SETTINGS, MARKED]);
  typeInto(field()!, "New rule.");
  for (const stay of [() => { history.forward(); }, () => { click("[data-settings-stay]"); }]) {
    await move(() => { history.back(); });
    await expect.poll(question).toBe(true);
    await move(stay);
    await expect.poll(question).toBe(false);
    expect([cardShown(), location.pathname, history.state, field()?.value])
      .toEqual([true, SETTINGS, MARKED, "New rule."]);
  }
  await move(() => { history.back(); });
  await expect.poll(question).toBe(true);
  click("[data-settings-leave]");
  await expect.poll(cardShown).toBe(false);
  expect(location.pathname).toBe(WORKSPACE);
  await move(() => { history.forward(); });
  await expect.poll(() => field()?.value).toBe("Old rule.");
  expect([cardShown(), location.pathname, workspace.server.unexpected]).toEqual([true, SETTINGS, []]);
});

// A reload keeps the mark of the entry: the close goes back over it, so Forward opens the card again. A load of the
// address with no mark replaces its entry at the close.
it.each([
  { name: "a marked entry", state: MARKED, moves: true },
  { name: "an entry with no mark", state: null, moves: false },
])("closes the card that a load of $name showed", async ({ state, moves }) => {
  history.pushState(state, "", SETTINGS);
  const entries = historyEntries();
  await openWorkspace((server) => { settingsRoutes(server, []); }, { path: SETTINGS });
  await expect.poll(() => field()?.value).toBe("Old rule.");
  if (moves) await move(() => { click("[data-return-to-writing]"); });
  else click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  expect([location.pathname, history.state, entries()]).toEqual([WORKSPACE, null, 0]);
  if (!moves) return;
  await move(() => { history.forward(); });
  await expect.poll(cardShown).toBe(true);
});

// A move of the card between `back()` of a close and its `popstate` waits for the `popstate`: a show then adds the
// entry of the card again, and a close does not go back a second time.
it("shows the card at a gear press between the close and its move of the history", async () => {
  const earlier = { earlier: true };
  history.pushState(earlier, "", WORKSPACE);
  await openWorkspace((server) => { settingsRoutes(server, []); });
  await openCard();
  await move(() => {
    click("[data-return-to-writing]");
    click("[data-project-settings-link]");
  });
  await expect.poll(() => location.pathname).toBe(SETTINGS);
  expect([cardShown(), history.state]).toEqual([true, MARKED]);
  // The page takes the `popstate` before `move` does, so each `back()` of the step is called when `move` ends.
  const back = vi.spyOn(history, "back");
  try {
    await move(() => {
      click("[data-return-to-writing]");
      click("[data-project-settings-link]");
      click("[data-return-to-writing]");
    });
    await expect.poll(cardShown).toBe(false);
    expect([back.mock.calls.length, location.pathname, history.state]).toEqual([1, WORKSPACE, earlier]);
  } finally {
    back.mockRestore();
  }
});

// The focus ring shows after an open from the keyboard, and not after a press of the pointer.
it.each([
  { name: "a press of the pointer", ring: false, open: async (gear: HTMLElement) => { await userEvent.click(gear); } },
  { name: "Enter", ring: true, open: async (gear: HTMLElement) => {
    gear.focus();
    await userEvent.keyboard("{Enter}");
  } },
])("shows the focus ring in the card only after an open from the keyboard: $name", async ({ ring, open }) => {
  await openWorkspace((server) => { settingsRoutes(server, []); });
  await open(document.querySelector<HTMLElement>("[data-project-settings-link]")!);
  await expect.poll(() => field()?.value).toBe("Old rule.");
  const focused = document.activeElement!;
  expect([focused.closest("[data-project-settings]") !== null, focused.matches(":focus-visible")]).toEqual([true, ring]);
});

// The memory line of an answer opens each entry in the settings card (ADR 0130): at 记忆, or at 人物 with its character
// selected, with the entry in view, the focus, and the landing mark.
const [BELL, LIN, GONE] = ["018f0000-0000-7001-8000-0000000a2111", "018f0000-0000-7001-8000-0000000a2112",
  "018f0000-0000-7001-8000-0000000a2113"];
const storedEntry = (id: string, number: string, entry_type: MemoryEntryInspect["entry_type"], title: string) => ({
  ...entry(null), memory_entry_id: id, entry_number: number, entry_type, title });
const lineWrite = (id: string, entry_type: string, title: string) => ({ kind: "memory_write",
  decision_id: "018f0000-0000-7001-8000-0000000a2114", action: "create", memory_entry_id: id, entry_type, title,
  current: true });
const LINE_ANSWER = { kind: "answer", decision_id: "018f0000-0000-7001-8000-0000000a2114", text: "记住了。" };

/** Opens the workspace with a settled Run whose results are `results` and the Memory Entries `entries`. */
async function openLine(entries: MemoryEntryInspect[], results: object[], prepare: (server: Server) => void = () => {}) {
  const workspace = await openWorkspace((server) => {
    settingsRoutes(server, entries);
    seedRun(server, CHAPTER, []);
    server.run = { ...server.run!, results: [...results, LINE_ANSWER] };
    prepare(server);
  });
  await expect.poll(() => document.querySelector("[data-memory-line]")).not.toBeNull();
  document.querySelector<HTMLElement>("[data-memory-line-count]")?.click();
  return workspace;
}
const lineLink = (id: string) => document.querySelector<HTMLElement>(`button[data-memory-line-entry="${id}"]`)!;
/** The section, the selected name, the element with the focus, and the marked entries of the card. */
const landed = () => {
  const focused = document.activeElement as HTMLElement;
  return { section: document.querySelector('[data-settings-item][aria-current="true"]')?.getAttribute(
    "data-settings-item"), name: document.querySelector(
    '[data-settings-panel]:not([hidden]) [data-character-name][aria-current="true"]')?.textContent ?? null,
  focused: focused.getAttribute("data-memory-entry-id") ?? focused.getAttribute("data-settings-item"),
  marked: [...document.querySelectorAll(".landing-mark")].map((item) => item.getAttribute("data-memory-entry-id")) };
};
/** Presses the line of `id`, and gives what the card shows when the focus is in it, and the focus after Esc. */
async function pressLine(id: string) {
  lineLink(id).click();
  await expect.poll(() => cardShown() && document.querySelector("[data-memory-entry-id]") !== null).toBe(true);
  await expect.poll(() => document.activeElement?.closest("[data-project-settings]") !== null).toBe(true);
  const shown = landed();
  await userEvent.keyboard("{Escape}");
  await expect.poll(cardShown).toBe(false);
  return { ...shown, back: document.activeElement === lineLink(id) };
}

// An entry that the settings read does not have opens the section with no mark.
it("opens the entry of a press on the memory line at its section, with the focus and the landing mark", async () => {
  const workspace = await openLine([storedEntry(BELL, "1", "foreshadowing", "铜铃"),
    storedEntry("018f0000-0000-7001-8000-0000000a2115", "2", "character", "阿禾"),
    storedEntry(LIN, "3", "character", "林舟")],
  [lineWrite(LIN, "character", "林舟"), lineWrite(BELL, "foreshadowing", "铜铃"), lineWrite(GONE, "other", "旧雨")]);

  expect({ lin: await pressLine(LIN), bell: await pressLine(BELL), gone: await pressLine(GONE),
    unexpected: workspace.server.unexpected }).toEqual({
    lin: { section: "characters", name: "林舟", focused: LIN, marked: [LIN], back: true },
    bell: { section: "memory", name: null, focused: BELL, marked: [BELL], back: true },
    gone: { section: "memory", name: null, focused: "memory", marked: [], back: true },
    unexpected: [],
  });
});

// A later write changed the type of each entry: the card opens the section that has the entry now.
it("opens the section of the type that the settings read gives, also when a later write changed the type", async () => {
  const workspace = await openLine([storedEntry(BELL, "1", "character", "铜铃"), storedEntry(LIN, "2", "other", "林舟")],
    [lineWrite(BELL, "foreshadowing", "铜铃"), lineWrite(LIN, "character", "林舟")]);

  expect({ bell: await pressLine(BELL), lin: await pressLine(LIN), unexpected: workspace.server.unexpected }).toEqual({
    bell: { section: "characters", name: "铜铃", focused: BELL, marked: [BELL], back: true },
    lin: { section: "memory", name: null, focused: LIN, marked: [LIN], back: true },
    unexpected: [],
  });
});

// A failed read of the settings keeps the open at the entry: 重新读取 gives the entries, and the card marks the entry.
it("marks the entry of the memory line after 重新读取 when the first read of the settings failed", async () => {
  let reads = 0;
  const workspace = await openLine([storedEntry(BELL, "1", "foreshadowing", "铜铃")],
    [lineWrite(BELL, "foreshadowing", "铜铃"), lineWrite(LIN, "character", "林舟")], (server) => {
      const answer = server.routes.get(`GET ${P}/memory-entries`)!;
      server.routes.set(`GET ${P}/memory-entries`, (...args) => {
        reads += 1;
        return reads === 1 ? jsonResponse({ schema_id: "storyos.problem.v1", code: "internal_error",
          message: "Failed." }, 500) : answer(...args);
      });
    });
  lineLink(BELL).click();
  await expect.poll(() => document.querySelector("[data-memory-read-failed]")).not.toBeNull();
  const failed = landed();
  document.querySelector<HTMLElement>("[data-memory-read-again]")!.click();
  await expect.poll(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-memory-entry-id"))
    .toBe(BELL);

  expect({ failed, after: landed(), reads, unexpected: workspace.server.unexpected }).toEqual({
    failed: { section: "memory", name: null, focused: "memory", marked: [] },
    after: { section: "memory", name: null, focused: BELL, marked: [BELL] },
    reads: 2,
    unexpected: [],
  });
});

// The choice of a section and a close end an open at an entry: the read that answers later moves and marks nothing.
it.each([
  ["the author chooses another section", async () => { click('[data-settings-item="instruction"]'); }],
  ["the card closes and the gear opens it again", async () => {
    await userEvent.keyboard("{Escape}");
    await expect.poll(cardShown).toBe(false);
    click("[data-project-settings-link]");
    await expect.poll(cardShown).toBe(true);
  }],
])("ends the open at an entry of the memory line when %s before the read answers", async (_, step) => {
  const held: (() => void)[] = [];
  const workspace = await openLine([storedEntry(BELL, "1", "character", "铜铃")],
    [lineWrite(BELL, "foreshadowing", "铜铃"), lineWrite(LIN, "character", "林舟")], (server) => {
      const answer = server.routes.get(`GET ${P}/memory-entries`)!;
      server.routes.set(`GET ${P}/memory-entries`, (...args) => new Promise<Response>((resolve) => {
        held.push(() => resolve(answer(...args) as Response));
      }));
    });
  lineLink(BELL).click();
  await expect.poll(() => cardShown() && held.length > 0).toBe(true);
  await step();
  const section = () => document.querySelector('[data-settings-item][aria-current="true"]')
    ?.getAttribute("data-settings-item");
  await expect.poll(section).toBe("instruction");
  for (const answer of held.splice(0)) answer();
  await expect.poll(() => document.querySelector(`[data-memory-entry-id="${BELL}"]`)).not.toBeNull();

  expect({ section: section(), marked: landed().marked, focused: document.activeElement
    ?.getAttribute("data-memory-entry-id") ?? null, unexpected: workspace.server.unexpected })
    .toEqual({ section: "instruction", marked: [], focused: null, unexpected: [] });
});

// A press on a used entry marks its exact sentence. When the text of the entry does not have the sentence now, the
// mark is on the entry (ADR 0131).
it("marks the sentence of a used entry, or the entry when its text does not have the sentence now", async () => {
  const sentence = "铃声在第三章响过。";
  const use = (id: string, entry_type: string, title: string) => ({ kind: "memory_use",
    decision_id: "018f0000-0000-7001-8000-0000000a2114", memory_entry_id: id, entry_type, title, sentence,
    sentence_number: 2, current: true });
  const workspace = await openLine([{ ...storedEntry(BELL, "1", "foreshadowing", "铜铃"), text: `铜铃会再响。${sentence}` },
    { ...storedEntry(LIN, "2", "character", "林舟"), text: "他不说话。" }],
  [use(BELL, "foreshadowing", "铜铃"), use(LIN, "character", "林舟")]);
  const marked = () => [...document.querySelectorAll(".landing-mark")].map((item) =>
    item.hasAttribute("data-landing-sentence") ? item.textContent : item.getAttribute("data-memory-entry-id"));
  const press = async (id: string) => {
    lineLink(id).click();
    await expect.poll(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-memory-entry-id"))
      .toBe(id);
    const shown = marked();
    await userEvent.keyboard("{Escape}");
    await expect.poll(cardShown).toBe(false);
    return shown;
  };

  expect({ bell: await press(BELL), lin: await press(LIN), unexpected: workspace.server.unexpected })
    .toEqual({ bell: [sentence], lin: [LIN], unexpected: [] });
});

// The author changed a used entry after the Run (ADR 0132): its text does not have the sentence now, so the mark is on
// the entry.
it("marks the entry when the author changed its text after the Run", async () => {
  const sentence = "铃声在第三章响过。";
  const entries = [{ ...storedEntry(BELL, "1", "foreshadowing", "铜铃"), text: `铜铃会再响。${sentence}` }];
  const workspace = await openLine(entries, [{ kind: "memory_use", decision_id: "018f0000-0000-7001-8000-0000000a2114",
    memory_entry_id: BELL, entry_type: "foreshadowing", title: "铜铃", sentence, sentence_number: 2, current: true }],
  (server) => server.routes.set(`PUT ${P}/memory-entries/${BELL}`, (init) => {
    entries[0] = { ...entries[0]!, version: "2", text: "铜铃不会再响。", origin: "author_edit" };
    return memoryCommandAnswer("updateMemoryEntry", { kind: "authoritative_applied", memory_entry_id: BELL,
      version: "2", memory_revision: "9", project_activity_position: "7" }, { scope: SCOPE, title: "Project A" })(
      new Headers(init?.headers).get("idempotency-key") ?? "");
  }));
  const marked = () => [...document.querySelectorAll(".landing-mark")].map((item) =>
    item.hasAttribute("data-landing-sentence") ? item.textContent : item.getAttribute("data-memory-entry-id"));
  const open = async () => {
    lineLink(BELL).click();
    await expect.poll(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-memory-entry-id"))
      .toBe(BELL);
    return marked();
  };
  const before = await open();
  click("[data-memory-edit]");
  await expect.poll(() => document.querySelector("[data-memory-edit-text]")).not.toBeNull();
  typeInto(document.querySelector<HTMLTextAreaElement>("[data-memory-edit-text]")!, "铜铃不会再响。");
  click("[data-memory-save]");
  await expect.poll(() => document.querySelector(`[data-memory-entry-id="${BELL}"] .memory-entry-text`)?.textContent)
    .toBe("铜铃不会再响。");
  await userEvent.keyboard("{Escape}");
  await expect.poll(cardShown).toBe(false);

  expect({ before, after: await open(), origin: document.querySelector("[data-memory-entry-origin]")?.textContent,
    unexpected: workspace.server.unexpected }).toEqual({ before: [sentence], after: [BELL], origin: "你改过的",
    unexpected: [] });
});

// The marked sentence of a long entry comes into view near the middle of the entry, and the focus stays on the entry
// (ADR 0131). The last sentence cannot come to the middle, because the scroll ends: it is fully in view.
it.each([
  { name: "a sentence in the middle", after: 40, middle: true },
  { name: "the last sentence", after: 0, middle: false },
])("scrolls $name of a long entry into view and keeps the focus on the entry", async ({ after, middle }) => {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  const sentence = "这一句在中间。";
  const lines = (from: number, count: number) => Array.from({ length: count }, (_, index) => `第 ${from + index} 行。`);
  const text = [...lines(1, 40), sentence, ...lines(42, after)].join("\n");
  const { width, height } = { width: innerWidth, height: innerHeight };
  await page.viewport(1440, 860);
  try {
    await openLine([{ ...storedEntry(BELL, "1", "foreshadowing", "铜铃"), text }], [{ kind: "memory_use",
      decision_id: "018f0000-0000-7001-8000-0000000a2114", memory_entry_id: BELL, entry_type: "foreshadowing",
      title: "铜铃", sentence, sentence_number: 41, current: true }]);
    lineLink(BELL).click();
    await expect.poll(() => (document.activeElement as HTMLElement | null)?.getAttribute("data-memory-entry-id"))
      .toBe(BELL);
    const mark = document.querySelector<HTMLElement>("[data-landing-sentence]")!;
    const view = document.querySelector<HTMLElement>("[data-memory-file]")!.getBoundingClientRect();
    const box = mark.getBoundingClientRect();
    const centre = (top: number, bottom: number) => (top + bottom) / 2;
    expect([mark.textContent, box.top >= view.top && box.bottom <= view.bottom,
      Math.abs(centre(box.top, box.bottom) - centre(view.top, view.bottom)) <= box.height]).toEqual([sentence, true, middle]);
  } finally {
    styles.remove();
    await page.viewport(width, height);
  }
});

const RAIN = "018f0000-0000-7001-8000-0000000a2117";
const fieldsText = () => document.querySelector<HTMLTextAreaElement>("[data-memory-edit-text]");
/** True when a reload or a close of the tab shows the leave prompt of the browser: the card has a text not saved. */
function leavePrompt(): boolean {
  const event = new Event("beforeunload", { cancelable: true });
  globalThis.dispatchEvent(event);
  return event.defaultPrevented;
}
const focusedField = () => document.activeElement?.hasAttribute("data-memory-edit-text") ?? false;
/**
 * The workspace with the entries 铜铃 and 旧雨 on a memory line. `saves` gives the answer of each save of 铜铃 in
 * order, and `reads` the answer of each read of the list after the first one: a test holds each one until it gives it.
 */
async function lineWithTwoEntries(type: MemoryEntryInspect["entry_type"] = "foreshadowing") {
  const saves: ((response: Response) => void)[] = [];
  const reads: ((ok: boolean) => void)[] = [];
  let instruction: (response: Response) => void = () => {};
  const workspace = await openLine([storedEntry(BELL, "1", type, "铜铃"),
    storedEntry(RAIN, "2", "foreshadowing", "旧雨")],
  [lineWrite(BELL, type, "铜铃"), lineWrite(RAIN, "foreshadowing", "旧雨")], (server) => {
    const list = server.routes.get(`GET ${P}/memory-entries`)!;
    let count = 0;
    server.routes.set(`GET ${P}/memory-entries`, (...args) => {
      count += 1;
      if (count === 1) return list(...args);
      return new Promise<Response>((resolve) => {
        reads.push((ok) => { resolve(ok ? list(...args) as Response : storeUnavailable()); });
      });
    });
    server.routes.set(`PUT ${INSTRUCTION}`, () => new Promise<Response>((resolve) => { instruction = resolve; }));
    server.routes.set(`PUT ${P}/memory-entries/${BELL}`, () => new Promise<Response>((resolve) => { saves.push(resolve); }));
  });
  return { workspace, saves, reads, instruction: (response: Response) => { instruction(response); } };
}
/**
 * The save of 铜铃 waits while the save of 项目指令 waits; the author goes to 项目指令 and closes the card. The save then
 * fails, and the fields of 铜铃 come back with the text in the hidden card.
 */
async function failedSaveBehindTheCard(section: "memory" | "characters" = "memory") {
  const line = await lineWithTwoEntries(section === "characters" ? "character" : "foreshadowing");
  const edit = `[data-settings-panel="${section}"] [data-memory-edit]`;
  const { workspace } = line;
  click("[data-project-settings-link]");
  await expect.poll(() => field()?.value).toBe("Old rule.");
  click(`[data-settings-item="${section}"]`);
  await expect.poll(() => document.querySelector(edit)).not.toBeNull();
  click(edit);
  await expect.poll(fieldsText).not.toBeNull();
  typeInto(fieldsText()!, "铜铃不会再响。");
  click("[data-memory-save]");
  await expect.poll(() => line.saves.length).toBe(1);
  await expect.poll(leavePrompt).toBe(false);
  click('[data-settings-item="instruction"]');
  typeInto(field()!, "New rule.");
  click("[data-project-instruction-save]");
  await expect.poll(() => workspace.server.requests.includes(`PUT ${INSTRUCTION}`)).toBe(true);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  line.saves[0]!(storeUnavailable());
  await expect.poll(() => fieldsText()?.value).toBe("铜铃不会再响。");
  // The unknown result reads the list again.
  await expect.poll(() => line.reads.length).toBe(1);
  line.reads[0]!(true);
  return line;
}
/** The section, the text of the fields, whether 内容 has the focus, and the marked entries. */
const afterOpen = () => ({ section: landed().section, text: fieldsText()?.value ?? null, inField: focusedField(),
  marked: landed().marked });

// The save of an entry failed after a close while another command waits, and its fields came back with the text. Each
// case starts from the hidden card, because the card is modal. An open at another entry asks first, as the choice of
// another entry does (ADR 0132): 留下 shows 记忆 with the fields and the focus in 内容, and marks nothing; 离开 drops
// the fields and marks the entry. An open at the entry of the fields asks nothing and keeps them.
it.each([
  { name: "another entry, then 留下", id: RAIN, answer: "[data-settings-stay]",
    shown: { section: "memory", text: "铜铃不会再响。", inField: true, marked: [] } },
  { name: "another entry, then 离开", id: RAIN, answer: "[data-settings-leave]",
    shown: { section: "memory", text: null, inField: false, marked: [RAIN] } },
  { name: "another entry than the character of the fields, then 留下", section: "characters" as const, id: RAIN,
    answer: "[data-settings-stay]",
    shown: { section: "characters", text: "铜铃不会再响。", inField: true, marked: [] } },
  { name: "another entry than the character of the fields, then 离开", section: "characters" as const, id: RAIN,
    answer: "[data-settings-leave]",
    shown: { section: "memory", text: null, inField: false, marked: [RAIN] } },
  { name: "the entry of the fields", id: BELL, answer: undefined,
    shown: { section: "memory", text: "铜铃不会再响。", inField: false, marked: [BELL] } },
])("asks before an open at $name drops the change of an entry", async ({ section, id, answer, shown }) => {
  const line = await failedSaveBehindTheCard(section);
  lineLink(id).click();
  await expect.poll(cardShown).toBe(true);
  const asked = await expect.poll(question).toBe(answer !== undefined).then(() => question());
  if (answer !== undefined) {
    click(answer);
    await expect.poll(question).toBe(false);
  }
  await expect.poll(afterOpen).toEqual(shown);
  line.instruction(saved("applied"));

  expect({ asked, unexpected: line.workspace.server.unexpected }).toEqual({ asked: answer !== undefined,
    unexpected: [] });
});

// The landing is done late: the read of the list failed after the first failed save, the author saved again and
// closed, and pressed another entry while that save waited (no fields, so no question). The save fails, the fields
// come back, and then a read gives the list: the fields stay, and the open selects and marks nothing. While the
// fields are open the list shows their entry, so the selection shows after 取消.
it("keeps the fields that came back before a late landing at another entry", async () => {
  const line = await lineWithTwoEntries();
  click("[data-project-settings-link]");
  await expect.poll(() => field()?.value).toBe("Old rule.");
  click('[data-settings-item="memory"]');
  await expect.poll(() => document.querySelector("[data-memory-edit]")).not.toBeNull();
  click("[data-memory-edit]");
  await expect.poll(fieldsText).not.toBeNull();
  typeInto(fieldsText()!, "铜铃不会再响。");
  click("[data-memory-save]");
  await expect.poll(() => line.saves.length).toBe(1);
  line.saves[0]!(storeUnavailable());
  await expect.poll(() => line.reads.length).toBe(1);
  line.reads[0]!(false);
  await expect.poll(() => document.querySelector("[data-memory-read-failed]")).not.toBeNull();
  await expect.poll(() => fieldsText()?.value).toBe("铜铃不会再响。");
  click("[data-memory-save]");
  await expect.poll(() => line.saves.length).toBe(2);
  // The card knows that the change is not unsaved now: a close asks nothing.
  await expect.poll(leavePrompt).toBe(false);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  lineLink(RAIN).click();
  await expect.poll(cardShown).toBe(true);
  line.saves[1]!(storeUnavailable());
  await expect.poll(() => fieldsText()?.value).toBe("铜铃不会再响。");
  await expect.poll(() => line.reads.length).toBe(2);
  line.reads[1]!(true);
  await expect.poll(() => document.querySelector("[data-memory-read-failed]")).toBeNull();
  // Two frames for the open and its mark after the read.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

  const shown = { question: question(), text: fieldsText()?.value, marked: landed().marked };
  click("[data-memory-edit-cancel]");
  await expect.poll(fieldsText).toBeNull();

  expect({ shown, selected: document.querySelector('[data-memory-item][aria-current="true"]')?.textContent,
    unexpected: line.workspace.server.unexpected }).toEqual({
    shown: { question: false, text: "铜铃不会再响。", marked: [] }, selected: "铜铃", unexpected: [] });
});

// The card stays mounted after a close while a command waits. A close ends the open at an entry, so a read that
// answers later and a later open of the card mark nothing.
it("ends the open at an entry when the card closes while a save waits", async () => {
  const held: (() => void)[] = [];
  let give: (response: Response) => void = () => {};
  const workspace = await openLine([storedEntry(BELL, "1", "foreshadowing", "铜铃")],
    [lineWrite(BELL, "foreshadowing", "铜铃"), lineWrite(LIN, "character", "林舟")], (server) => {
      const answer = server.routes.get(`GET ${P}/memory-entries`)!;
      server.routes.set(`GET ${P}/memory-entries`, (...args) => new Promise<Response>((resolve) => {
        held.push(() => resolve(answer(...args) as Response));
      }));
      server.routes.set(`PUT ${INSTRUCTION}`, () => new Promise<Response>((resolve) => { give = resolve; }));
    });
  click("[data-project-settings-link]");
  await expect.poll(() => field()?.value).toBe("Old rule.");
  typeInto(field()!, "New rule.");
  click("[data-project-instruction-save]");
  await expect.poll(() => workspace.server.requests.includes(`PUT ${INSTRUCTION}`)).toBe(true);
  click("[data-return-to-writing]");
  await expect.poll(cardShown).toBe(false);
  lineLink(BELL).click();
  await expect.poll(cardShown).toBe(true);
  await userEvent.keyboard("{Escape}");
  await expect.poll(cardShown).toBe(false);
  for (const answer of held.splice(0)) answer();
  await expect.poll(() => document.querySelector(`[data-memory-entry-id="${BELL}"]`)).not.toBeNull();
  click("[data-project-settings-link]");
  await expect.poll(cardShown).toBe(true);
  const shown = { marked: landed().marked, focused: document.activeElement?.getAttribute("data-memory-entry-id")
    ?? null };
  give(saved("applied"));

  expect({ shown, unexpected: workspace.server.unexpected }).toEqual({ shown: { marked: [], focused: null },
    unexpected: [] });
});
