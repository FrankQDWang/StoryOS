import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { acceptanceAnswer, rejectionAnswer, withdrawalAnswer } from "./decision-answer-fixture.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, PROPOSAL, READ_C, RETURN_C, SESSION_READ, SWITCH, UNDO, openWorkspace,
  refusedSave, seedRun, suggestBlockEdit, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { BLOCK, CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

// Issue 2555: the Undo key with the focus outside the manuscript. The browser never changes the manuscript by its own
// undo, and the key starts one Author Undo from each place that is no text field.

useArrivalWorkspace();
// The workspace gives each control its place and its size, so that the real pointer reaches it.
beforeAll(async () => {
  const styles = Object.assign(document.createElement("link"),
    { rel: "stylesheet", href: "/src/writing-workspace.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  document.head.append(styles);
  await loaded;
});

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
type Place = (workspace: Workspace) => Promise<unknown>;

const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const SESSION = { partition: { project_scope: SCOPE }, session: { base_snapshot: { chapter_id: CHAPTER } } };
const PROJECT_READ = `GET ${P}`;
const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const TREE = `GET ${P}/manuscript/tree`;
const decisionOf = (path: string) => `POST ${P}/proposals/${PROPOSAL}/${path}`;
const [ACCEPT, REJECT, WITHDRAW] = [decisionOf("acceptances"), decisionOf("rejections"), decisionOf("withdrawals")];
/** The answer of the Server to an Author Undo after a decision that no Undo can reverse. */
const barrier = { ...undoFixture, receipt: { ...undoFixture.receipt, result: "refused", author_action_sequence: null,
  authoritative_commit_ids: [], authoritative_revision_ids: [] }, effect: { kind: "unavailable", reason: "barrier" } };
const BARRIER = "无法继续撤销：更早的操作不能撤销。";
/** The answer to the Undo of a command of the tree or of a Chapter switch: a commit, and no Revision of a Chapter. */
function structural(open: object) {
  const { authoritative_revision: _none, ...effect } = undoFixture.effect;
  return { ...undoFixture, effect, receipt: { ...undoFixture.receipt, authoritative_revision_ids: [] },
    project: { ...undoFixture.project, open } };
}
const inChapterA = { kind: "current_chapter", current_chapter_id: CHAPTER };

/**
 * Presses a key and gives what it did: whether the page cancelled it, and whether an Author Undo runs directly after it.
 * An Author Undo shows 正在撤销… at once, so a test needs no wait for a request that does not come.
 */
async function press(keys: string) {
  let cancelled: boolean | undefined;
  const seenKey = (event: KeyboardEvent) => {
    if (event.key.toLowerCase() === "z") cancelled = event.defaultPrevented;
  };
  window.addEventListener("keydown", seenKey);
  await userEvent.keyboard(keys);
  window.removeEventListener("keydown", seenKey);
  return { cancelled, undoing: undoing() };
}
const undoing = () => document.body.textContent!.includes("正在撤销…");
const undo = () => press("{Meta>}z{/Meta}");
const redo = () => press("{Meta>}{Shift>}z{/Shift}{/Meta}");
/** The page keeps the key from the browser and starts no Author Undo. */
const NOTHING = { cancelled: true, undoing: false };
/** The page leaves the key to the text field. */
const LEFT = { cancelled: false, undoing: false };

const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector)!;
const focused = () => document.activeElement as HTMLElement;
async function click(selector: string) {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector));
}
const focusOn = (selector: string): Place => async () => {
  element(selector).focus();
  expect(focused()).toBe(element(selector));
};
const pageBody: Place = async () => {
  focused().blur();
  expect(focused()).toBe(document.body);
};
async function openRow(menu: string, row: string) {
  await click(menu);
  await click(`[data-menu-row="${row}"]`);
}

