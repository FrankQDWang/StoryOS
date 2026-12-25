import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { createChallengeAdmissionWait } from "../../src/challenge-admission-wait.ts";
import { rebuildPendingProjection } from "../../src/local-edit-journal.ts";
import { undoOwnedLatestAuthorAction } from "../../src/undo-latest-author-action.ts";
import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import { ACTIVITY, AUTHOR_EDITS, CHALLENGE, CHAPTER_B, CHAPTER_C, P, SESSION_READ, SWITCH, UNDO, journalFaults, openWorkspace,
  useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2562: an Author Undo that changed nothing at the Server shows a sentence, and the editor takes input. After an
// Undo whose result is not known, the editor stays stopped.

useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Server = Workspace["server"];
const UNCHANGED = "这次没有撤销，请稍后再试。";
const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;

const sent = ({ server }: Workspace, name: string) => server.requests.filter((item) => item === name).length;
const press = () => userEvent.keyboard("{Meta>}z{/Meta}");
const caretAtEnd = () => applyTrustedInput({ operation: "click_block_end", block: 0 });
const page = (workspace: Workspace) => { const { body, editable, alert } = workspace.shown();
  return { body, editable, alert, save: workspace.saveState(), footer: workspace.footer() }; };

/** An Undo with no effect: its Receipt has no Author Action and no Revision. */
const receipt = { ...undoFixture.receipt, author_action_sequence: null, authoritative_commit_ids: [],
  authoritative_revision_ids: [] };
const conflicted = (reason: "frontier_mismatch" | "wrong_target_head") => () => jsonResponse({ ...undoFixture,
  receipt: { ...receipt, result: "conflicted" }, effect: { kind: "conflicted", reason,
    ...(reason === "frontier_mismatch" ? { current_author_undo_frontier_sequence: "7" } : {}) } });
const problem = (status: number, code: string) => () =>
  jsonResponse({ schema_id: "storyos.problem.v1", code, message: "No." }, status);
const lost = () => { throw new TypeError("Failed to fetch"); };
const proxy = (status: number, body: string) => () => new Response(body, { status });
/** The Undo of a text, while the Current Chapter of the Project is `current`. */
const inProject = (current: string) => ({ ...undoFixture.project,
  open: { kind: "current_chapter", current_chapter_id: current } });
/** As the Server gives it, the Undo of a command of the tree has a commit and no Revision. */
const ofTree = (current: string) => {
  const { authoritative_revision: _none, ...effect } = undoFixture.effect;
  return { ...undoFixture, effect, project: inProject(current),
    receipt: { ...undoFixture.receipt, authoritative_revision_ids: [] } };
};
/** The Server gives these answers to the Undo requests, the last one also to each later request. */
const answers = (...list: (() => Response)[]) => (server: Server) => {
  let at = 0;
  server.routes.set(UNDO, () => list[Math.min(at++, list.length - 1)]!());
};
/** The page loads again: its history is empty then, so the Undo key gives an Author Undo of the saved text (#2577). */
async function again(workspace: Workspace) {
  await workspace.reload();
  await expect.poll(() => workspace.shown().editable).toBe(true);
  await caretAtEnd();
}
/** Chapter A has the letter `x`, saved before the load of the page. The next Undo gets the end `prepare`. */
async function withLetter(prepare: (server: Server) => void) {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await caretAtEnd();
  await userEvent.keyboard("x");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  await again(workspace);
  prepare(workspace.server);
  return workspace;
}

const NOTHING: Record<string, (server: Server) => void> = {
  "a first read with no network": (server) => { server.refuse.add(SESSION_READ); },
  "a Command Challenge with no network": (server) => { server.refuse.add(CHALLENGE); },
  "a Command Challenge with no network after a rate limit": (server) => { server.limited = true; },
  "a conflict of the Author Undo Frontier": answers(conflicted("frontier_mismatch")),
  "a refusal of StoryOS": answers(problem(404, "resource_unavailable")),
  "a refused Command Challenge": answers(problem(422, "challenge_invalid")),
  "a conflict at the repeat after a lost answer": answers(lost, conflicted("frontier_mismatch")),
};
it.each(Object.keys(NOTHING))("takes input after an Undo that changed nothing: %s", async (name) => {
  const workspace = await withLetter(NOTHING[name]!);
  const { server } = workspace;
  await press();
  if (name.endsWith("rate limit")) {
    await expect.poll(() => workspace.waits.length).toBe(1);
    server.refuse.add(CHALLENGE);
    workspace.waits[0]!();
  }
  await expect.poll(() => page(workspace)).toEqual({ body: "Basex", editable: true, alert: UNCHANGED, save: "saved", footer: "" });
  expect(workspace.failure()).toBe("");
  // The next letter saves, and the sentence goes with it. A reload has the text of the Server.
  server.refuse.clear();
  await userEvent.keyboard("y");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState(), server.texts[CHAPTER]!.body])
    .toEqual([2, "saved", "Basexy"]);
  expect(page(workspace)).toEqual({ body: "Basexy", editable: true, alert: undefined, save: "saved", footer: "" });
  // The next Undo works.
  server.undoEdits = true;
  await press();
  await expect.poll(() => [page(workspace).body, server.texts[CHAPTER]!.body]).toEqual(["Basex", "Basex"]);
  await workspace.reload();
  await expect.poll(() => page(workspace)).toEqual({ body: "Basex", editable: true, alert: undefined, save: "saved", footer: "" });
});

