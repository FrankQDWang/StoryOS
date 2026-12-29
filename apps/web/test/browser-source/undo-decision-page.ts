// The page of the tests of ⌘Z after a decision: Chapter A with one open Proposal, and the Undo of the Server.
import { expect, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS } from "../../src/decision-request-limit.ts";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { CHAPTER_B, CHAPTER_C, P, RETURN_C, RUN, UNDO, openWorkspace, seedRun } from "./chapter-arrival-harness.ts";
import { FIRST_PART, ONE, OTHER_PART, PROPOSAL_READ, SECOND, THIRD, TWO, cards, click, suggest, type Inspect, type Workspace }
  from "./decision-page.ts";
import { BLOCK, CHAPTER, jsonResponse } from "./scenario.ts";

export const redo = () => userEvent.keyboard("{Meta>}{Shift>}z{/Shift}{/Meta}");
export const undo = () => userEvent.keyboard("{Meta>}z{/Meta}");
export const end = (block: number) => applyTrustedInput({ operation: "click_block_end", block });
export const body = (workspace: Workspace) => workspace.shown().body;
export const serverText = (workspace: Workspace) => workspace.server.texts[CHAPTER]!.body;
export const count = ({ server }: Workspace, name: string) => server.requests.filter((item) => item === name).length;
export const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(".proposal-actions button")]
  .map((button) => [button.textContent, button.disabled]);
export const WAITING = [["接受", true], ["拒绝", true]];
export const READY = [["接受", false], ["拒绝", false]];
export const PART = [FIRST_PART.operation_id];
export const OLD = "Base\nSecond\nThird";
export const NEW = "First new.\nSecond\nThird";

export async function start(fields: object = ONE, prepare: (server: Workspace["server"]) => void = () => {}) {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, undoEdits: true });
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: OLD, blocks: [[BLOCK, "Base"], [SECOND, "Second"],
      [THIRD, "Third"]].map(([id, text]) => ({ manuscript_block_id: id!, text: text! })) };
    suggest(server, fields);
    prepare(server);
  });
  await expect.poll(() => [buttons().length > 0, buttons().every(([, disabled]) => !disabled)]).toEqual([true, true]);
  return workspace;
}
export async function accepted(workspace: Workspace, text = NEW) {
  await click("[data-proposal-accept]");
  await expect.poll(() => [cards(), body(workspace), serverText(workspace), document.querySelector("[data-accepted-text]"),
    workspace.saveState(), workspace.shown().editable]).toEqual([[], text, text, null, "saved", true]);
}
/** The page in the first frame after the key Z of `press`. */
export async function frameOfUndo<Seen>(seen: () => Seen, press = undo) {
  const frame = new Promise<Seen>((resolve) => {
    const pressed = ({ key }: KeyboardEvent) => {
      if (key.toLowerCase() !== "z") return;
      window.removeEventListener("keydown", pressed, true);
      requestAnimationFrame(() => { resolve(seen()); });
    };
    window.addEventListener("keydown", pressed, true);
  });
  await press();
  return frame;
}
/** What each frame shows until the call of the result. */
export function eachFrame(seen: () => unknown) {
  const kinds = new Set<string>();
  let watches = true;
  const watch = () => {
    if (!watches) return;
    kinds.add(JSON.stringify(seen()));
    requestAnimationFrame(watch);
  };
  watch();
  return () => {
    watches = false;
    return [...kinds].map((frame) => JSON.parse(frame) as unknown);
  };
}
export const rename = async (keys = "{ArrowRight}!") => {
  await click(`[data-chapter-menu="${CHAPTER_B}"]`);
  await click('[data-menu-row="rename"]');
  await userEvent.keyboard(`${keys}{Enter}`);
};
/** Renames Chapter B, and waits for the answer. Only an Author Undo takes this act back. */
export async function renames({ server }: Workspace) {
  await rename();
  await expect.poll(() => [server.answered.includes(RENAME_B), document.querySelector("[aria-busy]")]).toEqual([true, null]);
}
/** Makes Chapter D, and waits until its editor shows. */
export async function createsD(workspace: Workspace) {
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await userEvent.keyboard("Chapter D{Enter}");
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable, workspace.footer(),
    document.querySelector("[aria-busy]")]).toEqual(["Chapter D", false, true, "", null]);
}
/** Clicks the Chapter `title`, and waits until its own editor shows. */
export async function opens(workspace: Workspace, title: "Chapter A" | "Chapter B", editable = true) {
  await userEvent.click(workspace.button(title === "Chapter A" ? CHAPTER : CHAPTER_B));
  await expect.poll(() => [workspace.ready().title, "arriving" in workspace.ready(), workspace.shown().editable])
    .toEqual([title, false, editable]);
}
export const heldUndo = async (workspace: Workspace) => {
  await expect.poll(() => workspace.server.isHeld(UNDO)).toBe(true);
};

export const TWO_PARTS = [FIRST_PART.operation_id, OTHER_PART.operation_id];

export const P2 = "018f0000-0000-7001-8000-000000257771";
/** The list of the Chapter has the Proposal `P2` with the Operation `operation` from now on. */
export function listOther(server: Workspace["server"], operation: object) {
  server.listedProposal = P2;
  server.lists[CHAPTER] ??= "018f0000-0000-7001-8000-000000257772";
  const read = server.routes.get(PROPOSAL_READ)!;
  server.routes.set(`GET ${P}/proposals/${P2}`, async () => {
    const answer = await (await read(undefined) as Response).json() as { proposal: Inspect };
    return jsonResponse({ ...answer, proposal: { ...answer.proposal, proposal_id: P2, closure: "open",
      revision_id: server.lists[CHAPTER]!, operations: [operation] } });
  });
}
export const proposals = () => [...document.querySelectorAll(".block-proposal")].map((card) => card.getAttribute("data-proposal-id"));

