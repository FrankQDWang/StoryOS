import { afterEach, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import undoFixture from "../../../../generated/golden-wire/storyos-public-release-1/undo-latest-author-action.json";
import { applyTrustedInput } from "../support/browser-command-client.ts";
import { AUTHOR_EDITS, openWorkspace, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { CHAPTER } from "./scenario.ts";

// Issue 2562, row 11b: a letter while the page writes the new base of an Undo in the Local Edit Journal.

useArrivalWorkspace();
afterEach(() => { vi.restoreAllMocks(); });

it.each(["put", "commit"] as const)("saves a letter that comes at the %s of the new base of an Undo", async (moment) => {
  const workspace = await openWorkspace((server) => {
    Object.assign(server, { acceptEdits: true, sessionBases: true, undo: true });
  });
  const { server } = workspace;
  await applyTrustedInput({ operation: "click_block_end", block: 0 });
  await userEvent.keyboard("q");
  await expect.poll(() => [server.answered.includes(AUTHOR_EDITS), workspace.saveState()]).toEqual([true, "saved"]);
  const before = server.texts[CHAPTER]!.revision;
  // As on the Server, the Undo makes a new Revision with the text before the letter, and moves the base of its Session.
  server.undoAnswer = () => {
    server.editElsewhere(CHAPTER);
    server.texts[CHAPTER] = { ...server.texts[CHAPTER]!, body: "Base" };
    for (const id of server.sessionIds()) server.moveBase(id);
    return { ...undoFixture, project: { ...undoFixture.project, open: { kind: "current_chapter", current_chapter_id: CHAPTER } },
      effect: { ...undoFixture.effect, authoritative_revision: { ...undoFixture.effect.authoritative_revision,
        revision_id: server.texts[CHAPTER]!.revision, body: "Base" } } };
  };
  let typed = false;
  const letter = () => { document.execCommand("insertText", false, "x"); };
  const put = IDBObjectStore.prototype.put;
  vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value: unknown, key?: IDBValidKey) {
    const row = value as { key?: string; value?: { authoritative_head_revision_id?: string } };
    if (!typed && String(row.key).startsWith("active_base:") && row.value?.authoritative_head_revision_id !== before) {
      typed = true;
      if (moment === "put") letter();
      else this.transaction.addEventListener("complete", letter, { once: true });
    }
    return key === undefined ? put.call(this, value) : put.call(this, value, key);
  });
  await userEvent.keyboard("{Meta>}z{/Meta}");
  await expect.poll(() => typed).toBe(true);
  // The letter is on the text before the Undo, so the later edit of the paragraph wins (ADR 0107).
  await expect.poll(() => [server.texts[CHAPTER]!.body, workspace.shown().body, workspace.saveState()], { timeout: 5_000 })
    .toEqual(["Baseqx", "Baseqx", "saved"]);
  expect(workspace.failure()).toBe("");
  await workspace.reload();
  await expect.poll(() => workspace.shown().body).toBe("Baseqx");
});
