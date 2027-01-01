import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { applyImeComposition, applyTrustedInput } from "../support/browser-command-client.ts";
import "../support/short-poll.ts";
import { messageField, send, sendMessage, view } from "./assistant-workspace.ts";
import { AUTHOR_EDITS, CHAPTER_B, CHAPTER_C, P, RUN, RUN_START, VOLUME, asksToStay, openWorkspace } from "./chapter-arrival-harness.ts";
import { ONE, ROUTES, click, element, open as openDecision, useDecisionPage, type Server, type Workspace } from "./decision-page.ts";
import { frames } from "./frames.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2634: what the page tells while no save works (docs/design/ui-standards.md, "Manuscript" and "Conversation").
useDecisionPage();

const KEPT = "暂时保存不了，新写的内容留在这个浏览器里，恢复后会自动保存。";
const WAITS = "正文还没保存好，保存后会自动发出。";
const PROCESSING = "正在思考…";

/** The waits of 5 s and of 30 s go only with `passes`. Each other timer of the page keeps its time. */
let clock = 0;
let waits: { due: number; run: () => void }[] = [];
const passes = (milliseconds: number) => {
  clock += milliseconds;
  const due = waits.filter((wait) => wait.due <= clock);
  waits = waits.filter((wait) => wait.due > clock);
  for (const wait of due) wait.run();
  return frames(2);
};
beforeEach(() => {
  [clock, waits] = [0, []];
  const [start, stop] = [window.setTimeout.bind(window), window.clearTimeout.bind(window)];
  const own = new Map<number, (typeof waits)[number]>();
  vi.spyOn(window, "setTimeout").mockImplementation(((run: () => void, ms?: number, ...given: unknown[]) => {
    if (ms !== 5_000 && ms !== 30_000) return start(run, ms, ...given);
    const wait = { due: clock + ms, run };
    waits.push(wait);
    const timer = 1_000_000_000 + own.size;
    own.set(timer, wait);
    return timer;
  }) as typeof window.setTimeout);
  vi.spyOn(window, "clearTimeout").mockImplementation((timer) => {
    const wait = own.get(timer as number);
    if (wait === undefined) stop(timer);
    else waits = waits.filter((each) => each !== wait);
  });
});
afterEach(() => { vi.restoreAllMocks(); });

const all = (server: Server) => { Object.assign(server, { acceptEdits: true, sessionBases: true, assistance: true, acceptRuns: true, admitRuns: true }); };
const open = () => openWorkspace(all);
/** No save gets an answer from now on. */
const noSaves = ({ server }: Workspace) => { server.refuse.add(AUTHOR_EDITS); };
const savesAgain = ({ server }: Workspace) => {
  server.refuse.delete(AUTHOR_EDITS);
  window.dispatchEvent(new Event("online"));
};
const line = () => view().querySelector<HTMLElement>("[data-assistant-run-status]");
const shimmers = () => line()?.querySelector(".work-text") != null;
const runs = ({ server }: Workspace) => server.requests.filter((name) => name === RUN_START).length;
/** Each text that `read` gives from now on, one time for each change. */
const texts = (read: () => string | null | undefined) => {
  const seen = [read()];
  const watch = new MutationObserver(() => { if (read() !== seen.at(-1)) seen.push(read()); });
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  return { seen, end: () => { watch.disconnect(); } };
};

/** The workspace with a Conversation of one complete turn. */
const completed = async () => {
  const sent = await sendMessage({ runIds: [RUN, "018f0000-0000-7001-8000-000000263401"] });
  const decision = "018f0000-0000-7001-8000-000000263402";
  sent.give({ status: "completed", results: [{ kind: "answer", decision_id: decision, text: "可以。" }],
    decision: { kind: "advisory", decision_id: decision, selected: true, text: "可以。", continuation: { kind: "absent" } } });
  await expect.poll(() => element('[data-answer-actions] [aria-label="重新生成"]')).not.toBeNull();
  return sent;
};

