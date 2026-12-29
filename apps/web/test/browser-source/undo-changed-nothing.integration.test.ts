import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { ACTIVITY, AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, SESSION_READ, SWITCH, UNDO, openWorkspace, refusedSave,
  useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";
import { createsD, rename, renames } from "./undo-decision-page.ts";

// Issue 2562: an Author Undo that changed nothing at the Server shows a sentence, and the editor takes input. After an
// answer that the page does not know, the editor stays stopped.

useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
const UNCHANGED = "这次没有撤销，请稍后再试。";
const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;

const sent = ({ server }: Workspace, name: string) => server.requests.filter((item) => item === name).length;
const press = () => userEvent.keyboard("{Meta>}z{/Meta}");
const caretAtEnd = () => applyTrustedInput({ operation: "click_block_end", block: 0 });
const page = (workspace: Workspace) => { const { body, editable, alert } = workspace.shown();
  return { body, editable, alert, save: workspace.saveState(), footer: workspace.footer(), title: workspace.button(CHAPTER_B).textContent }; };

/** An Undo with no effect: its Receipt has no Author Action and no Revision. */
const receipt = { ...undoFixture.receipt, author_action_sequence: null, authoritative_commit_ids: [],
  authoritative_revision_ids: [] };
/** Another tab has a later act. The Undo of a command of the tree has no other conflict. */
const conflicted = () => jsonResponse({ ...undoFixture, receipt: { ...receipt, result: "conflicted" },
  effect: { kind: "conflicted", reason: "frontier_mismatch", current_author_undo_frontier_sequence: "7" } });
const problem = (status: number, code: string) => () =>
  jsonResponse({ schema_id: "storyos.problem.v1", code, message: "No." }, status);
const lost = () => { throw new TypeError("Failed to fetch"); };
const proxy = (status: number, body: string) => () => new Response(body, { status });
/** The Server gives these answers to the Undo requests, the last one also to each later request. */
const answers = (...list: (() => Response)[]) => (server: Server) => {
  let at = 0;
  server.routes.set(UNDO, () => list[Math.min(at++, list.length - 1)]!());
};
/** Chapter B has a new title, which only an Author Undo takes back. The next Undo gets the end `prepare`. */
async function withRename(prepare: (server: Server) => void, options: Partial<Server> = {}) {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true, ...options }); });
  await renames(workspace);
  await caretAtEnd();
  workspace.server.undoEdits = false;
  prepare(workspace.server);
  return workspace;
}
/** The page after the letters `body` with the new title. */
const RESTS = { body: "Base", editable: true, alert: undefined, save: "saved", footer: "", title: "Chapter B!" };

const NOTHING: Record<string, (server: Server) => void> = {
  "a conflict of the Author Undo Frontier": answers(conflicted),
  "a refusal of StoryOS": answers(problem(404, "resource_unavailable")),
  "a refused key": answers(problem(422, "command_not_applied")),
  "a conflict at the repeat after a lost answer": answers(lost, conflicted),
  "a refused key at the repeat after a lost answer": answers(lost, problem(422, "command_not_applied")),
};
it.each(Object.keys(NOTHING))("takes input after an Undo that changed nothing: %s", async (name) => {
  const workspace = await withRename(NOTHING[name]!);
  const { server } = workspace;
  await press();
  await expect.poll(() => page(workspace)).toEqual({ ...RESTS, alert: UNCHANGED });
  expect(workspace.failure()).toBe("");
  // The next letter saves, and the sentence goes with it.
  await userEvent.keyboard("y");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState(), server.texts[CHAPTER]!.body])
    .toEqual([1, "saved", "Basey"]);
  expect(page(workspace)).toEqual({ ...RESTS, body: "Basey" });
  // The next Undo works.
  await press();
  await expect.poll(() => [page(workspace), server.texts[CHAPTER]!.body]).toEqual([RESTS, "Base"]);
});

it("takes the sentence away at the next Undo", async () => {
  const workspace = await withRename(answers(problem(404, "resource_unavailable")));
  await press();
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  workspace.server.undoEdits = true;
  await press();
  await expect.poll(() => page(workspace)).toEqual({ ...RESTS, title: "Chapter B" });
});

