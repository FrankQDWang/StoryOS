import { afterAll, expect, it } from "vitest";

import type { InputOrigin, PendingEditProjection } from "../../src/editor-types.ts";
import { rebuildPendingProjection } from "../../src/local-edit-journal.ts";
import { FIRST_APPEND_EDIT } from "./local-edit-journal-append-fixture.ts";
import { REVISION } from "./scenario.ts";
import { ACTIVE_SESSION_KEY, T0, openWaitEditor, typed } from "./wait-editor.ts";

type WaitEditor = Awaited<ReturnType<typeof openWaitEditor>>;

afterAll(() => {
  expect(sessionStorage.getItem(ACTIVE_SESSION_KEY)).toBeNull();
});

/** The projection of a second open of the workspace: the text that a reload, a closed tab, or a crash keeps. */
async function reopenedProjection(editor: WaitEditor): Promise<PendingEditProjection> {
  const reopened = await editor.open();
  try {
    return await rebuildPendingProjection(reopened);
  } finally {
    reopened.database.close();
  }
}

/** Fires the idle timers until the editor saved each input, as the time of a pause does. */
async function saveAll(editor: WaitEditor) {
  for (let round = 0; round < 4 && editor.writing.snapshot().projection.save_state !== "saved"; round += 1) {
    await editor.fireIdle();
  }
}

const HELD_REQUESTS = [
  { request: "Command Challenge", gate: "challengeGate" },
  { request: "Author Edit", gate: "authorEditGate" },
] as const;
const SECOND_INPUTS: { input: string; origin: InputOrigin; text: string }[] = [
  { input: "typing", origin: "typing", text: "乙" },
  { input: "a composition confirmation", origin: "composition_confirmation", text: "乙" },
  { input: "a paste", origin: "paste", text: "粘贴" },
];

it.each(HELD_REQUESTS.flatMap((held) => SECOND_INPUTS.map((input) => ({ ...held, ...input }))))(
  "puts $input into the Journal while the $request request is held, and sends each input one time",
  async ({ gate, origin, text }) => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const editor = await openWaitEditor({ firstResult: "applied", times: [T0, T0 + 1], rateLimit: false,
      ...(gate === "challengeGate" ? { challengeGate: held } : { authorEditGate: held }) });
    try {
      editor.writing.capture(FIRST_APPEND_EDIT, "typing");
      const flushed = editor.writing.flush();
      await expect.poll(() => gate === "challengeGate" ? editor.challengeKeys.length : editor.authorEdits.length)
        .toBe(1);
      editor.writing.capture(typed("Base!", text), origin);

      // Before the release, a second open of the workspace has the two inputs.
      await expect.poll(() => reopenedProjection(editor), { timeout: 2_000 })
        .toEqual(expect.objectContaining({ body: `Base!${text}`, save_state: "saving", unsettled_intent_count: 2 }));

      release();
      await flushed;
      await saveAll(editor);
      const keys = editor.authorEdits.map((edit) => edit.key);
      expect({ failures: editor.failures, projection: editor.writing.snapshot().projection,
        authorEdits: editor.authorEdits, challengeKeys: editor.challengeKeys })
        .toEqual({ failures: [],
          projection: expect.objectContaining({ body: `Base!${text}`, save_state: "saved", unsettled_intent_count: 0 }),
          authorEdits: [
            { key: keys[0], expected: REVISION, units: 1 },
            { key: keys[1], expected: "018f0000-0000-7001-8000-00000000a101", units: 1 },
          ],
          challengeKeys: keys });
      expect(new Set(keys).size).toBe(2);
    } finally {
      await editor.close();
    }
  });
