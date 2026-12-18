import { expect, it } from "vitest";

import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { loadStoryOSWebState } from "../../src/app.ts";
import { mountStage1View } from "../../src/stage1-view.tsx";
import { memoryCommandAnswer, type MemoryCommandReply } from "./memory-command-answer.ts";
import { cardShown } from "./settings-card-host.ts";
import { jsonResponse } from "./scenario.ts";

// A source link of the settings card in a Project with no Chapter opens its Chapter with a page load. The hide of the
// card sends the held deletes, and the page load waits for them, as a Project switch does (ADR 0133).

const OWNER = "018f0000-0000-7001-8000-000000000001";
const PROJECT = "018f0000-0000-7001-8000-000000000012";
const CHAPTER = "018f0000-0000-7001-8000-000000000816";
const ENTRY = "018f0000-0000-7001-8000-000000000817";
const OTHER_ENTRY = "018f0000-0000-7001-8000-000000000818";
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const P = `/api/v1/projects/${PROJECT}`;

// A failure drops the load, and the card shows again at the section of the failure. A new open of the card before the
// end drops the load too.
it.each([
  { name: "the delete applies", applied: true, reopen: false },
  { name: "the delete fails", applied: false, reopen: false },
  { name: "a new open of the card comes before the end", applied: true, reopen: true },
])("holds the page load of a source link while the delete that its hide sent waits, until $name",
  async ({ applied, reopen }) => {
    const requests: string[] = [];
    const unexpected: string[] = [];
    const hold = { give: (_: MemoryCommandReply | Response) => {} };
    const fetchImpl: typeof fetch = async (request, init) => {
      const path = new URL(request instanceof Request ? request.url : request).pathname;
      const method = init?.method ?? "GET";
      requests.push(`${method} ${path}`);
      if (path === "/api/v1/protocol") return jsonResponse(RELEASE_1_PROTOCOL_PROFILE);
      if (path === "/api/v1/projects") {
        return jsonResponse({ schema_id: "storyos.query.project-list.response.v1",
          correlation_id: "018f0000-0000-7001-8000-000000000013", owner_user_id: OWNER,
          projects: [{ project_scope: SCOPE, title: "Listed Novel", revision: "1", open: { kind: "empty" } }] });
      }
      if (path === P && method === "GET") {
        return jsonResponse({ schema_id: "storyos.query.project.response.v1",
          correlation_id: "018f0000-0000-7001-8000-000000000014", project_scope: SCOPE, revision: "1",
          paragraph_first_line: "indented", project: { project_id: PROJECT, title: "Listed Novel", open: { kind: "empty" } } });
      }
      if (path === `${P}/manuscript/tree`) {
        return jsonResponse({ schema_id: "storyos.query.manuscript-tree.response.v1",
          correlation_id: "018f0000-0000-7001-8000-000000000015", project_scope: SCOPE, tree_revision: "1",
          snapshot: { snapshot_id: "018f0000-0000-7001-8000-000000000032", project_scope: SCOPE }, volumes: [] });
      }
      if (path === `${P}/instruction`) {
        return jsonResponse({ schema_id: "storyos.query.project-instruction.response.v1",
          correlation_id: "018f0000-0000-7001-8000-000000000018", project_scope: SCOPE, instruction: null });
      }
      if (path === `${P}/memory-entries`) {
        return jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
          correlation_id: "018f0000-0000-7001-8000-000000000019", project_scope: SCOPE,
          entries: [["1", ENTRY, "铜铃"], ["2", OTHER_ENTRY, "旧锁"]].map(([number, id, title]) => ({
            memory_entry_id: id!, entry_number: number!, version: "1", entry_type: "other", title: title!,
            description: "铃声。", text: "铜铃会再响。", origin: "chapter", changed_at: "2026-11-17T08:30:00.000Z",
            source: { kind: "chapter", chapter_id: CHAPTER, title: "渡口", availability: "available" } })) });
      }
      if (path === `${P}/anti-forgery-challenges`) {
        return jsonResponse({ nonce: "a".repeat(64), expires_at: new Date(Date.now() + 60_000).toISOString(),
          limit_profile_revision: "storyos.foundation.absolute.v1" });
      }
      if (path === `${P}/memory-entries/${ENTRY}` && method === "DELETE") {
        const key = new Headers(init?.headers).get("idempotency-key") ?? "";
        return new Promise<Response>((resolve) => {
          hold.give = (reply) => { resolve(typeof reply === "function" ? reply(key) : reply); };
        });
      }
      // The reads of the assistant panel: this test does not use the panel, which shows its failure.
      if (method === "GET" && (path === `${P}/assistance` || path === `${P}/skills`)) {
        return jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable", message: "Not found." }, 404);
      }
      unexpected.push(`${method} ${path}`);
      throw new Error(`unexpected request: ${method} ${path}`);
    };
    // The test stops the page load, as a page load would end the test.
    const loads: string[] = [];
    const stop = (event: Event & { destination: { url: string } }) => {
      const url = new URL(event.destination.url);
      if (url.pathname !== `/projects/${PROJECT}` || url.search === "") return;
      loads.push(`${url.pathname}${url.search}`);
      event.preventDefault();
    };
    const navigation = (globalThis as { navigation?: EventTarget }).navigation!;
    navigation.addEventListener("navigate", stop as EventListener);
    document.body.innerHTML = '<main id="app"></main>';
    try {
      const loaded = await loadStoryOSWebState({ documentImpl: document,
        locationImpl: { origin: location.origin, pathname: `/projects/${PROJECT}` }, fetchImpl, cryptoImpl: crypto });
      mountStage1View(loaded.root, loaded);
      await expect.poll(() => document.querySelector("[data-project-settings-link]")).not.toBeNull();
      document.querySelector<HTMLElement>("[data-project-settings-link]")!.click();
      await expect.poll(cardShown).toBe(true);
      document.querySelector<HTMLButtonElement>('[data-settings-item="memory"]')!.click();
      await expect.poll(() => document.querySelector('[data-memory-entry="1"]')).not.toBeNull();
      // 删除 of entry 1 shows entry 2, and its source link opens the Chapter.
      document.querySelector<HTMLElement>('[data-memory-entry="1"] [data-memory-delete]')!.click();
      await expect.poll(() => document.querySelector("[data-memory-foot]")?.textContent).toBe("已删除。撤销");
      await expect.poll(() => document.querySelector('[data-memory-entry="2"]')).not.toBeNull();
      document.querySelector<HTMLElement>('[data-memory-entry="2"] a[data-memory-entry-origin]')!.click();
      await expect.poll(() => requests.includes(`DELETE ${P}/memory-entries/${ENTRY}`)).toBe(true);
      const waiting = { card: cardShown(), loads: [...loads] };
      if (reopen) {
        document.querySelector<HTMLElement>("[data-project-settings-link]")!.click();
        await expect.poll(cardShown).toBe(true);
      }
      hold.give(applied ? memoryCommandAnswer("deleteMemoryEntry", { kind: "authoritative_applied",
        memory_entry_id: ENTRY, version: "2", memory_revision: "9", project_activity_position: "7" },
      { scope: SCOPE, title: "Listed Novel" }) : jsonResponse({ schema_id: "storyos.problem.v1",
        code: "project_store_unavailable", message: "The Project store is unavailable." }, 503));
      const goes = applied && !reopen;
      if (goes) await expect.poll(() => loads).toEqual([`/projects/${PROJECT}?chapter=${CHAPTER}`]);
      else if (!applied) await expect.poll(cardShown).toBe(true);
      // A page load that does not come has no condition to wait for: the test waits 100 ms.
      else await new Promise((resolve) => setTimeout(resolve, 100));
      const section = document.querySelector("[data-settings-panel]:not([hidden])")?.getAttribute("data-settings-panel");
      expect({ waiting, loads, card: cardShown(), section, unexpected }).toEqual({ waiting: { card: false, loads: [] },
        loads: goes ? [`/projects/${PROJECT}?chapter=${CHAPTER}`] : [], card: !goes,
        section: goes ? undefined : "memory", unexpected: [] });
    } finally {
      navigation.removeEventListener("navigate", stop as EventListener);
      document.body.replaceChildren();
    }
  });
