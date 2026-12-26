import { expect, it } from "vitest";

import { applyTrustedInput } from "../support/browser-command-client.ts";
import { focusManuscriptEnd } from "../support/manuscript-surface.ts";
import "../support/short-poll.ts";
import { AUTHOR_EDITS, CHALLENGE, CHAPTER_B, SWITCH, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER, requestResult } from "./scenario.ts";

// Issue 2628: a save of the page is one request, and the Server issues its Challenge to itself (ADR 0160). The harness
// refuses a nonce on a save and on the read of its outcome.
useArrivalWorkspace();

type Workspace = Awaited<ReturnType<typeof openWorkspace>>;
type Row = Record<string, unknown>;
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
const store = async (workspace: Workspace, name: string) => await requestResult(workspace.workspace().database
  .transaction(name, "readonly").objectStore(name).getAll()) as Row[];
const outcomeReads = ({ server }: Workspace) => server.requests.filter((name) => name.includes("/author-edit-outcomes/")).length;
/** The page saves "Basea" with one effect, and the sends had `keys` keys. */
async function savesOnce(workspace: Workspace, keys = 1) {
  await expect.poll(() => page(workspace), { timeout: 10_000 }).toEqual(["Basea", true, "saved"]);
  const { server } = workspace;
  expect([server.texts[CHAPTER]!.body, server.editRequests.length, new Set(server.saveKeys).size, rows()]).toEqual(["Basea", 1, keys, []]);
}

it("saves with one request, and asks for the Challenge of a Chapter switch as before", async () => {
  const workspace = await open();
  const { server } = workspace;
  const commands = (from: number) => server.requests.slice(from).filter((name) => !name.startsWith("GET"));
  const before = server.requests.length;
  await type(workspace, "a");
  await savesOnce(workspace);
  expect(commands(before)).toEqual([AUTHOR_EDITS]);
  const saved = server.requests.length;
  workspace.button(CHAPTER_B).click();
  await expect.poll(() => commands(saved)).toEqual([CHALLENGE, SWITCH]);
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
    expect([await store(workspace, "transport_capsules"), await store(workspace, "transport_attempts"), outcomeReads(workspace)])
      .toEqual([[], [], 0]);
    server.saveAnswer = undefined;
    await workspace.reload(true);
    await savesOnce(workspace);
    expect([server.saveKeys.length, outcomeReads(workspace)]).toEqual([2, 0]);
  });

const UNKNOWN: [string, () => Response][] = [
  ...([[500, "internal"], [503, "author_edit_store_unavailable"]] as const)
    .map(([status, code]): [string, () => Response] => [`${status} ${code}`, problem(status, code)]),
  ...[404, 413, 422].map((status): [string, () => Response] => [`${status} of a proxy`, proxy(status)])];
it.each(UNKNOWN)("reads the outcome after HTTP %s for the first send, and the text stays in the editor", async (_name, answer) => {
  const workspace = await open();
  const { server } = workspace;
  server.saveAnswer = answer;
  await type(workspace, "a");
  await expect.poll(() => server.saveKeys.length, { timeout: 5_000 }).toBeGreaterThan(2);
  expect([...page(workspace), rows(), outcomeReads(workspace) > 1]).toEqual(["Basea", true, "saving", [], true]);
  server.saveAnswer = undefined;
  await savesOnce(workspace);
});

/** The first save does not arrive, and the page read its outcome. */
async function losesFirst(workspace: Workspace) {
  workspace.server.refuse.add(AUTHOR_EDITS);
  await type(workspace, "a");
  await expect.poll(() => outcomeReads(workspace)).toBeGreaterThan(0);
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

// The Server gives these answers for a key with a Challenge row, and the Query then has its end.
it("puts the text in a new save after HTTP 422 challenge_invalid, when the Query gives the proof", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.outcomes = "rejected";
  server.saveAnswer = () => { server.saveAnswer = undefined; return problem(422, "challenge_invalid")(); };
  await type(workspace, "a");
  await savesOnce(workspace, 2);
  expect([outcomeReads(workspace), server.closes]).toEqual([1, []]);
});
it("stops after HTTP 409 author_command_admission_expired, when the Query asks for a reconfirmation", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.outcomes = "reconfirmation";
  server.saveAnswer = problem(409, "author_command_admission_expired");
  await type(workspace, "a");
  await expect.poll(() => [...page(workspace), rows()]).toEqual(["Basea", false, "needs_attention", ["Basea"]]);
  expect([server.saveKeys.length, outcomeReads(workspace), server.closes]).toEqual([1, 1, []]);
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

it.each(["first", "later", "first, from a proxy,"])("waits for Retry-After at HTTP 429 for the %s send, and sends the same save again", async (send) => {
  const workspace = await open();
  const { server } = workspace;
  if (send === "later") await losesFirst(workspace);
  const headers = { "retry-after": "7" };
  server.saveAnswer = send.includes("proxy") ? proxy(429, headers) : problem(429, "challenge_rate_limited", headers);
  server.refuse.delete(AUTHOR_EDITS);
  if (send !== "later") await type(workspace, "a");
  await expect.poll(() => workspace.waits.length).toBe(1);
  expect([...page(workspace), (await store(workspace, "transport_capsules")).length]).toEqual(["Basea", true, "saving", send === "first" ? 0 : 1]);
  // During the wait, the page sends nothing more for a first send.
  if (send !== "later") expect([server.saveKeys.length, outcomeReads(workspace)]).toEqual([1, 0]);
  server.saveAnswer = undefined;
  workspace.waits[0]!();
  await savesOnce(workspace);
});

it("sends a save that an earlier page sent with a nonce again with its key and no nonce", async () => {
  const workspace = await open();
  const { server } = workspace;
  server.refuse.add(AUTHOR_EDITS);
  server.outcomes = "challenge_issued";
  await type(workspace, "a");
  await expect.poll(() => outcomeReads(workspace)).toBeGreaterThan(0);
  const [capsule] = await store(workspace, "transport_capsules");
  await requestResult(workspace.workspace().database.transaction("transport_capsules", "readwrite").objectStore("transport_capsules")
    .put({ ...capsule, challenge_expires_at: "2026-09-12T00:00:00.000Z", exact_client_controlled_headers: {
      ...capsule!.exact_client_controlled_headers as object, "X-StoryOS-Anti-Forgery": "a".repeat(64) } }));
  server.refuse.delete(AUTHOR_EDITS);
  await workspace.reload(true);
  await savesOnce(workspace);
  expect(workspace.workspace().database.version).toBe(6);
});