/** The candidate came from a Run of this page, so an editor part takes no input until it read the Proposal. */
export const fromRun = (server: Workspace["server"]) => {
  const { outcome } = RETURN_C;
  seedRun(server, CHAPTER, [{ ...RETURN_C, chapter_id: CHAPTER, candidate_text: FIRST_PART.candidate_text,
    outcome: { ...outcome, operation_id: FIRST_PART.operation_id } }]);
  // The Run is the source of the Proposal.
  const source = "018f0000-0000-7001-8000-000000000472";
  for (const key of Object.keys(sessionStorage)) {
    sessionStorage.setItem(key, sessionStorage.getItem(key)!.replaceAll(RUN, source));
  }
  server.run = { ...server.run!, run_id: source };
};

export const UNCHANGED = "这次没有撤销，请稍后再试。";
export const RENAME_B = `PATCH ${P}/chapters/${CHAPTER_B}`;
export const SECOND_CARD = [OTHER_PART.operation_id];
export const seen = (workspace: Workspace) => [body(workspace), cards()];
export type Decision = "accept" | "reject";

export const rests = (workspace: Workspace) => expect.poll(() => [workspace.saveState(), workspace.shown().editable,
  body(workspace) === serverText(workspace)]).toEqual(["saved", true, true]);
/** The letter `text` at the end of the paragraph `block`, and its save. */
export async function letter(workspace: Workspace, text: string, block = 2) {
  await end(block);
  await userEvent.keyboard(text);
  await rests(workspace);
}
/** Two parts of one answer, with a decision on each one, and the acts `between` between them. `before` goes before the two.
 * `others` has the cards of other answers after them. */
export async function decided([first, second]: readonly [Decision, Decision], between: string | ((workspace: Workspace) => Promise<void>) = "",
  prepare?: Parameters<typeof start>[1], block = 2, before = async (_workspace: Workspace) => {},
  others: readonly string[] = []) {
  const workspace = await start({ ...TWO, bundle_policy: "independent" }, prepare);
  await before(workspace);
  await click(`[data-proposal-${first}]`);
  await expect.poll(cards).toEqual(SECOND_CARD);
  await rests(workspace);
  if (typeof between !== "string") await between(workspace);
  else if (between !== "") await letter(workspace, between, block);
  await expect.poll(buttons).toEqual(READY);
  // `userEvent.click` finds a button by its name, and another card can have the same one.
  await applyTrustedInput({ operation: "pointer_down", selector: `[data-proposal-operation-id="${SECOND_CARD[0]}"] [data-proposal-${second}]` });
  await applyTrustedInput({ operation: "pointer_up" });
  await expect.poll(cards).toEqual(others);
  await rests(workspace);
  return workspace;
}
/** Presses ⌘Z `presses` times, with the first Author Undo held at the Server. */
export async function pressed(workspace: Workspace, presses: number) {
  workspace.server.hold(UNDO);
  await undo();
  await heldUndo(workspace);
  for (let press = 1; press < presses; press += 1) await undo();
}
/** Lets the held Author Undo go, and waits until the next one is there. */
export async function nextUndo(workspace: Workspace) {
  const before = count(workspace, UNDO);
  workspace.server.hold(UNDO);
  workspace.server.release(UNDO);
  await expect.poll(() => [count(workspace, UNDO), workspace.server.isHeld(UNDO)]).toEqual([before + 1, true]);
}
export const page = (workspace: Workspace) => [...seen(workspace), serverText(workspace), workspace.saveState(), workspace.shown().editable,
  workspace.footer(), workspace.shown().alert];
export const RESTS = (text: string, open: readonly string[]) => [text, open, text, "saved", true, "", undefined];
export const answers = ({ server }: Workspace, names: readonly string[]) => server.answered.filter((name) => names.includes(name));

export const deletesC = async () => {
  await click(`[data-chapter-menu="${CHAPTER_C}"]`);
  await click('[data-menu-row="delete"]');
  await click("[data-confirm-delete-chapter]");
};
export const REMOVE = `DELETE ${P}/chapters/${CHAPTER_C}`;
/** The first Undo of a 拒绝 gives no card back. */
export const noCardOnce = (server: Workspace["server"]) => {
  let first = true;
  Object.defineProperty(server, "reserved", { configurable: true, get: () => {
    const now = first;
    first = false;
    return now;
  } });
};

/**
 * Presses ⌘Z with `press`, and holds its first request, whose answer is lost at the call of the result. The next request
 * gets an answer. With `applied`, the Server did the Undo at the press.
 */
export async function losesFirst({ server }: Workspace, applied: boolean, press: () => Promise<unknown> = undo) {
  if (applied) {
    server.lostUndo = 1;
    server.holdAnswer(UNDO);
  } else {
    server.refuse.add(UNDO);
    server.hold(UNDO);
  }
  await press();
  await expect.poll(() => server.isHeld(UNDO)).toBe(true);
  return async () => {
    server.hold(UNDO);
    server.release(UNDO);
    await expect.poll(() => [server.undoKeys.length, server.isHeld(UNDO)]).toEqual([2, true]);
    server.refuse.delete(UNDO);
    server.release(UNDO);
  };
}

/** The limits of the requests are short. Each other timer of the page keeps its time. */
export const shortLimits = () => {
  const timeout = window.setTimeout.bind(window);
  const spy = vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, ms?: number) =>
    timeout(run, ms === DECISION_SEND_LIMIT_MS ? 100 : ms === DECISION_RETRY_LIMIT_MS ? 150 : ms)) as typeof window.setTimeout);
  onTestFinished(() => { spy.mockRestore(); });
};
