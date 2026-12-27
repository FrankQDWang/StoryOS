import { expect, it } from "vitest";

import { searchManuscriptFor } from "../support/manuscript-search.ts";
import "../support/short-poll.ts";
import { CHAPTER_C, READ_C, RETURN_C, SWITCH, openWorkspace, searchMatch, seedRun, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { BLOCK, CHAPTER } from "./scenario.ts";

// From a click that opens another Chapter to its end, the editor takes no letter: no save could go, and the letter would go
// into 本地恢复内容 (#2689). A click in the contents shows the other Chapter at once (`chapter-arrival.integration.test.ts`).
useArrivalWorkspace();

const LINKS = { "a match of the search": "[data-search-match]", "a candidate": "[data-proposal-return]" };
const rows = () => document.querySelectorAll("[data-local-recovery] article").length;

it.each((Object.keys(LINKS) as (keyof typeof LINKS)[]).flatMap((link) => [[link, true], [link, false]] as const))(
  "takes no letter from the click on %s of another Chapter to its end, and gives the input back at a failure; it opens: %s",
  async (link, opens) => {
    const workspace = await openWorkspace((server) => {
      Object.assign(server, { acceptEdits: true, search: [searchMatch(CHAPTER_C, BLOCK, 0, 2)] });
      seedRun(server, CHAPTER_C, [RETURN_C]);
    });
    const { server, root } = workspace;
    if (link === "a match of the search") await searchManuscriptFor(root, "Gamma");
    await expect.poll(() => root.querySelector(LINKS[link])).not.toBeNull();
    // The letters from before the click go to the Server first.
    await workspace.typeAtEnd("!");
    const step = opens ? SWITCH : READ_C;
    server.hold(READ_C);
    root.querySelector<HTMLElement>(LINKS[link])!.click();
    await expect.poll(() => workspace.shown().editable).toBe(false);
    await expect.poll(() => server.isHeld(READ_C)).toBe(true);
    expect([server.texts[CHAPTER]!.body, workspace.shown().body]).toEqual(["Base!", "Base!"]);
    if (opens) server.hold(step);
    else server.refuse.add(step);
    server.release(READ_C);
    if (opens) {
      await expect.poll(() => server.isHeld(step)).toBe(true);
      expect(workspace.shown()).toMatchObject({ title: "Chapter A", editable: false });
      server.release(step);
    }
    const [title, body] = opens ? ["Chapter C", "Gamma"] : ["Chapter A", "Base!"];
    await expect.poll(workspace.shown).toMatchObject({ title, body, editable: true });
    if (!opens) {
      await workspace.typeAtEnd("?");
      await expect.poll(() => server.texts[CHAPTER]!.body).toBe("Base!?");
    }
    await expect.poll(workspace.saveState).toBe("saved");
    expect([rows(), server.unexpected]).toEqual([0, []]);
  });
