import { expect, it, vi } from "vitest";

import { readJournalSnapshot, validateJournalSnapshot } from "../../src/local-edit-journal.ts";
import { T0, openWaitEditor, typed } from "./wait-editor.ts";

// Issue 2579: the check of the Local Edit Journal gives the page a turn between two parts. Here each record is a part,
// and each turn is a new task, so other work of the page can come between two records.
const turns = vi.hoisted(() => ({ count: 0 }));
vi.mock("../../src/page-turn.ts", () => ({ pageTurns: () => async () => {
  turns.count += 1;
  await new Promise((resolve) => { setTimeout(resolve, 0); });
} }));

/** Types each letter in its own task, while the appends of the letters before it run. */
async function type(editor: Awaited<ReturnType<typeof openWaitEditor>>, before: string, letters: string) {
  let body = before;
  for (const letter of letters) {
    editor.writing.capture(typed(body, letter), "typing");
    body += letter;
    await new Promise((resolve) => { setTimeout(resolve, 0); });
  }
  return body;
}

it("starts no append, send, or end of the input between two parts of a check", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false });
  try {
    const body = await type(editor, "Base", "abcdef");
    // The send waits for the appends before it, so one save has all letters.
    const saved = editor.writing.flush();
    expect(editor.authorEdits).toEqual([]);
    expect(await saved).toBe(true);
    expect([editor.failures, editor.authorEdits.map((edit) => edit.units), turns.count > 6]).toEqual([[], [6], true]);
    // An open of the page ends the input. The letters before it still enter the Journal, in their order.
    const later = await type(editor, body, "ghi");
    editor.writing.endInput();
    await editor.writing.whenIdle();
    const snapshot = await validateJournalSnapshot(editor.workspace, await readJournalSnapshot(editor.workspace));
    expect([[...snapshot.bodyBySequence.values()].slice(-3), editor.writing.hasUnjournaledInput(), editor.authorEdits.length, editor.failures])
      .toEqual([[`${body}g`, `${body}gh`, later], false, 1, []]);
  } finally {
    await editor.close();
  }
});

it("gives the same error for a wrong record, and keeps the base of the start of the check", async () => {
  const editor = await openWaitEditor({ firstResult: "applied", times: [T0], rateLimit: false });
  try {
    const body = await type(editor, "Base", "abc");
    await editor.writing.whenIdle();
    const read = () => readJournalSnapshot(editor.workspace);
    const at = { ...editor.workspace };
    const stored = await read();
    const before = turns.count;
    const check = validateJournalSnapshot(at, stored);
    at.session = { ...at.session, base_snapshot: { ...at.session.base_snapshot, chapter_id: "another" } };
    expect([...(await check).bodyBySequence.values()].at(-1)).toBe(body);
    // The fields of each record, and then its text and its two digests.
    expect(turns.count - before).toBe(6);
    const wrong = await read();
    wrong.records.at(-1)!.payload_digest = wrong.records[0]!.payload_digest;
    await expect(validateJournalSnapshot(editor.workspace, wrong)).rejects.toThrow("Local Edit Journal is corrupt");
  } finally {
    await editor.close();
  }
});