function settingsRoutes(server: Server) {
  server.routes.set(`GET ${P}/instruction`, () => jsonResponse({
    schema_id: "storyos.query.project-instruction.response.v1",
    correlation_id: "018f0000-0000-7001-8000-000000255501",
    project_scope: SCOPE, instruction: { instruction_revision_id: "018f0000-0000-7001-8000-000000255502", revision: "1",
      text: "Old rule." } }));
  server.routes.set(`GET ${P}/memory-entries`, () => jsonResponse({
    schema_id: "storyos.query.memory-entries.response.v1", correlation_id: "018f0000-0000-7001-8000-000000255503",
    project_scope: SCOPE, entries: [{ memory_entry_id: "018f0000-0000-7001-8000-000000255504", entry_number: "1",
      version: "1", entry_type: "other", title: "铜铃", description: "铃声。", text: "铜铃会再响。",
      origin: "chapter",
      source: { kind: "chapter", chapter_id: CHAPTER, title: "Chapter A", availability: "available" },
      changed_at: "2026-11-17T08:30:00.000Z" }] }));
}
/** A suggestion for the first paragraph, whose decisions apply. */
function suggestion(server: Server, fields: object = {}) {
  suggestBlockEdit(server, fields);
  const answers = (name: string, answer: (body: string, key: string) => Promise<unknown>) => {
    server.routes.set(name, async (init) => {
      Reflect.deleteProperty(server.lists, CHAPTER);
      return jsonResponse(await answer(String(init?.body), new Headers(init?.headers).get("idempotency-key") ?? ""));
    });
  };
  answers(REJECT, (body, key) => rejectionAnswer(body, key, SESSION, PROPOSAL));
  answers(WITHDRAW, (body, key) => withdrawalAnswer(body, key, SESSION,
    { ...proposalFixture.proposal, proposal_id: PROPOSAL }, "valid"));
  answers(ACCEPT, (body, key) => {
    const { blocks } = server.texts[CHAPTER]!;
    server.editElsewhere(CHAPTER);
    const { revision } = server.texts[CHAPTER]!;
    const next = blocks!.map((block) => block.manuscript_block_id === BLOCK ? { ...block, text: "Accepted" } : block);
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks: next, body: next.map(({ text }) => text).join("\n") };
    return acceptanceAnswer(body, key, SESSION, PROPOSAL, { kind: "applied",
      authoritative_commit_id: "018f0000-0000-7001-8000-000000255505",
      authoritative_revision: { revision_id: revision, body: server.texts[CHAPTER]!.body,
        blocks: next.map((block) => ({ ...block, block_kind: "paragraph" })) } as { revision_id: string } });
  });
}
const CONDITION = "018f0000-0000-7001-8000-000000255506";
/** A suggestion whose card has 撤回. */
const withdrawable = (server: Server) => suggestion(server, { condition_refs: [CONDITION],
  source_condition: { kind: "proposal_recovery_conflict", proposal_recovery_conflict_ref: CONDITION } });

/**
 * The workspace with the saved letters `xy` in the last paragraph, Second. The page loaded again after them, so its
 * history is empty, and the Undo key gives an Author Undo (#2577).
 */
async function typed(prepare: (server: Server) => void = () => {}, before = 0) {
  const blocks = [{ manuscript_block_id: BLOCK, text: "Base" },
    ...Array.from({ length: before }, (_, index) => ({ text: "More",
      manuscript_block_id: `018f0000-0000-7001-8000-0000002557${String(index).padStart(2, "0")}` })),
    { manuscript_block_id: "018f0000-0000-7001-8000-0000000000b2", text: "Second" }];
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { assistance: true, acceptEdits: true, undoEdits: true, undo: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, blocks, body: blocks.map(({ text }) => text).join("\n") };
    prepare(server);
  });
  const atEnd = async () => {
    await expect.poll(() => workspace.shown().editable).toBe(true);
    if (workspace.server.lists[CHAPTER] !== undefined) {
      await expect.poll(() => element("[data-proposal-reject], [data-proposal-withdraw]")).not.toBeNull();
    }
    await applyTrustedInput({ operation: "click_block_end", block: blocks.length - 1 });
  };
  await atEnd();
  await userEvent.keyboard("xy");
  await expect.poll(() => workspace.server.editRequests.length).toBe(1);
  await expect.poll(workspace.saveState).toBe("saved");
  await workspace.reload();
  await atEnd();
  return workspace;
}
/** The text of the last paragraph, and the count of the Undo requests and of the Author Edits. */
const seen = ({ shown, server }: Workspace) => ({ text: shown().body.split("\n").at(-1),
  undos: server.requests.filter((name) => name === UNDO).length,
  edits: server.requests.filter((name) => name === AUTHOR_EDITS).length });
