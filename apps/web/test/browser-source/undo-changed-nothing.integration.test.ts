import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, CHALLENGE, CHAPTER_B, P, SESSION_READ, UNDO, openWorkspace, useArrivalWorkspace,
} from "./chapter-arrival-harness.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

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
const conflicted = (reason: string) => () => jsonResponse({ ...undoFixture, receipt: { ...receipt, result: "conflicted" },
  effect: { kind: "conflicted", reason, current_author_undo_frontier_sequence: null } });
const problem = (status: number, code: string) => () =>
  jsonResponse({ schema_id: "storyos.problem.v1", code, message: "No." }, status);
const lost = () => { throw new TypeError("Failed to fetch"); };
const proxy = () => new Response("Bad request", { status: 400 });
/** The Server gives these answers to the Undo requests, the last one also to each later request. */
const answers = (...list: (() => Response)[]) => (server: Server) => {
  let at = 0;
  server.routes.set(UNDO, () => list[Math.min(at++, list.length - 1)]!());
};
/** Chapter A has the saved letter `x`. The next Undo gets the end `prepare`. */
async function withLetter(prepare: (server: Server) => void) {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  await caretAtEnd();
  await userEvent.keyboard("x");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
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

// The Server can give the Editor Session a new base Snapshot at the same Revision.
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
  await press();
  await expect.poll(() => page(workspace)).toMatchObject({ body: "Basex", editable: true, alert: UNCHANGED, save: "saving" });
  await userEvent.keyboard("y");
  await expect.poll(() => page(workspace)).toMatchObject({ body: "Basexy", editable: true, alert: undefined });
  expect([sent(workspace, UNDO), workspace.failure()]).toEqual([0, ""]);
  // The page asks before it unloads while a letter is not in the Journal.
  await expect.poll(() => window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(true);
  await workspace.reload();
  await expect.poll(() => page(workspace)).toMatchObject({ body: "Basexy", save: "saving" });
});

const STOPS: Record<string, (server: Server) => void> = {
  "an answer that is lost two times": answers(lost),
  "a 503": answers(problem(503, "project_store_unavailable")),
  "a refusal that is not of StoryOS": answers(proxy),
  "a lost answer, and then a refusal of StoryOS": answers(lost, problem(404, "resource_unavailable")),
  "an effect that the page does not know": answers(() => jsonResponse({ ...undoFixture, effect: { kind: "later" } })),
  "an applied Undo with no read after it": (server) => {
    answers(() => {
      server.refuse.add(SESSION_READ);
      return jsonResponse({ ...undoFixture, project: { ...undoFixture.project,
        open: { kind: "current_chapter", current_chapter_id: CHAPTER } } });
    })(server);
  },
};
it.each(Object.keys(STOPS))("stays stopped after an Undo whose result is not known: %s", async (name) => {
  const workspace = await withLetter(STOPS[name]!);
  await press();
  await expect.poll(() => page(workspace)).toEqual({ body: "Basex", editable: false, alert: undefined, save: "needs_attention",
    footer: "需要处理" });
});

// The page is on an earlier base: another tab saved a later Revision, or the base of this Editor Session moved.
it.each(["the Undo gets a conflict", "the Editor Session has a later Revision"])(
  "catches up with a later Revision, and keeps the sentence: %s", async (when) => {
    const later = (server: Server) => {
      server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, revision: "018f0000-0000-7001-8000-000000256211", body: "Later",
        blocks: [{ manuscript_block_id: BLOCK, text: "Later" }] };
      server.moveSnapshot();
    };
    const workspace = await withLetter((server) => {
      if (when === "the Undo gets a conflict") {
        answers(() => { later(server); return conflicted("wrong_target_head")(); })(server);
      } else later(server);
    });
    await press();
    await expect.poll(() => page(workspace))
      .toEqual({ body: "Later", editable: true, alert: UNCHANGED, save: "saved", footer: "" });
    expect(sent(workspace, UNDO)).toBe(when === "the Undo gets a conflict" ? 1 : 0);
    await caretAtEnd();
    await userEvent.keyboard("y");
    await expect.poll(() => [workspace.server.texts[CHAPTER]!.body, workspace.saveState(), workspace.shown().alert])
      .toEqual(["Latery", "saved", undefined]);
  });