it("takes the sentence away at the next Undo", async () => {
  const workspace = await withLetter(answers(conflicted("frontier_mismatch")));
  await press();
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  workspace.server.undoEdits = true;
  await press();
  await expect.poll(() => page(workspace)).toEqual({ body: "Base", editable: true, alert: undefined, save: "saved", footer: "" });
});

// Each append to the Local Edit Journal compares its base with the base of the open Editor Session.
it("takes input after an Undo that changed nothing on a new base Snapshot of the same Revision", async () => {
  const workspace = await withLetter(answers(conflicted("frontier_mismatch")));
  workspace.server.moveSnapshot();
  await press();
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  await userEvent.keyboard("y");
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Basexy", "saved"]);
  expect(page(workspace)).toMatchObject({ body: "Basexy", editable: true, alert: undefined });
});

// The save goes on as with no Undo: it asks for its outcome again, and later input follows it.
it("takes input after an Undo that waits for a save with no known result", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; server.refuse.add(AUTHOR_EDITS); });
  await caretAtEnd();
  await userEvent.keyboard("x");
  await expect.poll(() => sent(workspace, AUTHOR_EDITS)).toBe(1);
  await again(workspace);
  await press();
  await expect.poll(() => page(workspace)).toMatchObject({ body: "Basex", editable: true, alert: UNCHANGED, save: "saving" });
  const asked = () => workspace.server.requests.filter((name) => name.includes("/author-edit-outcomes/")).length;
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

const STOPS: Record<string, (server: Server) => void> = {
  "an answer that is lost two times": answers(lost),
  "a 503": answers(problem(503, "project_store_unavailable")),
  "a refusal with no problem": answers(proxy(400, "Bad request")),
  "a refusal with a code that is not of StoryOS": answers(proxy(408, '{"code":"timeout"}')),
  "an answer with no effect": answers(proxy(200, '{"status":"ok"}')),
  "a lost answer, and then a refusal of StoryOS": answers(lost, problem(404, "resource_unavailable")),
  "an effect that the page does not know": answers(() => jsonResponse({ ...undoFixture, effect: { kind: "later" } })),
  "an applied Undo with no read after it": (server) => {
    answers(() => {
      server.refuse.add(SESSION_READ);
      return jsonResponse({ ...undoFixture, project: inProject(CHAPTER) });
    })(server);
  },
};
it.each(Object.keys(STOPS))("stays stopped after an Undo whose result is not known: %s", async (name) => {
  const workspace = await withLetter(STOPS[name]!);
  await press();
  await expect.poll(() => page(workspace)).toEqual({ body: "Basex", editable: false, alert: undefined, save: "needs_attention",
    footer: "需要处理" });
});