// Each append to the Local Edit Journal compares its base with the base of the open Editor Session.
it("takes input after an Undo that changed nothing on a new base Snapshot of the same Revision", async () => {
  const workspace = await withRename(answers(conflicted));
  workspace.server.moveSnapshot();
  await press();
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  await userEvent.keyboard("y");
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Basey", "saved"]);
  expect(page(workspace)).toMatchObject({ body: "Basey", editable: true, alert: undefined });
});

// The save goes on as with no Undo: it goes again with its key, and later input follows it. The page loaded again, so the
// letter has no step, and the save of it goes before the Undo of the rename.
it("takes input after an Undo that waits for a save with no known result", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true }).refuse.add(AUTHOR_EDITS); });
  await caretAtEnd();
  await userEvent.keyboard("x");
  await expect.poll(() => sent(workspace, AUTHOR_EDITS)).toBe(1);
  await workspace.reload();
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await renames(workspace);
  await caretAtEnd();
  await press();
  await expect.poll(() => page(workspace)).toMatchObject({ body: "Basex", editable: true, alert: UNCHANGED, save: "saving" });
  const asked = () => sent(workspace, AUTHOR_EDITS);
  const before = asked();
  await userEvent.keyboard("y");
  await expect.poll(() => page(workspace)).toMatchObject({ body: "Basexy", editable: true, alert: undefined });
  await expect.poll(asked, { timeout: 10_000 }).toBeGreaterThan(before);
  expect([sent(workspace, UNDO), workspace.failure()]).toEqual([0, ""]);
  // The page asks before it unloads while a letter is not in the Journal.
  await expect.poll(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  await workspace.reload();
  await expect.poll(() => page(workspace)).toMatchObject({ body: "Basexy", save: "saving" });
});

const UNKNOWN: Record<string, (server: Server) => void> = {
  "an answer with no effect": answers(proxy(200, '{"status":"ok"}')),
  // Each later request of the key gets a refusal too, so no answer tells what the lost one did.
  "a lost answer, and then a refusal of StoryOS": answers(lost, problem(404, "resource_unavailable")),
  "a lost answer, and then a binding conflict": answers(lost, problem(409, "idempotency_binding_conflict")),
};
it.each(Object.keys(UNKNOWN))("tells that the Undo changed nothing when only the Author Undo Frontier can tell it: %s", async (name) => {
  const workspace = await withRename(UNKNOWN[name]!);
  await press();
  await expect.poll(() => page(workspace)).toEqual({ ...RESTS, alert: UNCHANGED });
});
it.each([
  ["barrier", "无法继续撤销：更早的操作不能撤销。"], ["no_frontier", "没有可以撤销的操作。"], ["source_unavailable", "无法撤销：这个操作的记录已不可用。"],
])("shows the reason when the Server cannot take the act back: %s", async (reason, alert) => {
  const workspace = await withRename(answers(() => jsonResponse({ ...undoFixture, receipt: { ...receipt, result: "refused" },
    effect: { kind: "unavailable", reason } })));
  await press();
  await expect.poll(() => page(workspace)).toEqual({ ...RESTS, alert });
  // The Server takes nothing back past it.
  await press();
  await expect.poll(() => page(workspace)).toEqual(RESTS);
  expect(sent(workspace, UNDO)).toBe(1);
});
it("stops after an Undo with an effect that the page does not know", async () => {
  const workspace = await withRename(answers(() => jsonResponse({ ...undoFixture, effect: { kind: "later" } })));
  await press();
  await expect.poll(() => page(workspace)).toEqual({ ...RESTS, editable: false, save: "needs_attention", footer: "需要处理" });
});

// The sentence says "later", and an editor in 需要处理 has no later try.
it("shows no sentence for an Undo that waits for a save that needs attention", async () => {
  const workspace = await withRename((server) => {
    server.saveAnswer = refusedSave;
    server.hold(AUTHOR_EDITS);
  });
  await userEvent.keyboard("y");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  // The letter and its deletion leave no step in the page, so the key gives an Author Undo.
  await userEvent.keyboard("{Backspace}");
  await press();
  await expect.poll(() => page(workspace).title).toBe("Chapter B");
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => page(workspace), { timeout: 10_000 })
    .toEqual({ ...RESTS, editable: false, save: "needs_attention", footer: "需要处理" });
  expect([workspace.failure(), sent(workspace, UNDO)]).toEqual(["Author Edit requires attention", 0]);
});
it("shows no sentence when the editor stopped before the answer of an Undo that changed nothing", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true }).hold(ACTIVITY); });
  const { server } = workspace;
  await renames(workspace);
  server.undoEdits = false;
  server.hold(UNDO);
  answers(conflicted)(server);
  await expect.poll(() => server.isHeld(ACTIVITY)).toBe(true);
  await caretAtEnd();
  await press();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  // A failed read of the Activity stops the editor.
  server.routes.set(ACTIVITY, problem(403, "request_site_refused"));
  server.release(ACTIVITY);
  const stopped = { ...RESTS, editable: false, save: "needs_attention", footer: "需要处理" };
  await expect.poll(() => page(workspace)).toEqual({ ...stopped, title: "Chapter B" });
  server.release(UNDO);
  await expect.poll(() => page(workspace)).toEqual(stopped);
});

