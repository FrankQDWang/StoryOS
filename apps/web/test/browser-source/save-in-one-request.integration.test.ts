import { expect, it } from "vitest";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHAPTER_B, SWITCH, openWorkspace, saveTries, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { frames } from "./frames.ts";
import { CHAPTER, jsonResponse } from "./scenario.ts";

// Issue 2628: a save of the page is one request, and the Server issues its Challenge to itself (ADR 0160). The harness
// refuses a nonce on a save and on the read of its outcome.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Answer = { receipt: { command_digest: { value_hex_lowercase: string } }; project_scope: { project_id: string } };
const open = () => openWorkspace((server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
const type = async (workspace: Workspace, text: string) => {
  focusManuscriptEnd(workspace.editor(), window);
  await applyTrustedInput({ operation: "insert_text", text });
};
const page = ({ shown, saveState }: Workspace) => [shown().body, shown().editable, saveState()];
const rows = () => [...document.querySelectorAll("[data-local-recovery-text]")].map((row) => row.textContent);
const problem = (status: number, code: string, headers = {}) => () => new Response(JSON.stringify({ schema_id: "storyos.problem.v1",
  code, message: code }), { status, headers: { "content-type": "application/json", ...headers } });
/** An answer that is no problem of StoryOS, as a proxy on the way gives it. */
const proxy = (status: number, headers = {}) => () => new Response("<html>", { status, headers: { "content-type": "text/html", ...headers } });
/** The page saves "Basea" with one effect, and the sends had `keys` keys. */
async function savesOnce(workspace: Workspace, keys = 1) {
  await expect.poll(() => page(workspace), { timeout: 10_000 }).toEqual(["Basea", true, "saved"]);
  const { server } = workspace;
  expect([server.texts[CHAPTER]!.body, server.editRequests.length, new Set(server.saveKeys).size, rows()]).toEqual(["Basea", 1, keys, []]);
}

it("saves with one request, and switches the Chapter with one request", async () => {
  const workspace = await open();
  const { server } = workspace;
  const commands = (from: number) => server.requests.slice(from).filter((name) => !name.startsWith("GET"));
  const before = server.requests.length;
  await type(workspace, "a");
  await savesOnce(workspace);
  expect(commands(before)).toEqual([AUTHOR_EDITS]);
  const saved = server.requests.length;
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => commands(saved)).toEqual([SWITCH]);
});

// The Server gives these answers before it issues the Challenge, so the one copy of the save changed nothing.
it.each([[400, "invalid_request"], [401, "authentication_required"], [403, "request_site_refused"], [404, "resource_unavailable"],
  [409, "upgrade_required"], [413, "payload_too_large"], [415, "unsupported_content_type"], [422, "invalid_request_shape"],
  [422, "command_target_refused"]] as const)(
  "stops at HTTP %s %s for the first send, and the next load sends the save as a new one", async (status, code) => {
    const workspace = await open();
    const { server } = workspace;
    server.saveAnswer = problem(status, code);
    await type(workspace, "a");
    await expect.poll(() => page(workspace)).toEqual(["Basea", false, "needs_attention"]);
    server.saveAnswer = undefined;
    await workspace.reload(true);
    await savesOnce(workspace);
    expect(server.saveKeys.length).toBe(2);
  });

const UNKNOWN: [string, () => Response][] = [
  ...([[500, "internal"], [503, "author_edit_store_unavailable"]] as const)
    .map(([status, code]): [string, () => Response] => [`${status} ${code}`, problem(status, code)]),
  ...[404, 413, 422].map((status): [string, () => Response] => [`${status} of a proxy`, proxy(status)])];
it.each(UNKNOWN)("tries again after HTTP %s for the first send, and the text stays in the editor", async (_name, answer) => {
  const workspace = await open();
  const { server } = workspace;
  server.saveAnswer = answer;
  await type(workspace, "a");
  await expect.poll(() => server.saveKeys.length, { timeout: 5_000 }).toBeGreaterThan(2);
  expect([...page(workspace), rows()]).toEqual(["Basea", true, "saving", []]);
  server.saveAnswer = undefined;
  await savesOnce(workspace);
});

/** The first save does not arrive, and the page tries one more time. */
async function losesFirst(workspace: Workspace) {
  workspace.server.refuse.add(AUTHOR_EDITS);
  await type(workspace, "a");
  await expect.poll(() => saveTries(workspace.server)).toBeGreaterThan(1);
}

it.each(UNKNOWN)(
  "sends the same save again after HTTP %s for a later send", async (_name, answer) => {
    const workspace = await open();
    const { server } = workspace;
    await losesFirst(workspace);
    server.saveAnswer = answer;
    server.refuse.delete(AUTHOR_EDITS);
    await expect.poll(() => server.saveKeys.length, { timeout: 5_000 }).toBeGreaterThan(2);
    expect([...page(workspace), rows()]).toEqual(["Basea", true, "saving", []]);
    server.saveAnswer = undefined;
    await savesOnce(workspace);
    expect(server.closes).toEqual([]);
  });

// These answers tell nothing about an earlier copy of the save that is still on its way, and no Challenge ends the group.
it.each([[400, "invalid_request"], [404, "resource_unavailable"], [422, "invalid_request_shape"], [422, "command_target_refused"]] as const)(
  "closes the key after HTTP %s %s for a later send, and then stops as for the first send", async (status, code) => {
    const workspace = await open();
    const { server } = workspace;
    await losesFirst(workspace);
    server.saveAnswer = problem(status, code);
    server.refuse.delete(AUTHOR_EDITS);
    await expect.poll(() => page(workspace), { timeout: 10_000 }).toEqual(["Basea", false, "needs_attention"]);
    expect([server.closes.map(({ key }) => key), rows()]).toEqual([server.saveKeys.slice(0, 1), []]);
    server.saveAnswer = undefined;
    await workspace.reload(true);
    await savesOnce(workspace, 2);
  });

// ADR 0163: this refusal keeps no row of the key, so the outcome stays 404. The close ends the save.
it.each(["first", "later"])("closes the key after HTTP 409 idempotency_binding_conflict for the %s send, and the editor stops", async (send) => {
  const workspace = await open();
  const { server } = workspace;
  if (send === "later") await losesFirst(workspace);
  server.saveAnswer = problem(409, "idempotency_binding_conflict");
  server.refuse.delete(AUTHOR_EDITS);
  if (send === "first") await type(workspace, "a");
  await expect.poll(() => page(workspace), { timeout: 5_000 }).toEqual(["Basea", false, "needs_attention"]);
  expect([server.closes.map(({ key }) => key), new Set(server.saveKeys).size]).toEqual([server.saveKeys.slice(0, 1), 1]);
  server.saveAnswer = undefined;
  await workspace.reload(true);
  await savesOnce(workspace, 2);
});

// The Server gives this answer for a closed key.
it("puts the text in a new save after HTTP 422 challenge_invalid", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.outcomes = "rejected";
  server.saveAnswer = () => { server.saveAnswer = undefined; return problem(422, "challenge_invalid")(); };
  await type(workspace, "a");
  await savesOnce(workspace, 2);
});
// The page trusts only an answer for this save. The Server did it, so the next load finds it.
it.each([["another command", (answer: Answer) => { answer.receipt.command_digest.value_hex_lowercase = "0".repeat(64); }],
  ["another Project", (answer: Answer) => { answer.project_scope = { ...answer.project_scope, project_id: CHAPTER }; }],
] as const)("does not count an answer for %s as the save", async (_name, change) => {
  const workspace = await open();
  const { server } = workspace;
  const states: unknown[] = [];
  server.changeAnswer = async (answer) => {
    const changed = await answer.json() as Answer;
    change(changed);
    return jsonResponse(changed);
  };
  await type(workspace, "a");
  await expect.poll(() => server.answered.includes(AUTHOR_EDITS)).toBe(true);
  for (let frame = 0; frame < 10; frame += 1) {
    await frames(1);
    states.push(workspace.saveState());
  }
  expect([states.includes("saved"), workspace.shown().body]).toEqual([false, "Basea"]);
  server.changeAnswer = undefined;
  await workspace.reload(true);
  await savesOnce(workspace);
});

// The Server refuses a save with U+0000, and the editor would stop at each load.
it("leaves U+0000 out of a pasted text", async () => {
  const workspace = await open();
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  const clipboardData = new DataTransfer();
  clipboardData.setData("text/plain", "\u0000a\u0000");
  workspace.editor().dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
  await savesOnce(workspace);
});
