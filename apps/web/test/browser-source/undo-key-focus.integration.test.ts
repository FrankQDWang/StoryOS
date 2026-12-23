import { beforeAll, expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { rejectionAnswer } from "./decision-answer-fixture.ts";
import { AUTHOR_EDITS, CHAPTER_B, P, PROPOSAL, SWITCH, UNDO, openWorkspace, suggestBlockEdit, useArrivalWorkspace,
} from "./chapter-arrival-harness.ts";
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
const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
const TREE = `GET ${P}/manuscript/tree`;
const REJECT = `POST ${P}/proposals/${PROPOSAL}/rejections`;
const ACCEPT = `POST ${P}/proposals/${PROPOSAL}/acceptances`;
const refusedReceipt = { ...undoFixture.receipt, result: "refused", author_action_sequence: null,
  authoritative_commit_ids: [], authoritative_revision_ids: [] };
/** The answer of the Server to an Author Undo after a Rejection. */
const barrier = { ...undoFixture, receipt: refusedReceipt, effect: { kind: "unavailable", reason: "barrier" } };
const BARRIER = "无法继续撤销：更早的操作不能撤销。";

const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
const redo = () => userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
const element = <Item extends HTMLElement>(selector: string) => document.querySelector<Item>(selector)!;
const focused = () => document.activeElement as HTMLElement;
/** The time of an edit and its save, so that a wrong change shows before the check. */
const settle = () => new Promise((resolve) => { setTimeout(resolve, 1000); });

async function press(selector: string) {
  await expect.poll(() => element(selector)).not.toBeNull();
  await userEvent.click(element(selector));
}
const focusOn = (selector: string): Place => async () => {
  element(selector).focus();
  expect(focused()).toBe(element(selector));
};
const pageBody: Place = async () => { focused().blur(); };
async function openRow(menu: string, row: string) {
  await press(menu);
  await expect.poll(() => element(`[data-menu-row="${row}"]`)).not.toBeNull();
  await userEvent.click(element(`[data-menu-row="${row}"]`));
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
/** A suggestion for the first paragraph, whose Rejection applies. */
function suggestion(server: Server) {
  suggestBlockEdit(server);
  server.routes.set(REJECT, async (init) => {
    Reflect.deleteProperty(server.lists, CHAPTER);
    const key = new Headers(init?.headers).get("idempotency-key") ?? "";
    return jsonResponse(await rejectionAnswer(String(init?.body), key,
      { partition: { project_scope: SCOPE }, session: { base_snapshot: { chapter_id: CHAPTER } } }, PROPOSAL));
  });
}

/** The workspace with the paragraphs Base and Second, after the author typed `xy` in Second and the save ended. */
async function typed(prepare: (server: Server) => void = () => {}) {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { assistance: true, acceptEdits: true, undoEdits: true, undo: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base\nSecond", blocks: [
      { manuscript_block_id: BLOCK, text: "Base" },
      { manuscript_block_id: "018f0000-0000-7001-8000-0000000000b2", text: "Second" }] };
    settingsRoutes(server);
    prepare(server);
  });
  if (workspace.server.lists[CHAPTER] !== undefined) {
    await expect.poll(() => element("[data-proposal-reject]")).not.toBeNull();
  }
  await applyTrustedInput({ operation: "click_block_end", block: 1 });
  await userEvent.keyboard("xy");
  await expect.poll(() => workspace.server.editRequests.length).toBe(1);
  await expect.poll(workspace.saveState).toBe("saved");
  return workspace;
}
/** The text of the manuscript, and the count of the Undo requests and of the Author Edits. */
const seen = ({ shown, server }: Workspace) => ({ text: shown().body.split("\n").at(-1),
  undos: server.requests.filter((name) => name === UNDO).length,
  edits: server.requests.filter((name) => name === AUTHOR_EDITS).length });
const UNCHANGED = { text: "Secondxy", undos: 0, edits: 1 };
const UNDONE = { text: "Second", undos: 1, edits: 1 };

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
    await press("[data-project-menu]");
    await expect.poll(() => element(".menu")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => element(".menu")).toBeNull();
  }],
  ["the control of 导出稿件 after its close", async () => {
    await press("[data-export-entry]");
    await expect.poll(() => element("dialog:modal")).not.toBeNull();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => element("dialog:modal")).toBeNull();
  }],
];
it.each(PLACES)("starts one Author Undo from %s, and the browser changes no text", async (
  _name, place, prepare) => {
  const workspace = await typed(prepare);
  await place(workspace);
  const trees = () => workspace.server.requests.filter((name) => name === TREE).length;
  const read = trees();
  await undo();
  await expect.poll(() => seen(workspace)).toEqual(UNDONE);
  await settle();
  expect([seen(workspace), trees()]).toEqual([UNDONE, read]);
});