// The page is on an earlier base, because another tab saved a later Revision.
it("catches up with a later Revision of another tab, and keeps the sentence", async () => {
  const workspace = await withRename((server) => {
    answers(() => { server.editElsewhere(CHAPTER); return conflicted(); })(server);
  }, { sessionBases: true });
  const { server } = workspace;
  await press();
  await expect.poll(() => page(workspace)).toEqual({ ...RESTS, body: "Base~", alert: UNCHANGED });
  expect(sent(workspace, UNDO)).toBe(1);
  await caretAtEnd();
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER]!.body, workspace.saveState(), workspace.shown().alert])
    .toEqual(["Base~y", "saved", undefined]);
});

// The Server moves the base of the Editor Session to another Chapter. It applies no edit of the removed Chapter.
// The page finds the removal only then, as with no Undo.
it("shows the sentence after another tab removed the Chapter, and the next save keeps the letter for the author", async () => {
  const workspace = await withRename((server) => {
    server.deleteElsewhere(CHAPTER);
    answers(conflicted)(server);
  }, { sessionBases: true });
  const { server } = workspace;
  await press();
  await expect.poll(() => page(workspace)).toEqual({ ...RESTS, alert: UNCHANGED });
  await expect.poll(() => server.answered.includes(`GET ${P}/chapters/${CHAPTER}`)).toBe(true);
  expect([sent(workspace, UNDO), workspace.shown().title]).toEqual([1, "Chapter A"]);
  await userEvent.keyboard("y");
  await expect.poll(() => [workspace.shown().title, page(workspace)], { timeout: 10_000 }).toEqual(["Chapter B!",
    { ...RESTS, body: "Beta" }]);
  await expect.poll(() => [...workspace.page().querySelectorAll("[data-local-recovery-text]")].map((text) => text.textContent))
    .toEqual(["Basey"]);
});

// The base stays an earlier one until the next save finds it, as with no Undo (ADR 0107).
it("catches up at the next save after an Undo that changed nothing, and keeps the letter of the author", async () => {
  const workspace = await withRename(answers(problem(404, "resource_unavailable")), { sessionBases: true });
  const { server } = workspace;
  await press();
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  server.editElsewhere(CHAPTER);
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER]!.body, page(workspace)]).toEqual(["Base~y", { ...RESTS, body: "Base~y" }]);
});

// Row 7. After the Server applied the rename, it is the latest Author Action.
it.each(["the manuscript", "the page body"])("takes the rename back, and no earlier action, for ⌘Z in %s while it is in flight", async (place) => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true }).hold(RENAME_B); });
  const { server } = workspace;
  await workspace.typeAtEnd("x");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  await userEvent.click(workspace.page().querySelector(`[data-chapter-menu="${CHAPTER_B}"]`)!);
  await userEvent.click(workspace.page().querySelector('[data-menu-row="rename"]')!);
  await userEvent.keyboard("{ArrowRight}!{Enter}");
  await expect.poll(() => server.isHeld(RENAME_B)).toBe(true);
  const reads = sent(workspace, SESSION_READ);
  if (place === "the manuscript") await caretAtEnd();
  await press();
  expect([sent(workspace, SESSION_READ), sent(workspace, UNDO), workspace.footer(), workspace.button(CHAPTER_B).textContent])
    .toEqual([reads, 0, "", "Chapter B"]);
  server.release(RENAME_B);
  await expect.poll(() => [sent(workspace, UNDO), workspace.saveState()]).toEqual([1, "saved"]);
  expect([workspace.button(CHAPTER_B).textContent, workspace.shown().body, server.texts[CHAPTER]!.body]).toEqual(["Chapter B", "Basex", "Basex"]);
});

