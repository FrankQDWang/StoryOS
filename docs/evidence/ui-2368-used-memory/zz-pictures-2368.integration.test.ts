import { expect, it } from "vitest";
import { page } from "vitest/browser";

import type { MemoryEntryInspect } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { P, openWorkspace, seedRun, useArrivalWorkspace } from "./chapter-arrival-harness.ts";
import { cardShown } from "./settings-card-host.ts";
import { CHAPTER, OWNER, PROJECT, jsonResponse } from "./scenario.ts";

useArrivalWorkspace();
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
const [BELL, LIN, RAIN, HE] = ["018f0000-0000-7001-8000-0000000a3111", "018f0000-0000-7001-8000-0000000a3112",
  "018f0000-0000-7001-8000-0000000a3113", "018f0000-0000-7001-8000-0000000a3114"];
const stored = (id: string, number: string, entry_type: MemoryEntryInspect["entry_type"], title: string,
  text: string): MemoryEntryInspect => ({ memory_entry_id: id, entry_number: number, version: "1", entry_type, title,
  description: text.slice(0, 20), text, origin: "author_request", source: null, changed_at: "2026-12-17T08:30:00.000Z" });
const ENTRIES = [
  stored("018f0000-0000-7001-8000-0000000a3120", "1", "writing_preference", "段落要短", "对话后的段落不超过三句。"),
  stored(BELL, "2", "foreshadowing", "仓门上的旧锁", "旧仓的钥匙一直在老陈头手里。第三章写过，这把锁是从里面锁上的。到第十二章还没有解释。"),
  stored("018f0000-0000-7001-8000-0000000a3121", "3", "foreshadowing", "三日前的信", "信是三日前送来的，上面只有一行字。"),
  stored(HE, "4", "character", "顾青", "苏砚少年时的同窗。"),
  stored(LIN, "5", "character", "苏砚", "左手有一道旧疤。他不提三年前的旧案。"),
];
const write = (action: string, id: string, entry_type: string, title: string) => ({ kind: "memory_write",
  decision_id: "018f0000-0000-7001-8000-0000000a3130", action, memory_entry_id: id, entry_type, title,
  current: action !== "delete" });
const ANSWER = { kind: "answer", decision_id: "018f0000-0000-7001-8000-0000000a3130",
  text: "好，记下了。旧锁的钥匙在老陈头手里，这一点后面要接上；苏砚的旧疤我也记在他的档案里了。" };
const use = (id: string, entry_type: string, title: string, sentence: string, number?: number) => ({
  kind: "memory_use", decision_id: "018f0000-0000-7001-8000-0000000a3130", memory_entry_id: id, entry_type, title,
  sentence, current: true, ...(number === undefined ? {} : { sentence_number: number }) });
const CASES: Record<string, object[]> = {
  used: [use(BELL, "foreshadowing", "仓门上的旧锁", "第三章写过，这把锁是从里面锁上的。", 2), ANSWER],
  mixed: [write("create", LIN, "character", "苏砚"), use(BELL, "foreshadowing", "仓门上的旧锁",
    "第三章写过，这把锁是从里面锁上的。", 2), use(HE, "character", "顾青", "苏砚少年时的同窗。", 1), ANSWER],
  one: [write("create", BELL, "foreshadowing", "仓门上的旧锁"), ANSWER],
  three: [write("create", LIN, "character", "苏砚"), write("change", BELL, "foreshadowing", "仓门上的旧锁"),
    write("delete", RAIN, "other", "城墙塌了一段"), ANSWER],
  deleted: [write("delete", RAIN, "other", "城墙塌了一段"), ANSWER],
};

async function open(results: object[], width: number) {
  const styles = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; document.head.append(styles); });
  await page.viewport(width, 860);
  await openWorkspace((server) => {
    server.assistance = true;
    server.routes.set(`GET ${P}/instruction`, () => jsonResponse({ schema_id: "storyos.query.project-instruction.response.v1",
      correlation_id: "018f0000-0000-7001-8000-0000000a3102", project_scope: SCOPE, instruction: null }));
    server.routes.set(`GET ${P}/memory-entries`, () => jsonResponse({ schema_id: "storyos.query.memory-entries.response.v1",
      correlation_id: "018f0000-0000-7001-8000-0000000a3104", project_scope: SCOPE, entries: ENTRIES }));
    seedRun(server, CHAPTER, []);
    const key = `prose_request:${OWNER}:${PROJECT}`;
    sessionStorage.setItem(key, JSON.stringify({ ...JSON.parse(sessionStorage.getItem(key)!),
      message: "把旧锁和苏砚的旧疤记下来，城墙那条删掉。" }));
    server.run = { ...server.run!, results };
  });
  await expect.poll(() => document.querySelector("[data-memory-line]")).not.toBeNull();
}
const shot = (name: string, width: number) => page.screenshot({ path: `__pictures__/${name}-${width}.png` });

for (const width of [1440, 1000]) {
  it(`pictures ${width} used`, async () => {
    await open(CASES.used!, width);
    await shot("11-one-used-entry", width);
  });
  it(`pictures ${width} mixed`, async () => {
    await open(CASES.mixed!, width);
    document.querySelector<HTMLElement>("[data-memory-line-count]")!.click();
    await new Promise((resolve) => setTimeout(resolve, 300));
    await shot("12-count-open-list", width);
    const link = document.querySelector<HTMLElement>(`button[data-memory-line-entry="${BELL}"]`)!;
    link.focus();
    await expect.poll(() => document.querySelector("[data-memory-line-sentence]")).not.toBeNull();
    await shot("13-sentence-card", width);
    link.click();
    await expect.poll(() => cardShown() && document.querySelector(".landing-mark") !== null).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 150));
    await shot("14-marked-sentence", width);
  });
}