const UNCHANGED = { text: "Secondxy", undos: 0, edits: 1 };
const UNDONE = { text: "Second", undos: 1, edits: 1 };

/** Presses ⌘Z with the answer held: one Author Undo starts, and the browser changes no text. Then the answer comes. */
async function undoesOnce(workspace: Workspace, key = undo) {
  const before = seen(workspace);
  workspace.server.hold(UNDO);
  expect(await key()).toEqual({ cancelled: true, undoing: true });
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  expect(seen(workspace)).toEqual({ ...before, undos: before.undos + 1 });
  workspace.server.release(UNDO);
  await expect.poll(undoing).toBe(false);
}

const PLACES: [string, Place, ((server: Server) => void)?][] = [
  ["the manuscript", async () => {}],
  ["a button of a candidate card", focusOn("[data-proposal-accept]"), suggestion],
  ["the page body", pageBody],
  ["a Chapter button of the tree", async ({ button }) => { button(CHAPTER).focus(); }],
  ["the link 项目设置", focusOn("[data-project-settings-link]")],
  ["the button 历史对话", focusOn("[data-assistant-conversation-history]")],
  ["the button 收起写作助手", focusOn("[data-assistant-toggle]")],
  ["a column divider", focusOn("[data-column-divider=tree]")],
  ["the control of a menu after its close", async () => {
    await click("[data-project-menu]");
    await expect.poll(() => element(".menu")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => element(".menu")).toBeNull();
  }],
  ["the control of 导出稿件 after its close", async () => {
    await click("[data-export-entry]");
    await expect.poll(() => element("dialog:modal")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => element("dialog:modal")).toBeNull();
  }],
];
it.each(PLACES)("starts one Author Undo from %s, and the browser changes no text", async (
  _name, place, prepare) => {
  const workspace = await typed((server) => { prepare?.(server); });
  await place(workspace);
  const trees = () => workspace.server.requests.filter((name) => name === TREE).length;
  const read = trees();
  await undoesOnce(workspace);
  await expect.poll(() => seen(workspace)).toEqual(UNDONE);
  expect(trees()).toBe(read);
});

it.each([
  ["接受", "accept", suggestion], ["撤回", "withdraw", withdrawable],
] satisfies [string, string, (server: Server) => void][])(
  "starts one Author Undo after %s from the page body, and shows the sentence of the answer", async (
    _name, control, prepare) => {
  const workspace = await typed((server) => { prepare(server); server.undoAnswer = barrier; });
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => element(".proposal-actions")).toBeNull();
  await expect.poll(() => [workspace.shown().editable, "arriving" in workspace.ready()]).toEqual([true, false]);
  await expect.poll(() => seen(workspace).text).toBe("Secondxy");
  // The press on a button of the card keeps the focus in the text.
  await pageBody(workspace);
  await undoesOnce(workspace);
  await expect.poll(() => workspace.shown().alert).toBe(BARRIER);
});

/** The latest open action is a command of the tree, so an Author Undo goes out from each Chapter (ADR 0152). */
const treeCommand = ({ server }: Workspace) => { server.act("tree", () => {}); };

// The Undo of the removal of the shown Chapter opens it again. The editor of the later one stays until then.
it.each([
  ["the page body", pageBody],
  ["the manuscript", () => applyTrustedInput({ operation: "click_block_end", block: 0 })],
] satisfies [string, Place][])(
  "opens Chapter A by the Author Undo of its removal, and does a second press from %s after it", async (_name, place) => {
  const workspace = await typed((server) => {
    server.undoAnswer = () => { server.moveTo(CHAPTER); server.moveSnapshot(); return structural(inChapterA); };
  });
  treeCommand(workspace);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, workspace.shown().editable, "arriving" in workspace.ready()])
    .toEqual(["Chapter B", true, false]);
  await expect.poll(workspace.saveState).toBe("saved");
  await pageBody(workspace);
  workspace.server.hold(PROJECT_READ);
  await undoesOnce(workspace);
  await expect.poll(() => workspace.server.isHeld(PROJECT_READ)).toBe(true);
  await place(workspace);
  expect(workspace.shown()).toMatchObject({ title: "Chapter B", editable: false });
  expect(await undo()).toEqual({ cancelled: true, undoing: true });
  expect(seen(workspace).undos).toBe(1);
  workspace.server.undoAnswer = barrier;
  workspace.server.release(PROJECT_READ);
  await expect.poll(() => [workspace.shown().title, workspace.shown().editable, workspace.shown().alert, undoing()])
    .toEqual(["Chapter A", true, BARRIER, false]);
  expect(seen(workspace).undos).toBe(2);
});