// The sentence says "later", and an editor in 需要处理 has no later try.
it("shows no sentence for an Undo that waits for a save that needs attention", async () => {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, reconfirmEdits: true });
    server.hold(AUTHOR_EDITS);
  });
  await caretAtEnd();
  await userEvent.keyboard("x");
  await expect.poll(() => workspace.server.isHeld(AUTHOR_EDITS)).toBe(true);
  // The letter and its deletion leave no step in the page, so the key gives an Author Undo.
  await userEvent.keyboard("{Backspace}");
  await press();
  await expect.poll(() => workspace.footer()).toBe("正在撤销…");
  workspace.server.release(AUTHOR_EDITS);
  await expect.poll(() => page(workspace), { timeout: 10_000 })
    .toEqual({ body: "Base", editable: false, alert: undefined, save: "needs_attention", footer: "需要处理" });
  expect([workspace.failure(), sent(workspace, UNDO)]).toEqual(["Author Edit requires attention", 0]);
});
// The page can render the state of the save after the end of the Undo, so the Undo itself reads that state.
it("gives no result for an Undo after a save that needs attention, and sends nothing", async () => {
  const { workspace, close } = await openJournalAppendTestWorkspace();
  try {
    const projection = { ...await rebuildPendingProjection(workspace), save_state: "needs_attention" as const };
    const fetchImpl: typeof fetch = async () => { throw new Error("unexpected request"); };
    expect(await undoOwnedLatestAuthorAction({ workspace, projection, baseUrl: location.origin, fetchImpl,
      cryptoImpl: crypto, isCurrent: () => true, challengeAdmission: createChallengeAdmissionWait(),
      onChallengeWait: () => {} })).toBeUndefined();
  } finally {
    await close();
  }
});
it("shows no sentence when the editor stopped before the answer of an Undo that changed nothing", async () => {
  const workspace = await withLetter((server) => { server.hold(ACTIVITY); server.hold(UNDO); answers(conflicted("frontier_mismatch"))(server); });
  const { server } = workspace;
  await again(workspace);
  await expect.poll(() => server.isHeld(ACTIVITY)).toBe(true);
  await press();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  // A failed read of the Activity stops the editor.
  server.routes.set(ACTIVITY, problem(403, "request_site_refused"));
  server.release(ACTIVITY);
  const stopped = { body: "Basex", editable: false, alert: undefined, save: "needs_attention" };
  await expect.poll(() => page(workspace)).toEqual({ ...stopped, footer: "正在撤销…" });
  server.release(UNDO);
  await expect.poll(() => workspace.footer()).toBe("需要处理");
  expect(page(workspace)).toEqual({ ...stopped, footer: "需要处理" });
});

// The page is on an earlier base. In the first order, another tab saved a later Revision. In the second one, the start
// of a composition abandoned an Undo that the Server applied, so the base of the Editor Session is a later one.
it("catches up with a later Revision of another tab, and keeps the sentence", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; server.sessionBases = true; });
  const { server } = workspace;
  await caretAtEnd();
  await userEvent.keyboard("x");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  await again(workspace);
  answers(() => { server.editElsewhere(CHAPTER); return conflicted("wrong_target_head")(); })(server);
  await press();
  await expect.poll(() => page(workspace))
    .toEqual({ body: "Basex~", editable: true, alert: UNCHANGED, save: "saved", footer: "" });
  expect(sent(workspace, UNDO)).toBe(1);
  await caretAtEnd();
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER]!.body, workspace.saveState(), workspace.shown().alert])
    .toEqual(["Basex~y", "saved", undefined]);
});
it("catches up with an applied Undo that the author abandoned, and keeps the sentence", async () => {
  const workspace = await withLetter((server) => { server.undoEdits = true; server.hold(UNDO); });
  const { server } = workspace;
  await press();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  await applyImeComposition({ text: "z", replacementStart: 5, replacementEnd: 5, selectionStart: 1, selectionEnd: 1 });
  await applyImeComposition({ operation: "cancel" });
  server.release(UNDO);
  await expect.poll(() => [server.texts[CHAPTER]!.body, page(workspace).body]).toEqual(["Base", "Basex"]);
  await press();
  await expect.poll(() => page(workspace))
    .toEqual({ body: "Base", editable: true, alert: UNCHANGED, save: "saved", footer: "" });
  expect(sent(workspace, UNDO)).toBe(1);
});

// The Server moves the base of the Editor Session to another Chapter. It applies no edit of the removed Chapter, and
// the outcome of that edit needs the author. The page finds the removal only then, as with no Undo.
it("shows the sentence after another tab removed the Chapter, and the next save keeps the letter for the author", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; server.sessionBases = true; });
  const { server } = workspace;
  await caretAtEnd();
  await userEvent.keyboard("x");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  await again(workspace);
  server.deleteElsewhere(CHAPTER);
  await press();
  await expect.poll(() => page(workspace))
    .toEqual({ body: "Basex", editable: true, alert: UNCHANGED, save: "saved", footer: "" });
  await expect.poll(() => server.answered.includes(`GET ${P}/chapters/${CHAPTER}`)).toBe(true);
  expect([sent(workspace, UNDO), workspace.shown().title]).toEqual([0, "Chapter A"]);
  server.reconfirmEdits = true;
  await userEvent.keyboard("y");
  await expect.poll(() => page(workspace), { timeout: 10_000 })
    .toMatchObject({ body: "Basexy", editable: false, alert: undefined, save: "needs_attention" });
  await expect.poll(() => [...workspace.page().querySelectorAll("[data-local-recovery-text]")].map((text) => text.textContent))
    .toEqual(["Basexy"]);
});