it("starts one Author Undo after 拒绝 from the page body, and shows the sentence of the answer", async () => {
  const workspace = await typed((server) => { suggestion(server); server.undoAnswer = barrier; });
  await press("[data-proposal-reject]");
  await expect.poll(() => element("[data-proposal-reject]")).toBeNull();
  await expect.poll(() => workspace.shown().editable).toBe(true);
  expect(focused()).toBe(document.body);
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe(BARRIER);
  await settle();
  expect(seen(workspace)).toEqual({ ...UNCHANGED, undos: 1 });
});

it("starts one Author Undo after a Chapter switch by the tree", async () => {
  const workspace = await typed((server) => { server.undoAnswer = barrier; });
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.shown().title, workspace.shown().editable]).toEqual(["Chapter B", true]);
  focused().blur();
  await undo();
  await expect.poll(() => workspace.shown().alert).toBe(BARRIER);
  await settle();
  expect(seen(workspace)).toEqual({ text: "Beta", undos: 1, edits: 1 });
});

// The author can edit during a Run, so the key acts as in the editor.
it("starts one Author Undo while a Run is in progress", async () => {
  const workspace = await typed((server) => { server.acceptRuns = true; server.admitRuns = true; });
  await press('textarea[name="assistant-message"]');
  await userEvent.keyboard("Help.{Enter}");
  await expect.poll(() => workspace.server.run?.status).toBe("claimed");
  await expect.poll(() => workspace.shown().editable).toBe(true);
  focused().blur();
  await undo();
  await expect.poll(() => seen(workspace)).toEqual(UNDONE);
  await settle();
  expect([seen(workspace), workspace.server.run?.status]).toEqual([UNDONE, "claimed"]);
});

const SETTINGS: Place = async () => {
  await press("[data-project-settings-link]");
  await expect.poll(() => element<HTMLTextAreaElement>("[data-project-instruction]")?.value).toBe("Old rule.");
};
const FIELDS: [string, Place][] = [
  ["the assistant input", () => press('textarea[name="assistant-message"]')],
  ["the search field", () => press("[data-search-toggle]")],
  ["the name field of a Chapter", () => openRow(`[data-chapter-menu="${CHAPTER_B}"]`, "rename")],
  ["the name field of the Project", () => openRow("[data-project-menu]", "rename")],
  ["the name field of a new Volume", () => openRow("[data-add-chapter]", "volume")],
  ["the field of 项目设置", async (workspace) => {
    await SETTINGS(workspace);
    element("[data-project-instruction]").focus();
  }],
  ["the text field of a memory entry", async (workspace) => {
    await SETTINGS(workspace);
    await press('[data-settings-item="memory"]');
    await press("[data-memory-edit]");
    await expect.poll(() => element("[data-memory-edit-text]")).not.toBeNull();
    element("[data-memory-edit-text]").focus();
  }],
];
const value = () => (focused() as HTMLInputElement | HTMLTextAreaElement).value;

it.each(FIELDS)("keeps the focus and changes nothing in %s with no step of its own", async (_name, open) => {
  const workspace = await typed();
  await open(workspace);
  const field = focused();
  expect(field.matches("input, textarea")).toBe(true);
  const commands = () => workspace.server.requests.filter((name) => !name.startsWith("GET")).length;
  const [before, sent] = [value(), commands()];
  await undo();
  await settle();
  expect([focused() === field, value(), seen(workspace), commands()]).toEqual([true, before, UNCHANGED, sent]);
});

it.each(FIELDS)("undoes and redoes the text of %s", async (_name, open) => {
  const workspace = await typed();
  await open(workspace);
  const [field, before] = [focused(), value()];
  await userEvent.keyboard("{End}mno");
  const after = value();
  expect(after).not.toBe(before);
  await undo();
  expect(value()).not.toBe(after);
  await redo();
  expect([value(), focused() === field]).toEqual([after, true]);
  await settle();
  expect(seen(workspace)).toEqual(UNCHANGED);
});

it("does not change the assistant input by ⌘Z and ⌘⇧Z on the page body", async () => {
  const workspace = await typed();
  const input = element<HTMLTextAreaElement>('textarea[name="assistant-message"]');
  await userEvent.click(input);
  await userEvent.keyboard("mno");
  focused().blur();
  await undo();
  await expect.poll(() => seen(workspace)).toEqual(UNDONE);
  expect(input.value).toBe("mno");
  await userEvent.click(input);
  await undo();
  const undone = input.value;
  expect(undone).not.toBe("mno");
  focused().blur();
  await redo();
  await settle();
  expect([input.value, seen(workspace)]).toEqual([undone, UNDONE]);
});