it("tells after 30 s with no save that the text is in this browser, also during input, ⌘S, and a composition, until a save", async () => {
  const workspace = await open();
  noSaves(workspace);
  await workspace.typeAtEnd("a");
  await expect.poll(asksToStay).toBe(false);
  const steps = [workspace.footer()];
  for (const time of [5_000, 24_999, 1]) {
    await passes(time);
    steps.push(workspace.footer());
  }
  const during = texts(workspace.footer);
  await workspace.typeAtEnd("b");
  await userEvent.keyboard("{ControlOrMeta>}s{/ControlOrMeta}");
  await frames(3);
  await applyImeComposition({ text: "zhong", selectionStart: 5, selectionEnd: 5 });
  await frames(3);
  await applyTrustedInput({ operation: "insert_text", text: "中" });
  await expect.poll(() => workspace.shown().body).toBe("Baseab中");
  await expect.poll(asksToStay).toBe(false);
  await passes(60_000);
  during.end();
  savesAgain(workspace);
  await expect.poll(workspace.saveState).toBe("saved");

  expect({ steps, during: during.seen, body: workspace.server.texts[CHAPTER]!.body, sentence: document.body.textContent.includes(KEPT) })
    .toEqual({ steps: ["", "保存中", "保存中", KEPT], during: [KEPT], body: "Baseab中", sentence: false });
});

it("shows only 保存中 for a decision with no text that waits for its answer, and the message after it shows 正在思考…", async () => {
  const workspace = await openDecision(ONE, all);
  workspace.server.hold(ROUTES.reject);
  await click("[data-proposal-reject]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.reject)).toBe(true);
  await send("为什么？");
  await passes(5_000);
  const steps = [[workspace.footer(), line()?.textContent, shimmers()]];
  await passes(60_000);
  steps.push([workspace.footer(), line()?.textContent, shimmers()]);

  expect([steps, runs(workspace)]).toEqual([[["保存中", PROCESSING, true], ["保存中", PROCESSING, true]], 0]);
  workspace.server.release(ROUTES.reject);
  await expect.poll(() => runs(workspace)).toBe(1);
});

it("tells at once that a message waits for the save when the text already waits for 5 s, also behind a decision", async () => {
  const workspace = await openDecision(ONE, all);
  workspace.server.hold(ROUTES.reject);
  await click("[data-proposal-reject]");
  await expect.poll(() => workspace.server.isHeld(ROUTES.reject)).toBe(true);
  await workspace.typeAtEnd("a");
  await passes(5_000);
  await send("为什么？");
  await expect.poll(() => line()?.textContent).toBe(WAITS);
  const seen = texts(() => line()?.textContent);
  await frames(3);
  seen.end();
  const before = runs(workspace);
  workspace.server.release(ROUTES.reject);
  await expect.poll(() => runs(workspace)).toBe(1);

  expect([seen.seen, before, workspace.server.texts[CHAPTER]!.body]).toEqual([[WAITS], 0, "Base\nSecond\nThirda"]);
});

it("shows 需要处理, and not the sentence, when the browser does not take the text", async () => {
  const workspace = await open();
  noSaves(workspace);
  const { put } = IDBObjectStore.prototype;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...values) {
    const request = put.apply(this, values);
    this.transaction.abort();
    return request;
  });
  await workspace.typeAtEnd("a");
  await expect.poll(workspace.saveState).toBe("needs_attention");
  await passes(60_000);

  expect(workspace.footer()).toBe("需要处理");
});