// The base stays an earlier one until the next save finds it, as with no Undo (ADR 0107).
it("catches up at the next save after an Undo that changed nothing, and keeps the letter of the author", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; server.sessionBases = true; });
  const { server } = workspace;
  await caretAtEnd();
  await userEvent.keyboard("x");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  await again(workspace);
  server.refuse.add(CHALLENGE);
  await press();
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  server.refuse.clear();
  server.editElsewhere(CHAPTER);
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER]!.body, page(workspace)]).toEqual(["Basexy",
    { body: "Basexy", editable: true, alert: undefined, save: "saved", footer: "" }]);
});

// Row 7. After the Server applied the rename, it is the latest Author Action.
it.each(["the manuscript", "the page body"])("takes back no earlier action for ⌘Z in %s while a rename is in flight", async (place) => {
  const workspace = await withLetter((server) => { server.undoEdits = true; server.hold(RENAME_B); });
  const { server } = workspace;
  await userEvent.click(workspace.page().querySelector(`[data-chapter-menu="${CHAPTER_B}"]`)!);
  await userEvent.click(workspace.page().querySelector('[data-menu-row="rename"]')!);
  await userEvent.keyboard("{End}!{Enter}");
  await expect.poll(() => server.isHeld(RENAME_B)).toBe(true);
  const reads = sent(workspace, SESSION_READ);
  if (place === "the manuscript") await caretAtEnd();
  await press();
  const trees = () => server.answered.filter((name) => name === `GET ${P}/manuscript/tree`).length;
  const before = trees();
  server.release(RENAME_B);
  // The page reads the tree at the end of the rename.
  await expect.poll(trees).toBe(before + 1);
  expect([sent(workspace, SESSION_READ), sent(workspace, UNDO)]).toEqual([reads, 0]);
  // The key takes back the rename after it, and not the letter.
  await press();
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).toBe("Chapter B");
  expect([sent(workspace, UNDO), workspace.shown().body, server.texts[CHAPTER]!.body]).toEqual([1, "Basex", "Basex"]);
});

// Row 10: the Undo of a new Chapter opens the earlier Chapter (ADR 0152).
/** Chapter B, which the author opened from Chapter A. An Undo gives Chapter A, and the reopen after it waits. */
async function afterSwitch(prepare: (server: Server) => void = () => {}) {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undo: true });
    prepare(server);
  });
  const { server } = workspace;
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, workspace.ready().editable, "arriving" in workspace.ready()])
    .toEqual(["Chapter B", true, false]);
  await caretAtEnd();
  server.undoAnswer = () => { server.moveTo(CHAPTER); server.moveSnapshot(); return ofTree(CHAPTER); };
  server.hold(`GET ${P}`);
  return workspace;
}
const chapter = (workspace: Workspace) => { const { title, body, editable } = workspace.shown(); return { title, body, editable }; };

it("keeps the Chapter on the page and takes no input from the answer of the Undo of a new Chapter until the reopen", async () => {
  const workspace = await afterSwitch();
  const { server } = workspace;
  await press();
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  await userEvent.keyboard("Z");
  expect(chapter(workspace)).toEqual({ title: "Chapter B", body: "Beta", editable: false });
  server.release(`GET ${P}`);
  await expect.poll(() => chapter(workspace)).toEqual({ title: "Chapter A", body: "Base", editable: true });
  await caretAtEnd();
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Basey", "saved"]);
  expect(server.texts[CHAPTER_B]!.body).toBe("Beta");
});