it("opens the empty Project after the Author Undo of its first Chapter", async () => {
  const workspace = await typed((server) => {
    server.undoAnswer = () => { server.removeChapters(); return structural({ kind: "empty" }); };
  });
  await pageBody(workspace);
  await undo();
  await expect.poll(() => element("[data-manuscript-editor]")).toBeNull();
  await expect.poll(() => element("[data-add-chapter]")).not.toBeNull();
  expect(document.querySelectorAll("button[data-chapter-id]")).toHaveLength(0);
  expect(workspace.server.requests.filter((name) => name === UNDO)).toHaveLength(1);
});

// The author can edit during a Run, so the key acts as in the editor.
it("starts one Author Undo while a Run is in progress", async () => {
  const workspace = await typed((server) => { server.acceptRuns = true; server.admitRuns = true; });
  await click('textarea[name="assistant-message"]');
  await userEvent.keyboard("Help.{Enter}");
  await expect.poll(() => workspace.server.run?.status).toBe("claimed");
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await pageBody(workspace);
  await undoesOnce(workspace);
  await expect.poll(() => [seen(workspace), workspace.server.run?.status]).toEqual([UNDONE, "claimed"]);
});

const SETTINGS: Place = async () => {
  await click("[data-project-settings-link]");
  await expect.poll(() => element<HTMLTextAreaElement>("[data-project-instruction]")?.value).toBe("Old rule.");
};
const FIELDS: [string, Place, ((server: Server) => void)?][] = [
  ["the assistant input", () => click('textarea[name="assistant-message"]')],
  ["the search field", () => click("[data-search-toggle]")],
  ["the name field of a Chapter", () => openRow(`[data-chapter-menu="${CHAPTER_B}"]`, "rename")],
  ["the name field of the Project", () => openRow("[data-project-menu]", "rename")],
  ["the name field of a new Volume", () => openRow("[data-add-chapter]", "volume")],
  ["the field of 项目设置", async (workspace) => {
    await SETTINGS(workspace);
    element("[data-project-instruction]").focus();
  }, settingsRoutes],
  ["the text field of a memory entry", async (workspace) => {
    await SETTINGS(workspace);
    await click('[data-settings-item="memory"]');
    await click("[data-memory-edit]");
    await expect.poll(() => element("[data-memory-edit-text]")).not.toBeNull();
    element("[data-memory-edit-text]").focus();
  }, settingsRoutes],
];
const value = () => (focused() as HTMLInputElement | HTMLTextAreaElement).value;

it.each(FIELDS)("keeps the focus and changes nothing in %s with no step of its own", async (_name, open, prepare) => {
  const workspace = await typed(prepare);
  await open(workspace);
  const field = focused();
  expect(field.matches("input, textarea")).toBe(true);
  const before = value();
  expect(await undo()).toEqual(LEFT);
  expect([focused() === field, value(), seen(workspace)]).toEqual([true, before, UNCHANGED]);
});

it.each(FIELDS)("undoes and redoes the text of %s", async (_name, open, prepare) => {
  const workspace = await typed(prepare);
  await open(workspace);
  const [field, before] = [focused(), value()];
  (field as HTMLInputElement).setSelectionRange(before.length, before.length);
  await userEvent.keyboard("m");
  expect(value()).toBe(`${before}m`);
  expect([await undo(), value()]).toEqual([LEFT, before]);
  expect([await redo(), value()]).toEqual([LEFT, `${before}m`]);
  expect([focused() === field, seen(workspace)]).toEqual([true, UNCHANGED]);
});