// Row 10: the Undo of a new Chapter opens the earlier Chapter.
/** The new Chapter D, which opened from Chapter A. An Undo gives Chapter A, and the reopen after it waits. */
async function afterCreate(before: () => Promise<unknown> = async () => {}) {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true, undo: true });
  });
  const { server } = workspace;
  await before();
  await createsD(workspace);
  await caretAtEnd();
  server.hold(`GET ${P}`);
  return workspace;
}
const D = ({ server }: Workspace) => server.created[0]!;
const chapter = (workspace: Workspace) => { const { title, body, editable } = workspace.shown(); return { title, body, editable }; };

it("keeps the Chapter on the page and takes no input from the answer of the Undo of a new Chapter until the reopen", async () => {
  const workspace = await afterCreate();
  const { server } = workspace;
  await press();
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  await userEvent.keyboard("Z");
  expect(chapter(workspace)).toEqual({ title: "Chapter D", body: "", editable: false });
  server.release(`GET ${P}`);
  await expect.poll(() => chapter(workspace)).toEqual({ title: "Chapter A", body: "Base", editable: true });
  await caretAtEnd();
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Basey", "saved"]);
});

it.each([
  { clicked: "the earlier Chapter", id: CHAPTER, switches: 1, end: { title: "Chapter A", body: "Base", editable: true } },
  { clicked: "a third Chapter", id: CHAPTER_C, switches: 2, end: { title: "Chapter C", body: "Gamma", editable: true } },
])("waits with a click on $clicked until the reopen after the Undo of a new Chapter ended", async ({ id, switches, end }) => {
  const workspace = await afterCreate();
  const { server } = workspace;
  const sessions = sent(workspace, SESSION_READ);
  await press();
  // The reopen reads the Editor Session at the same time as the Project.
  await expect.poll(() => [server.isHeld(`GET ${P}`), sent(workspace, SESSION_READ)]).toEqual([true, sessions + 1]);
  const before = server.requests.length;
  const reads = sent(workspace, `GET ${P}`);
  await userEvent.click(workspace.button(id));
  await userEvent.keyboard("Z");
  expect({ requests: server.requests.slice(before), ...chapter(workspace) })
    .toEqual({ requests: [], title: "Chapter D", body: "", editable: false });
  server.release(`GET ${P}`);
  await expect.poll(() => ["arriving" in workspace.ready(), chapter(workspace)]).toEqual([false, end]);
  // The Undo has one reopen, and the switch to a third Chapter has its own after it.
  expect([sent(workspace, SWITCH), sent(workspace, `GET ${P}`)]).toEqual([switches, reads + switches - 1]);
  await caretAtEnd();
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[id]!.body, workspace.saveState()]).toEqual([`${end.body}y`, "saved"]);
  expect(workspace.failure()).toBe("");
});

it("sends nothing for a click that waited when the reopen after the Undo of a new Chapter fails", async () => {
  const workspace = await afterCreate();
  const { server } = workspace;
  await press();
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  await userEvent.click(workspace.button(CHAPTER_C));
  server.refuse.add(`GET ${P}`);
  server.release(`GET ${P}`);
  // The failure screen takes the place of the workspace.
  await expect.poll(() => workspace.root.querySelector("[data-manuscript-editor]")).toBeNull();
  const requests = server.requests.length;
  await expect.poll(() => server.answered.filter((name) => name === SWITCH).length).toBe(1);
  await new Promise((resolve) => { setTimeout(resolve, 200); });
  expect(server.requests.slice(requests)).toEqual([]);
});

/** Chapter A went away, and Chapter B opened in its place. The Undo of the delete opens Chapter A, and the reopen after it waits. */
async function afterDelete() {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true, deleteChapter: true, sessionBases: true }); });
  await userEvent.click(workspace.page().querySelector(`[data-chapter-menu="${CHAPTER}"]`)!);
  await userEvent.click(workspace.page().querySelector('[data-menu-row="delete"]')!);
  await userEvent.click(workspace.page().querySelector("[data-confirm-delete-chapter]")!);
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), chapter(workspace), workspace.footer(),
    workspace.page().querySelector("[aria-busy]")]).toEqual(["Chapter B", false, { title: "Chapter B", body: "Beta", editable: true }, "", null]);
  await caretAtEnd();
  return workspace;
}