// The base stays an earlier one until the next save finds it, as with no Undo (ADR 0107).
it("catches up at the next save after an Undo that changed nothing, and keeps the letter of the author", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; server.sessionBases = true; });
  const { server } = workspace;
  await caretAtEnd();
  await userEvent.keyboard("x");
  await expect.poll(() => [sent(workspace, AUTHOR_EDITS), workspace.saveState()]).toEqual([1, "saved"]);
  server.refuse.add(CHALLENGE);
  await press();
  await expect.poll(() => workspace.shown().alert).toBe(UNCHANGED);
  server.refuse.clear();
  server.editElsewhere(CHAPTER);
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER]!.body, page(workspace)]).toEqual(["Basexy",
    { body: "Basexy", editable: true, alert: undefined, save: "saved", footer: "" }]);
});

// Row 7.
it.each(["the manuscript", "the page body"])("takes back no earlier action for ⌘Z in %s while a rename is in flight", async (place) => {
  const workspace = await withLetter((server) => { server.undoEdits = true; server.hold(RENAME_B); });
  await userEvent.click(workspace.root.querySelector(`[data-chapter-menu="${CHAPTER_B}"]`)!);
  await userEvent.click(workspace.root.querySelector('[data-menu-row="rename"]')!);
  await userEvent.keyboard("{End}!{Enter}");
  await expect.poll(() => workspace.server.isHeld(RENAME_B)).toBe(true);
  const reads = sent(workspace, SESSION_READ);
  if (place === "the manuscript") await caretAtEnd();
  await press();
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  expect([sent(workspace, SESSION_READ), sent(workspace, UNDO)]).toEqual([reads, 0]);
  workspace.server.release(RENAME_B);
  await expect.poll(() => workspace.button(CHAPTER_B).textContent).toContain("Chapter B!");
  expect(workspace.shown().body).toBe("Basex");
  // The key works again after the command.
  await caretAtEnd();
  await expect.poll(async () => { await press(); return workspace.shown().body; }).toBe("Base");
});

// Row 10: the Undo of a Chapter switch opens the earlier Chapter.
it("keeps the Chapter on the page and takes no input from the answer of the Undo of a switch until the reopen", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; server.undo = true; });
  const { server } = workspace;
  await userEvent.click(workspace.button(CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, workspace.ready().editable, "arriving" in workspace.ready()])
    .toEqual(["Chapter B", true, false]);
  await caretAtEnd();
  server.undoAnswer = () => {
    server.moveTo(CHAPTER);
    server.moveSnapshot();
    const { authoritative_revision: _none, ...effect } = undoFixture.effect;
    return { ...undoFixture, effect, receipt: { ...undoFixture.receipt, authoritative_revision_ids: [] },
      project: { ...undoFixture.project, open: { kind: "current_chapter", current_chapter_id: CHAPTER } } };
  };
  server.hold(`GET ${P}`);
  await press();
  await expect.poll(() => server.isHeld(`GET ${P}`)).toBe(true);
  await userEvent.keyboard("Z");
  const { title, body, editable } = workspace.shown();
  expect({ title, body, editable }).toEqual({ title: "Chapter B", body: "Beta", editable: false });
  server.release(`GET ${P}`);
  await expect.poll(() => { const now = workspace.shown(); return [now.title, now.body, now.editable]; })
    .toEqual(["Chapter A", "Base", true]);
  await caretAtEnd();
  await userEvent.keyboard("y");
  await expect.poll(() => [server.texts[CHAPTER]!.body, workspace.saveState()]).toEqual(["Basey", "saved"]);
  expect(server.texts[CHAPTER_B]!.body).toBe("Beta");
});