// Chrome has one undo list for the page: its undo goes to the field of the latest step and takes the focus there.
it("changes no other text field by ⌘Z and ⌘⇧Z in a field with no step of its own", async () => {
  const workspace = await typed();
  await click('textarea[name="assistant-message"]');
  const input = focused() as HTMLTextAreaElement;
  await userEvent.keyboard("mno");
  expect([await undo(), input.value]).toEqual([LEFT, "mn"]);
  await click("[data-search-toggle]");
  const field = focused();
  expect(field.matches("input")).toBe(true);
  for (const key of [undo, redo]) {
    expect([await key(), input.value, focused() === field]).toEqual([LEFT, "mn", true]);
  }
});

it("does not change the assistant input by ⌘Z and ⌘⇧Z on the page body", async () => {
  const workspace = await typed();
  await click('textarea[name="assistant-message"]');
  const input = focused() as HTMLTextAreaElement;
  await userEvent.keyboard("mno");
  await undo();
  expect(input.value).toBe("mn");
  await pageBody(workspace);
  expect([await redo(), input.value]).toEqual([NOTHING, "mn"]);
  await undoesOnce(workspace);
  await expect.poll(() => seen(workspace)).toEqual(UNDONE);
  expect(input.value).toBe("mn");
});

// The Edit menu of the browser gives this input with no key.
it.each(["historyUndo", "historyRedo"])("cancels the input %s of the browser in the manuscript", async (inputType) => {
  const workspace = await typed();
  const input = new InputEvent("beforeinput", { inputType, bubbles: true, cancelable: true });
  workspace.editor().dispatchEvent(input);
  expect([input.defaultPrevented, seen(workspace)]).toEqual([true, UNCHANGED]);
});

const openCard = async () => {
  await click("[data-export-entry]");
  await expect.poll(() => element("dialog:modal")).not.toBeNull();
  focused().blur();
};
const decides = (control: string, name: string): Place => async (workspace) => {
  workspace.server.hold(name);
  await click(`[data-proposal-${control}]`);
  await expect.poll(() => workspace.server.isHeld(name)).toBe(true);
};
it.each<[string, Place]>([
  ["a menu is open", async () => {
    await click("[data-project-menu]");
    await expect.poll(() => element(".menu")).not.toBeNull();
  }],
  ["a card is open", openCard],
  ["the card of the paragraph rail is open", async () => {
    await userEvent.hover(element(".paragraph-rail-place"));
    await expect.poll(() => element("[data-paragraph-rail-card]")).not.toBeNull();
    focused().blur();
  }],
])("starts no Author Undo while %s", async (_name, enter) => {
  const workspace = await typed();
  await enter(workspace);
  const before = workspace.shown().body;
  expect(await undo()).toEqual(NOTHING);
  expect([workspace.shown().body, seen(workspace).undos, seen(workspace).edits]).toEqual([before, 0, 1]);
});