it("tells after 5 s that a message waits for the save, and sends it with no press after the save", async () => {
  const workspace = await open();
  noSaves(workspace);
  await workspace.typeAtEnd("a");
  await send("为什么？");
  const steps = [[line()?.textContent, shimmers()]];
  await passes(4_999);
  steps.push([line()?.textContent, shimmers()]);
  const place = line()!.getBoundingClientRect();
  await passes(1);
  steps.push([line()?.textContent, shimmers()]);
  const { x, y } = line()!.getBoundingClientRect();
  const { fontSize, color } = getComputedStyle(line()!);
  const muted = getComputedStyle(document.querySelector(".editor-status")!).color;
  const before = runs(workspace);
  workspace.server.hold(RUN_START);
  savesAgain(workspace);
  await expect.poll(() => workspace.server.isHeld(RUN_START)).toBe(true);
  steps.push([line()?.textContent, shimmers()]);

  expect({ steps, place: [x, y], look: [fontSize, color], before, body: workspace.server.texts[CHAPTER]!.body, field: messageField().value })
    .toEqual({ steps: [[PROCESSING, true], [PROCESSING, true], [WAITS, false], [PROCESSING, true]], place: [place.x, place.y],
      look: ["12px", muted], before: 0, body: "Basea", field: "" });
  workspace.server.release(RUN_START);
  await expect.poll(() => workspace.server.watch.open).toBe(1);
});

it("tells the same for a 重新生成 that waits for the save, and sends it with no press after the save", async () => {
  const { workspace } = await completed();
  noSaves(workspace);
  await workspace.typeAtEnd("a");
  await click('[data-answer-actions] [aria-label="重新生成"]');
  await expect.poll(() => line()?.textContent).toBe(PROCESSING);
  await passes(5_000);
  const during = [line()?.textContent, shimmers(), runs(workspace)];
  savesAgain(workspace);
  await expect.poll(() => runs(workspace)).toBe(2);
  await expect.poll(() => line()?.textContent).toBe(PROCESSING);

  expect([during, workspace.server.texts[CHAPTER]!.body]).toEqual([[WAITS, false, 1], "Basea"]);
});

it.each(["a Project with Chapters", "a Project with no Chapter"])("tells after 30 s that the letters of a new Chapter are in this browser: %s", async (project) => {
  const create = `POST ${P}/volumes/${VOLUME}/chapters`;
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, sessionBases: true, deleteChapter: true });
    if (project === "a Project with Chapters") return;
    for (const id of [CHAPTER, CHAPTER_B]) Reflect.deleteProperty(server.texts, id);
    server.moveTo(CHAPTER_C);
  });
  if (project === "a Project with no Chapter") {
    for (const row of [`[data-chapter-menu="${CHAPTER_C}"]`, '[data-menu-row="delete"]', "[data-confirm-delete-chapter]"]) await click(row);
    await expect.poll(() => element(".no-chapter-line")).not.toBeNull();
    await expect.poll(() => element("[aria-busy]")).toBeNull();
  }
  workspace.server.hold(create);
  await click("[data-add-chapter]");
  await click('[data-chapter-placement="append"]');
  await expect.poll(() => element("form[data-create-chapter] input")).not.toBeNull();
  await userEvent.keyboard("New{Enter}");
  await expect.poll(() => workspace.shown().title).toBe("New");
  await userEvent.keyboard("ab");
  await expect.poll(() => [workspace.saveState(), asksToStay()]).toEqual(["saving", false]);
  await passes(29_999);
  const steps = [workspace.footer()];
  await passes(1);
  steps.push(workspace.footer());
  workspace.server.release(create);
  await expect.poll(workspace.saveState, { timeout: 5_000 }).toBe("saved");

  expect([steps, workspace.footer()]).toEqual([["保存中", KEPT], ""]);
});

it.each(["the first message of a Project", "the first message after 新对话"])("gives %s that waits for the save back at 新对话, and sends nothing after the save", async (name) => {
  const isFirst = name === "the first message of a Project";
  const workspace = isFirst ? await open() : (await completed()).workspace;
  if (!isFirst) await click("[data-assistant-new-conversation]");
  const before = runs(workspace);
  noSaves(workspace);
  await workspace.typeAtEnd("a");
  await send("为什么？");
  await passes(5_000);
  await click("[data-assistant-new-conversation]");
  await expect.poll(() => [messageField().value, line()]).toEqual(["为什么？", null]);
  savesAgain(workspace);
  await expect.poll(workspace.saveState).toBe("saved");
  await frames(3);

  expect([messageField().value, runs(workspace)]).toEqual(["为什么？", before]);
});