it.each([
  { clicked: "the earlier Chapter", id: CHAPTER, switches: 1, end: { title: "Chapter A", body: "Base", editable: true } },
  { clicked: "a third Chapter", id: CHAPTER_C, switches: 2, end: { title: "Chapter C", body: "Gamma", editable: true } },
])("waits with a click on $clicked until the reopen after the Undo of a new Chapter ended", async ({ id, switches, end }) => {
  const workspace = await afterSwitch();
  const { server } = workspace;
  const sessions = sent(workspace, SESSION_READ);
  await press();
  // The Undo reads the Editor Session, and the reopen reads it again at the same time as the Project.
  await expect.poll(() => [server.isHeld(`GET ${P}`), sent(workspace, SESSION_READ)]).toEqual([true, sessions + 2]);
  const before = server.requests.length;
  const reads = sent(workspace, `GET ${P}`);
  await userEvent.click(workspace.button(id));
  await userEvent.keyboard("Z");
  expect({ requests: server.requests.slice(before), ...chapter(workspace) })
    .toEqual({ requests: [], title: "Chapter B", body: "Beta", editable: false });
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
  const workspace = await afterSwitch();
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

it("opens the earlier Chapter also when the page cannot read its Journal at the answer", async () => {
  const workspace = await afterSwitch();
  const { server } = workspace;
  const answer = server.undoAnswer as () => object;
  server.undoAnswer = () => { journalFaults.snapshotRead = true; return answer(); };
  await press();
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  journalFaults.snapshotRead = false;
  server.release(`GET ${P}`);
  await expect.poll(() => chapter(workspace)).toEqual({ title: "Chapter A", body: "Base", editable: true });
});

// Another tab sets Chapter A current before the Undo of a rename and Chapter B after it, so the reopen gives the base
// that this editor has.
it("takes input again when the reopen after the Undo keeps the editor", async () => {
  const workspace = await afterSwitch();
  const { server } = workspace;
  server.undoAnswer = () => ofTree(CHAPTER);
  const editor = workspace.editor();
  await press();
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  expect(chapter(workspace)).toEqual({ title: "Chapter B", body: "Beta", editable: false });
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
  const workspace = await afterSwitch();
  const { server } = workspace;
  server.undoAnswer = () => ofTree(CHAPTER);
  await press();
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  await userEvent.click(workspace.button(CHAPTER_C));
  server.release(`GET ${P}`);
  await expect.poll(() => ["arriving" in workspace.ready(), chapter(workspace)])
    .toEqual([false, { title: "Chapter C", body: "Gamma", editable: true }]);
});

// Another tab removes Chapter B and puts it back during an Undo, so the base of the page is of Chapter A. The answer of
// the next Undo names Chapter B, which the page shows, so no reopen follows it.
it("takes input and a click again when the Undo gives the Chapter of the page", async () => {
  const workspace = await afterSwitch();
  const { server } = workspace;
  server.undoAnswer = () => {
    server.moveTo(CHAPTER);
    server.moveSnapshot();
    return { ...undoFixture, project: inProject(CHAPTER_B) };
  };
  const undone = () => [server.answered.filter((name) => name === UNDO).length, workspace.footer()];
  await press();
  await expect.poll(undone).toEqual([1, ""]);
  // The Undo of a Withdrawal or of an edit of a candidate.
  const { authoritative_commit_id: _commit, ...effect } = ofTree(CHAPTER_B).effect;
  server.undoAnswer = () => ({ ...ofTree(CHAPTER_B), effect, proposal_revision_id: "018f0000-0000-7001-8000-000000256301" });
  await press();
  await expect.poll(undone).toEqual([2, ""]);
  await expect.poll(() => [workspace.shown().title, workspace.shown().editable]).toEqual(["Chapter B", true]);
  await userEvent.click(workspace.button(CHAPTER_C));
  await expect.poll(() => sent(workspace, SWITCH)).toBe(2);
});

// Another tab set Chapter A current after the letter. Only the Undo of a command of the tree opens another Chapter.
it("keeps its Chapter after the Undo of a letter while another tab has another Chapter open", async () => {
  const workspace = await afterSwitch();
  const { server } = workspace;
  await userEvent.keyboard("x");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  // The load of the page has the first read of the Project, and the reopen after the Undo has the next one.
  const loaded = again(workspace);
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  server.hold(`GET ${P}`);
  server.release(`GET ${P}`);
  await loaded;
  server.undoAnswer = () => {
    const text = { ...server.texts[CHAPTER_B]!, revision: undoFixture.effect.authoritative_revision.revision_id, body: "Beta" };
    server.texts[CHAPTER_B] = { ...text, blocks: text.blocks!.map((block) => ({ ...block, text: "Beta" })) };
    server.moveSnapshot();
    return { ...undoFixture, project: inProject(CHAPTER) };
  };
  await press();
  await expect.poll(() => chapter(workspace)).toEqual({ title: "Chapter B", body: "Beta", editable: true });
  await frames(5);
  expect([server.isHeld(`GET ${P}`), chapter(workspace).title]).toEqual([false, "Chapter B"]);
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