/** Each open step of the page holds the request `name`. The page shows the Chapter `title` at the end. */
const OPEN_STEPS: { step: string; name: string; enter: Place; prepare?: (server: Server) => void; title: string }[] = [
  { step: "a Chapter arrives", name: SWITCH, title: "Chapter B", enter: async ({ server, button, shown }) => {
    server.hold(SWITCH);
    await userEvent.click(button(CHAPTER_B));
    await expect.poll(() => [server.isHeld(SWITCH), shown().title]).toEqual([true, "Chapter B"]);
    focused().blur();
  } },
  // The editor of the earlier Chapter takes no letter during the switch of a search result (#2689).
  { step: "the switch of a search result runs", name: SWITCH, title: "Chapter B", enter: async ({ server, shown }) => {
    await click("[data-search-toggle]");
    await userEvent.keyboard("Beta");
    server.hold(SWITCH);
    await click('[data-search-query="Beta"] [data-search-match]');
    await expect.poll(() => server.isHeld(SWITCH)).toBe(true);
    expect(shown()).toMatchObject({ title: "Chapter A", editable: false });
    focused().blur();
  } },
  { step: "the page opens the Chapter of a result", name: READ_C, title: "Chapter C",
    prepare: (server) => { seedRun(server, CHAPTER_C, [RETURN_C]); }, enter: async ({ server, shown }) => {
    server.hold(READ_C);
    await click("[data-proposal-return]");
    await expect.poll(() => server.isHeld(READ_C)).toBe(true);
    expect(shown()).toMatchObject({ title: "Chapter A", editable: false });
  } },
  { step: "a rename of a Chapter is in flight", name: RENAME_B, title: "Chapter A", enter: async ({ server }) => {
    server.hold(RENAME_B);
    await openRow(`[data-chapter-menu="${CHAPTER_B}"]`, "rename");
    await userEvent.keyboard("{End}!{Enter}");
    await expect.poll(() => server.isHeld(RENAME_B)).toBe(true);
    focused().blur();
  } },
];
it.each(OPEN_STEPS)("does a press one time at the end when $step", async ({ name, enter, prepare, title }) => {
  const workspace = await typed((server) => { prepare?.(server); });
  await enter(workspace);
  const before = workspace.shown().body;
  expect(await undo()).toEqual({ cancelled: true, undoing: true });
  expect([workspace.shown().body, seen(workspace).undos]).toEqual([before, 0]);
  treeCommand(workspace);
  workspace.server.undoAnswer = barrier;
  workspace.server.release(name);
  await expect.poll(() => [workspace.shown().title, workspace.shown().editable, workspace.shown().alert, undoing()])
    .toEqual([title, true, BARRIER, false]);
  await expect.poll(workspace.saveState).toBe("saved");
  expect(seen(workspace).undos).toBe(1);
});

it("starts no Author Undo while 接受 runs, and one after it", async () => {
  const workspace = await typed((server) => { suggestion(server); server.undoAnswer = barrier; });
  await decides("accept", ACCEPT)(workspace);
  await undo();
  expect(seen(workspace).undos).toBe(0);
  workspace.server.act("acceptance");
  workspace.server.release(ACCEPT);
  await expect.poll(() => seen(workspace).undos).toBe(1);
  await expect.poll(() => [workspace.shown().editable, undoing()]).toEqual([true, false]);
  expect(seen(workspace).undos).toBe(1);
});

it.each([
  ["fails", async ({ server }) => {
    server.refuse.add(READ_C);
    await click("[data-proposal-return]");
    await expect.poll(() => element('.editor-panel [role="alert"]')).not.toBeNull();
  }],
  // The read of Chapter C has no answer here.
  ["ends by the choice of another Chapter", async ({ server, button, shown, ready }) => {
    server.hold(READ_C);
    await click("[data-proposal-return]");
    await expect.poll(() => server.isHeld(READ_C)).toBe(true);
    await userEvent.click(button(CHAPTER_B));
    await expect.poll(() => [shown().title, shown().editable, "arriving" in ready()]).toEqual(["Chapter B", true, false]);
  }],
] satisfies [string, Place][])("starts one Author Undo after the opening of the Chapter of a result %s", async (
  _name, end) => {
  const workspace = await typed((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); server.undoAnswer = barrier; });
  treeCommand(workspace);
  await end(workspace);
  await pageBody(workspace);
  await undoesOnce(workspace);
  workspace.server.release(READ_C);
});

it("does a press one time after the opening of the Chapter of a result that fails again", async () => {
  const workspace = await typed((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); server.undoAnswer = barrier; });
  // The second failure shows the sentence of the first one, so it changes no state of the page.
  workspace.server.refuse.add(READ_C);
  await click("[data-proposal-return]");
  await expect.poll(() => workspace.shown().alert).toBe("无法打开候选位置。");
  workspace.server.refuse.delete(READ_C);
  workspace.server.hold(READ_C);
  await click("[data-proposal-return]");
  await expect.poll(() => workspace.server.isHeld(READ_C)).toBe(true);
  treeCommand(workspace);
  expect(await undo()).toEqual({ cancelled: true, undoing: true });
  workspace.server.refuse.add(READ_C);
  workspace.server.release(READ_C);
  await expect.poll(() => [seen(workspace).undos, workspace.shown().alert, undoing()]).toEqual([1, BARRIER, false]);
});

