import { expect, it, onTestFinished, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { earlierJournalKey, recoveryPrefix, unsavedText } from "../../src/local-recovery-record.ts";
import "../support/short-poll.ts";
import { P, asksToStay, journalFaults, openWorkspace } from "./chapter-arrival-harness.ts";
import { ONE, RECOVERY, open as openPage, useDecisionPage } from "./decision-page.ts";
import { CHAPTER, requestResult } from "./scenario.ts";

// The browser takes no write of the input, as on a full disk (#2579).
useDecisionPage();

const TEXT = "正文修改 · 未能保存";
const rows = () => [...document.querySelectorAll("[data-local-recovery] article")].map((row) =>
  [row.querySelector("p")!.textContent, row.querySelector("[data-local-recovery-text]")!.textContent]);

it.each(["reads", "does not read"])("shows the rows after the first page of the list, also after a load, when the store %s", async (store) => {
  const workspace = await openWorkspace();
  const { partition } = workspace.workspace();
  const metadata = () => workspace.workspace().database.transaction("metadata", "readwrite").objectStore("metadata");
  const keys = Array.from({ length: 21 }, (_, index) => {
    // The rows of an earlier Session.
    const value = { ...unsavedText({ ...partition, journal_partition_id: "0-closed-tab" }, `old ${index}`), journal_submission_group_id: `group-${10 + index}` };
    metadata().put({ key: earlierJournalKey(value), value });
    return earlierJournalKey(value);
  });
  // A row with no text takes no place in the page of the list.
  const { text: _none, ...closes } = unsavedText(partition, "");
  metadata().put({ key: `${recoveryPrefix}0-a-removed-chapter`, value: { ...closes, disposition: "retained_from_removed_chapter" } });
  const list = document.querySelector.bind(document);
  const press = (name: string) => userEvent.click([...list("[data-local-recovery]")!.querySelectorAll("button")].find((item) => item.textContent === name)!);
  journalFaults.snapshotRead = store === "does not read";
  await workspace.reload(true);
  await expect.poll(() => [rows().length, workspace.shown().editable]).toEqual([20, store === "reads"]);
  await press("更多恢复内容");
  await expect.poll(rows).toEqual([[TEXT, "old 20"]]);
  await press("返回恢复内容首页");
  await expect.poll(() => rows().length).toBe(20);
  expect(list("[data-local-recovery] [role=alert]")).toBeNull();
  // With exactly one full page, there is no more.
  const database = await requestResult(indexedDB.open(workspace.journal));
  database.transaction("metadata", "readwrite").objectStore("metadata").delete(keys[20]!);
  database.close();
  await press("更多恢复内容");
  await new Promise((resolve) => { setTimeout(resolve, 100); });
  expect([rows().length, list("[data-local-recovery] [role=alert]")]).toEqual([20, null]);
});

it("says that a text cannot be read above the rows that can be read, keeps it, and edits", async () => {
  const workspace = await openWorkspace((server) => { server.acceptEdits = true; });
  const value = unsavedText(workspace.workspace().partition, "old");
  const unread = { key: "unsaved_text:7", value: { chapter_id: 7 } };
  const metadata = workspace.workspace().database.transaction("metadata", "readwrite").objectStore("metadata");
  for (const row of [{ key: earlierJournalKey(value), value }, unread]) metadata.put(row);
  await workspace.reload(true);
  await workspace.typeAtEnd("1");
  const list = () => [...document.querySelectorAll("[data-local-recovery] :is([role=alert], [data-local-recovery-text])")].map((item) => item.textContent);
  await expect.poll(() => [workspace.shown().body, workspace.saveState(), list()]).toEqual(["Base1", "saved", ["无法读取本地恢复内容", "old"]]);
  const database = await requestResult(indexedDB.open(workspace.journal));
  expect(await requestResult(database.transaction("metadata").objectStore("metadata").get(unread.key))).toEqual(unread);
  database.close();
});

const INPUT = "请先完成当前输入。";
const press = (control: string) => document.querySelector<HTMLButtonElement>(`[data-proposal-${control}]`)!.click();
const cardText = () => document.querySelector(".block-proposal-text")?.textContent;
it.each(["accept", "reject"])("waits for the save of a letter when a click of %s comes during its write into the Journal", async (control) => {
  const workspace = await openPage(ONE, (server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  const seen: string[] = [];
  const watch = new MutationObserver(() => { if (document.body.textContent.includes(INPUT)) seen.push(INPUT); });
  watch.observe(document.body, { subtree: true, childList: true, characterData: true });
  const { put: add } = IDBObjectStore.prototype;
  let pressed = false;
  const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...values) {
    const request = add.apply(this, values);
    if (!pressed) {
      pressed = true;
      press(control);
    }
    return request;
  });
  onTestFinished(() => { spy.mockRestore(); watch.disconnect(); });
  const third = document.querySelectorAll("[data-manuscript-editor] > p")[2]!;
  await userEvent.click(third);
  await userEvent.keyboard("{End}!");
  // The card leaves at the click, before the save has its answer.
  await expect.poll(() => [pressed, cardText(), workspace.server.texts[CHAPTER]!.body, workspace.saveState()], { timeout: 10_000 })
    .toEqual([true, undefined, `${control === "accept" ? "First new." : "Base"}\nSecond\nThird!`, "saved"]);
  expect([seen, rows()]).toEqual([[], []]);
}, 60_000);

it.each(["accept", "reject", "withdraw"])("keeps the page and its input when a click of %s comes during a write that the Journal does not take", async (control) => {
  const workspace = await openPage(control === "withdraw" ? { ...ONE, ...RECOVERY } : ONE, (server) => { Object.assign(server, { acceptEdits: true, sessionBases: true }); });
  const { put } = IDBObjectStore.prototype;
  let pressed = false;
  const spy = vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, ...values) {
    const request = put.apply(this, values);
    this.transaction.abort();
    if (!pressed) {
      pressed = true;
      press(control);
    }
    return request;
  });
  onTestFinished(() => { spy.mockRestore(); });
  await userEvent.click(document.querySelectorAll("[data-manuscript-editor] > p")[2]!);
  const from = workspace.server.requests.length;
  await userEvent.keyboard("{End}!");
  await expect.poll(() => [pressed, workspace.shown().editable, workspace.saveState(), asksToStay()]).toEqual([true, true, "needs_attention", true]);
  await new Promise((resolve) => { setTimeout(resolve, 300); });
  const sent = () => workspace.server.requests.slice(from);
  expect([workspace.shown().body, asksToStay(), rows(), sent().includes(`GET ${P}`), sent().some((item) => item.startsWith("POST"))])
    .toEqual([expect.stringContaining("Third!"), true, [], false, false]);
  spy.mockRestore();
  document.dispatchEvent(new Event("visibilitychange"));
  await expect.poll(() => [workspace.server.texts[CHAPTER]!.body.split("\n")[2], workspace.saveState(), rows(), asksToStay()])
    .toEqual(["Third!", "saved", [], false]);
}, 60_000);