/** Another tab opens Chapter B again after the Undo, so the reopen gives the base that this editor has. */
async function reopensB() {
  const workspace = await afterDelete();
  const { server } = workspace;
  server.hold(`GET ${P}`);
  await press();
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  expect(chapter(workspace)).toEqual({ title: "Chapter B", body: "Beta", editable: false });
  server.moveTo(CHAPTER_B);
  return workspace;
}

it("takes input again when the reopen after the Undo keeps the editor", async () => {
  const workspace = await reopensB();
  const { server } = workspace;
  const editor = workspace.editor();
  server.release(`GET ${P}`);
  await expect.poll(() => chapter(workspace)).toEqual({ title: "Chapter B", body: "Beta", editable: true });
  expect(workspace.editor()).toBe(editor);
  await caretAtEnd();
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER_B]!.body, workspace.saveState()]).toEqual(["Betay", "saved"]);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => ["arriving" in workspace.ready(), chapter(workspace)])
    .toEqual([false, { title: "Chapter A", body: "Base", editable: true }]);
});

it("runs a click that waited when the reopen after the Undo keeps the editor", async () => {
  const workspace = await reopensB();
  await userEvent.click(workspace.button(CHAPTER_C));
  workspace.server.release(`GET ${P}`);
  await expect.poll(() => ["arriving" in workspace.ready(), chapter(workspace)])
    .toEqual([false, { title: "Chapter C", body: "Gamma", editable: true }]);
});

// The Server gives the deleted Chapter back, and keeps the Chapter that the author opened since. So no reopen follows.
it("takes input and a click again when the Undo gives the Chapter of the page", async () => {
  const workspace = await afterDelete();
  const { server } = workspace;
  await userEvent.click(workspace.button(CHAPTER_C));
  await expect.poll(() => ["arriving" in workspace.ready(), chapter(workspace)])
    .toEqual([false, { title: "Chapter C", body: "Gamma", editable: true }]);
  await caretAtEnd();
  await press();
  await expect.poll(() => [server.answered.filter((name) => name === UNDO).length, workspace.footer(), chapter(workspace),
    workspace.button(CHAPTER)?.textContent]).toEqual([1, "", { title: "Chapter C", body: "Gamma", editable: true }, "Chapter A"]);
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER_C]!.body, workspace.saveState()]).toEqual(["Gammay", "saved"]);
  await userEvent.click(workspace.button(CHAPTER));
  await expect.poll(() => ["arriving" in workspace.ready(), chapter(workspace)])
    .toEqual([false, { title: "Chapter A", body: "Base", editable: true }]);
});

it("takes the earlier rename back after another tab took the later one back", async () => {
  const workspace = await openWorkspace((server) => { Object.assign(server, { acceptEdits: true, undoEdits: true }); });
  for (const _rename of ["first", "second"]) await renames(workspace);
  const title = () => workspace.server.texts[CHAPTER_B]!.title;
  await expect.poll(title).toBe("Chapter B!!");
  workspace.server.undoElsewhere();
  await press();
  await expect.poll(() => [workspace.shown().alert, workspace.footer(), title()]).toEqual([UNCHANGED, "", "Chapter B!"]);
  await press();
  await expect.poll(() => [workspace.shown().alert, workspace.footer(), title()]).toEqual([undefined, "", "Chapter B"]);
});

it("does nothing and reads nothing at ⌘Z in a Project that the author did not touch", async () => {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true });
    server.refuse.add(SESSION_READ);
  });
  await caretAtEnd();
  const before = [...workspace.server.requests];
  const footers = new Set<string>();
  const watch = new MutationObserver(() => { footers.add(workspace.footer() ?? ""); });
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  await press();
  await press();
  await userEvent.keyboard("x");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  watch.disconnect();
  expect([page(workspace).body, page(workspace).alert, sent(workspace, SESSION_READ), sent(workspace, UNDO)])
    .toEqual(["Basex", undefined, before.filter((item) => item === SESSION_READ).length, 0]);
  expect([...footers].filter((text) => text.includes("撤销"))).toEqual([]);
  // The first act of the author goes back as before.
  await press();
  await expect.poll(() => workspace.shown().body).toBe("Base");
});