it("shows only why the editor stopped when a press waited for an opening with no answer", async () => {
  const workspace = await typed((server) => { seedRun(server, CHAPTER_C, [RETURN_C]); server.lostSwitch = 2; });
  workspace.server.hold(SWITCH);
  await click("[data-proposal-return]");
  await expect.poll(() => workspace.server.isHeld(SWITCH)).toBe(true);
  expect(await undo()).toEqual({ cancelled: true, undoing: true });
  workspace.server.release(SWITCH);
  await expect.poll(() => [workspace.shown().alert, workspace.shown().editable, undoing()])
    .toEqual(["无法打开写作会话。", false, false]);
});

it("does a press in another Chapter after the answer of 撤回, and sends no Undo", async () => {
  const workspace = await typed((server) => { withdrawable(server); server.undoAnswer = barrier; });
  workspace.server.holdAnswer(WITHDRAW);
  await click("[data-proposal-withdraw]");
  await expect.poll(() => workspace.server.isHeld(WITHDRAW)).toBe(true);
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.shown().title, workspace.shown().editable, "arriving" in workspace.ready()])
    .toEqual(["Chapter B", true, false]);
  await pageBody(workspace);
  expect([await undo(), seen(workspace).undos]).toEqual([{ cancelled: true, undoing: true }, 0]);
  workspace.server.release(WITHDRAW);
  // The answer tells that the latest action is in Chapter A, so the page sends no Undo.
  await expect.poll(() => [workspace.shown().alert, undoing()])
    .toEqual(["无法撤销：最近的修改在《Chapter A》里，请先到那一章撤销。", false]);
  expect(seen(workspace).undos).toBe(0);
});

it("starts one Author Undo while the card of a selection is not in view", async () => {
  const workspace = await typed(undefined, 60);
  await userEvent.keyboard("{Shift>}{ArrowLeft}{/Shift}");
  await expect.poll(() => element<HTMLElement>("[data-selection-card]")?.hidden).toBe(false);
  // A hidden card stays only when the focus was in its field.
  await userEvent.click(element("[data-selection-card] input"));
  element(".editor-panel").scrollTop = 0;
  await expect.poll(() => element<HTMLElement>("[data-selection-card]")?.hidden).toBe(true);
  await expect.poll(focused).toBe(document.body);
  await undoesOnce(workspace);
  await expect.poll(() => seen(workspace)).toEqual(UNDONE);
});

const keyOf = (init: KeyboardEventInit) =>
  new KeyboardEvent("keydown", { key: "z", metaKey: true, bubbles: true, cancelable: true, ...init });
const failureOf = () => element("[data-editor-failure]")?.getAttribute("data-editor-failure");
it("starts no Author Undo in 需要处理", async () => {
  const workspace = await typed();
  workspace.server.saveAnswer = refusedSave;
  await userEvent.keyboard("w");
  await expect.poll(workspace.saveState).toBe("needs_attention");
  await pageBody(workspace);
  const failure = failureOf();
  expect(await undo()).toEqual(NOTHING);
  expect([seen(workspace), workspace.saveState(), failureOf()])
    .toEqual([{ text: "Secondxyw", undos: 0, edits: 2 }, "needs_attention", failure]);
  // The read-only manuscript has no keys of its own, so the page takes the key from the browser there too.
  const event = keyOf({});
  element("[data-manuscript-editor] p").dispatchEvent(event);
  expect([event.defaultPrevented, undoing()]).toEqual([true, false]);
});

const compose = (at: number) => applyImeComposition({ text: "zhong", replacementStart: at, replacementEnd: at,
  selectionStart: 5, selectionEnd: 5 });