const STATES: [string, Place, ((server: Server) => void)?][] = [
  ["a menu is open", async () => {
    await press("[data-project-menu]");
    await expect.poll(() => element(".menu")).not.toBeNull();
  }],
  ["a card is open", async () => {
    await press("[data-export-entry]");
    await expect.poll(() => element("dialog:modal")).not.toBeNull();
    focused().blur();
  }],
  ["接受 runs", async () => {
    await press("[data-proposal-accept]");
  }, (server) => { suggestion(server); server.routes.set(ACCEPT, () => new Promise<Response>(() => {})); }],
  ["拒绝 runs", async () => {
    await press("[data-proposal-reject]");
  }, (server) => { suggestion(server); server.routes.set(REJECT, () => new Promise<Response>(() => {})); }],
  ["a Chapter arrives", async ({ server, button, shown }) => {
    server.hold(SWITCH);
    await userEvent.click(button(CHAPTER_B));
    await expect.poll(() => [server.isHeld(SWITCH), shown().title]).toEqual([true, "Chapter B"]);
    focused().blur();
  }],
  // The editor of the earlier Chapter stays editable during the switch of a search result.
  ["the switch of a search result runs", async ({ server, shown }) => {
    await press("[data-search-toggle]");
    await userEvent.keyboard("Beta");
    server.hold(SWITCH);
    await press("[data-search-match]");
    await expect.poll(() => server.isHeld(SWITCH)).toBe(true);
    expect(shown()).toMatchObject({ title: "Chapter A", editable: true });
    focused().blur();
  }],
  ["a rename of a Chapter is in flight", async ({ server }) => {
    server.hold(RENAME_B);
    await openRow(`[data-chapter-menu="${CHAPTER_B}"]`, "rename");
    await userEvent.keyboard("{End}!{Enter}");
    await expect.poll(() => server.isHeld(RENAME_B)).toBe(true);
    focused().blur();
  }],
];
it.each(STATES)("starts no Author Undo while %s", async (_name, enter, prepare) => {
  const workspace = await typed(prepare);
  await enter(workspace);
  const before = workspace.shown().body;
  await undo();
  await settle();
  expect(workspace.shown().body).toBe(before);
  expect(seen(workspace)).toMatchObject({ undos: 0, edits: 1 });
  // A held command ends before the test does, so that the next test gets a closed journal.
  const held = [SWITCH, RENAME_B].filter((name) => workspace.server.isHeld(name));
  for (const name of held) workspace.server.release(name);
  if (held.length > 0) {
    const title = held.includes(SWITCH) ? "Chapter B" : "Chapter A";
    await expect.poll(() => [workspace.shown().title, workspace.shown().editable, "arriving" in workspace.ready()])
      .toEqual([title, true, false]);
    await expect.poll(workspace.saveState).toBe("saved");
  }
});

it("starts no Author Undo in 需要处理", async () => {
  const workspace = await typed();
  workspace.server.editRefusal = "target_mismatch";
  await userEvent.keyboard("w");
  await expect.poll(workspace.saveState).toBe("needs_attention");
  focused().blur();
  await undo();
  await settle();
  expect(seen(workspace)).toEqual({ text: "Secondxyw", undos: 0, edits: 2 });
});

it("starts no second Author Undo while one runs", async () => {
  const workspace = await typed();
  focused().blur();
  workspace.server.hold(UNDO);
  await undo();
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
  await undo();
  workspace.server.release(UNDO);
  await expect.poll(() => seen(workspace)).toEqual(UNDONE);
  await settle();
  expect(seen(workspace)).toEqual(UNDONE);
});

// The Server gives the undo of a command of the tree a commit and no Revision of a Chapter.
it.each([
  ["the left pane", pageBody],
  ["the manuscript", () => applyTrustedInput({ operation: "click_block_end", block: 1 })],
] satisfies [string, Place][])("shows the earlier title in the tree after the Author Undo of a rename from %s", async (
  _name, place) => {
  const workspace = await typed((server) => {
    const { authoritative_revision: _none, ...effect } = undoFixture.effect;
    server.undoAnswer = { ...undoFixture, project: { ...undoFixture.project,
      open: { kind: "current_chapter", current_chapter_id: CHAPTER } }, effect };
  });
  await openRow(`[data-chapter-menu="${CHAPTER_B}"]`, "rename");
  await userEvent.keyboard("{End}!{Enter}");
  await expect.poll(() => workspace.server.texts[CHAPTER_B]!.title).toBe("Chapter B!");
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).toContain("Chapter B!");
  await settle();
  workspace.server.texts[CHAPTER_B] = { ...workspace.server.texts[CHAPTER_B]!, title: "Chapter B" };
  await place(workspace);
  await undo();
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).not.toContain("!");
  expect(seen(workspace)).toEqual({ ...UNCHANGED, undos: 1 });
});