const COMPOSED: [string, Place][] = [
  ["the assistant input", async () => {
    await click('textarea[name="assistant-message"]');
    await compose(0);
  }],
  ["the manuscript", async () => {
    const selection = getSelection()!;
    const [node, offset] = [selection.anchorNode!, selection.anchorOffset];
    selection.setBaseAndExtent(element("[data-manuscript-editor]"), 0, node, offset);
    const at = selection.toString().length;
    selection.collapse(node, offset);
    await compose(at);
  }],
];
it.each(COMPOSED)("starts no Author Undo during a composition in %s", async (_name, enter) => {
  const workspace = await typed();
  await enter(workspace);
  expect((await undo()).undoing).toBe(false);
  expect([seen(workspace).undos, workspace.saveState() === "needs_attention"]).toEqual([0, false]);
  // The confirmed text goes into the place of the composition.
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  await expect.poll(() => focused().matches("textarea") ? value() : seen(workspace).text).toContain("中");
  await expect.poll(workspace.saveState).toBe("saved");
});

it.each([
  ["a repeat of a held key", { repeat: true }, true],
  ["a key of a composition", { isComposing: true }, false],
  // With Caps Lock, the key of Redo is a small letter.
  ["the key of Redo with Caps Lock", { shiftKey: true }, true],
] satisfies [string, KeyboardEventInit, boolean][])("starts no Author Undo by %s", async (_name, init, cancelled) => {
  const workspace = await typed();
  await pageBody(workspace);
  const event = keyOf(init);
  document.body.dispatchEvent(event);
  await new Promise(requestAnimationFrame);
  expect([event.defaultPrevented, undoing(), seen(workspace)]).toEqual([cancelled, false, UNCHANGED]);
});

it("starts no Author Undo by a key that another part of the page used", async () => {
  const workspace = await typed();
  const button = workspace.button(CHAPTER);
  button.focus();
  button.addEventListener("keydown", (event) => { event.preventDefault(); });
  expect([await undo(), seen(workspace)]).toEqual([NOTHING, UNCHANGED]);
});

it("starts no second Author Undo until the end of the first", async () => {
  const workspace = await typed();
  await pageBody(workspace);
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await undo();
  await new Promise(requestAnimationFrame);
  expect(seen(workspace)).toEqual({ ...UNCHANGED, undos: 1 });
  // Then the second press has no action to take back.
  workspace.server.undo = false;
  workspace.server.release(UNDO);
  await expect.poll(() => [seen(workspace), undoing()]).toEqual([UNDONE, false]);
});

/** Renames Chapter B. The Undo gives it its earlier title. */
async function renamed() {
  const workspace = await typed((server) => {
    server.undoAnswer = () => {
      server.texts[CHAPTER_B] = { ...server.texts[CHAPTER_B]!, title: "Chapter B" };
      return structural(inChapterA);
    };
  });
  await openRow(`[data-chapter-menu="${CHAPTER_B}"]`, "rename");
  // The rename and its tree read can be complete before the call of the key ends.
  const trees = workspace.server.answered.filter((name) => name === TREE).length;
  await userEvent.keyboard("{End}!{Enter}");
  await expect.poll(() => workspace.server.answered.includes(RENAME_B)).toBe(true);
  await expect.poll(() => workspace.server.answered.filter((name) => name === TREE).length).toBeGreaterThan(trees);
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).toContain("Chapter B!");
  return workspace;
}
it.each([
  ["a Chapter button of the tree", async ({ button }) => { button(CHAPTER_B).focus(); }],
  ["the manuscript", () => applyTrustedInput({ operation: "click_block_end", block: 1 })],
] satisfies [string, Place][])("shows the earlier title in the tree after the Author Undo of a rename from %s", async (
  _name, place) => {
  const workspace = await renamed();
  await place(workspace);
  await undoesOnce(workspace);
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).not.toContain("!");
  expect(seen(workspace)).toEqual({ ...UNCHANGED, undos: 1 });
});

it("shows the earlier title also when the author types before the page read the result of the Author Undo", async () => {
  const workspace = await renamed();
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  // The answer of the repeat has no state, so the page reads the Editor Session.
  workspace.server.lostUndo = 1;
  workspace.server.hold(SESSION_READ);
  await undo();
  await expect.poll(() => workspace.server.isHeld(SESSION_READ)).toBe(true);
  await userEvent.keyboard("w");
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).not.toContain("!");
  workspace.server.release(SESSION_READ);
  await expect.poll(() => [seen(workspace), workspace.saveState()])
    .toEqual([{ text: "Secondxyw", undos: 2, edits: 2 }, "saved"]);
});
