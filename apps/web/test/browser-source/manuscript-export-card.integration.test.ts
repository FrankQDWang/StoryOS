import { act } from "react";
import { expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { RELEASE_1_OPERATIONS } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import exportedFixture from "../../../../generated/golden-wire/storyos-public-release-1/export-human-readable-manuscript.json";
import readyExportFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-human-readable-manuscript-export.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import openProposalsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-chapter-open-proposals.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
import { exportFileName } from "../../src/manuscript-readable-export.tsx";
import { captureDownloads } from "../support/download-capture.ts";
import "../support/short-poll.ts";
import { heldRequests, recordPages } from "./at-click-support.ts";
import {
  closeOpenedChapter,
  type TreeVolume,
  historicalProblem,
  mountApp,
  openedChapterRoute,
  recordingFetch,
  VOLUME,
} from "./historical-acknowledgement-fixture.ts";
import { CHAPTER, OWNER, PROJECT, createBrowserScenario, deleteJournal, jsonResponse, trackDatabase }
  from "./scenario.ts";

const FIXTURE_PROJECT = exportedFixture.project_scope.project_id;
const forProject = <T,>(value: T): T => JSON.parse(JSON.stringify(value).replaceAll(FIXTURE_PROJECT, PROJECT)) as T;
const EXPORTS = `/api/v1/projects/${PROJECT}/manuscript/exports`;
const EXPORT_A = readyExportFixture.export_id;
const EXPORT_B = "018f0000-0000-7001-8000-000000000917";
const page = (exportId: string) => `${EXPORTS}/${exportId}`;
// The file of the scenario Project "Project A".
const FILE = { name: "Project A.txt", text: readyExportFixture.manuscript_utf8 };

type Route = (method: string, path: string) => Response | Promise<Response> | undefined;
const SCOPE = { owner_user_id: OWNER, project_id: PROJECT };
// The reads of the workspace beside the card. The Project has no open Proposal and no Skill.
const WORKSPACE_READS: Record<string, () => Response> = {
  [`GET /api/v1/projects/${PROJECT}/assistance`]: () => jsonResponse({ ...assistanceFixture, project_scope: SCOPE }),
  [`GET /api/v1/projects/${PROJECT}/skills`]: () => jsonResponse({ ...skillsFixture, project_scope: SCOPE,
    skills: [] }),
  [`GET /api/v1/projects/${PROJECT}/chapters/${CHAPTER}/open-proposals`]: () => jsonResponse({ ...openProposalsFixture,
    project_scope: SCOPE, chapter_id: CHAPTER, proposals: [] }),
};

/**
 * Opens Chapter A of "Project A". `route` serves the export requests. Each request that no route serves goes into
 * `unexpected`. Each request goes into `answered` when the page has its answer: at the end of the read of its body, or
 * at its failure. After `arm`, the page holds each request that `holds` names until `release`. The downloads of the
 * page go into `files`, and `keys` has the idempotency key of each export command. `volumes` gives the tree of each
 * read. `challenge` can answer a Challenge of the export in place of the Server. The page holds each request that
 * `holdsAtMount` names from the mount.
 */
async function exportPage(route: Route, volumes?: () => Volume[], options: {
  challenge?: () => Response | undefined; holdsAtMount?: (path: string, method: string) => boolean;
} = {}) {
  const scenario = createBrowserScenario();
  const chapters = volumes ?? [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }];
  const unexpected: string[] = [];
  const opened = openedChapterRoute(scenario, "2", chapters, (method, path) => {
    // `manuscript_statistics.rs`: the Server gives 503 while the statistics projection is not ready.
    if (method === "GET" && path === `/api/v1/projects/${PROJECT}/manuscript/statistics`) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "projection_not_ready",
        message: "The required statistics projection watermark is not ready." }, 503);
    }
    const answer = path.startsWith(EXPORTS) ? route(method, path) : WORKSPACE_READS[`${method} ${path}`]?.();
    if (answer === undefined) unexpected.push(`${method} ${path}`);
    return answer;
  });
  const { fetchImpl, methods } = recordingFetch(opened);
  const keys: (string | null)[] = [];
  // The `chapter_ids` of each export command, or "each Chapter" for a command with none.
  const selections: (string[] | "each Chapter")[] = [];
  const keyed: typeof fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (challenges(path) && init?.method === "POST"
      && String(init.body).includes(RELEASE_1_OPERATIONS.exportHumanReadableManuscript.requestSchema)) {
      const answer = options.challenge?.();
      if (answer !== undefined) return Promise.resolve(answer);
    }
    if (path === EXPORTS && init?.method === "POST") {
      keys.push(new Headers(init.headers).get("idempotency-key"));
      const { export_human_readable_manuscript_input: body } = JSON.parse(String(init.body)) as
        { export_human_readable_manuscript_input: { chapter_ids?: string[] } };
      selections.push(body.chapter_ids ?? "each Chapter");
    }
    return fetchImpl(input, init);
  };
  // The open of the page also sends a Challenge, so the hold starts at `arm`.
  let holds: ((path: string, method: string) => boolean) | undefined = options.holdsAtMount;
  const held = heldRequests(keyed, (path, method) => holds?.(path, method) ?? false);
  const answered: string[] = [];
  const recorded: typeof fetch = async (input, init) => {
    const request = `${init?.method ?? "GET"} ${new URL(input instanceof Request ? input.url : input).pathname}`;
    const response = await held.fetchImpl(input, init).catch((error: unknown) => {
      answered.push(request);
      throw error;
    });
    const text = response.text.bind(response);
    response.text = () => text().finally(() => { answered.push(request); });
    return response;
  };
  const openDatabases = new Set<IDBDatabase>();
  await deleteJournal(scenario.journalName);
  const loaded = await mountApp(recorded, `/projects/${PROJECT}`, indexedDB);
  if (loaded.state.kind === "project-ready" && loaded.state.editor.kind === "editor-ready") {
    trackDatabase(loaded.state.editor.database, openDatabases);
  }
  const downloads = captureDownloads(window);
  const entry = () => loaded.root.querySelector<HTMLButtonElement>("[data-export-entry]");
  // The card is in document.body, outside the application root.
  const dialog = () => document.querySelector<HTMLDialogElement>("dialog[open]");
  const start = () => dialog()?.querySelector<HTMLButtonElement>("[data-export-start]") ?? null;
  const cancel = () => dialog()?.querySelector<HTMLButtonElement>(".card-cancel") ?? null;
  await expect.poll(() => entry() !== null).toBe(true);
  /** The card as the author sees it: closed, or its sentence and its main button. */
  const card = () => {
    const shown = dialog();
    if (shown === null) return "closed";
    const button = start();
    return { sentence: shown.querySelector(".workspace-card-foot p")?.textContent ?? "",
      button: button === null ? null
        : { text: button.textContent, disabled: button.getAttribute("aria-disabled") === "true" } };
  };
  const files = async () => (await downloads.downloads())
    .map(({ name, bytes }) => ({ name, text: new TextDecoder().decode(bytes) }));
  return { root: loaded.root, methods, unexpected, answered, held, keys, selections, entry, dialog, start, cancel, card, files,
    count: downloads.count,
    open: async () => {
      entry()?.click();
      await expect.poll(() => dialog() !== null).toBe(true);
    },
    arm: (names: (path: string, method: string) => boolean) => { holds = names; },
    /** Waits until the page has its answer to the `count`th `request`, then gives the page one act turn to decide. */
    decided: async (request: string, count = 1) => {
      await expect.poll(() => answered.filter((name) => name === request).length).toBe(count);
      await act(async () => {});
    },
    close: async () => {
      // A card that stays open is in document.body, which the next test replaces.
      if (dialog() !== null) {
        cancel()?.click();
        await expect.poll(() => dialog()).toBe(null);
      }
      downloads.stop();
      await closeOpenedChapter(scenario, openDatabases);
    } };
}

type Volume = TreeVolume;

// The Server admits an export with 202.
const admitted = (exportId = EXPORT_A) => jsonResponse(JSON.parse(JSON.stringify(forProject(exportedFixture))
  .replaceAll(EXPORT_A, exportId)), 202);
// The status read of an export names the profile that its admission named.
const readyExport = { ...forProject(readyExportFixture), export_profile: exportedFixture.effect.export_profile };
const ready = (exportId = EXPORT_A) => jsonResponse({ ...readyExport, export_id: exportId });
const { content_sha256: _sha, manuscript_utf8: _text, ...pageFields } = readyExport;
const ended = (status: string, exportId = EXPORT_A) => jsonResponse({ ...pageFields, export_id: exportId, status });
const challenges = (path: string) => path.endsWith("/anti-forgery-challenges");
const OPEN = { sentence: "", button: { text: "导出", disabled: false } };
const EXPORTING = { sentence: "", button: { text: "正在导出…", disabled: true } };

// ADR 0123 rule 2: 正在导出… shows on the button from the click until the export is downloaded or fails. The focus stays
// in the card.
it.each([
  { end: "ready", after: "closed", files: [FILE] },
  { end: "historical", after: { sentence: HISTORICAL_ACKNOWLEDGEMENT_MESSAGE, button: null }, files: [] },
])("shows 正在导出… from the click until the export is $end", async ({ end, after, files }) => {
  const shown = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") {
      return end === "ready" ? admitted()
        : historicalProblem("The original human-readable export acknowledgement cannot be recovered.");
    }
    return path === page(EXPORT_A) && method === "GET" ? ready() : undefined;
  });
  try {
    await shown.open();
    const pages = recordPages(shown.card);
    const sent = shown.methods.length;
    shown.arm(challenges);
    shown.start()?.click();
    await expect.poll(shown.held.held).toBe(1);
    const waiting = { card: shown.card(), focus: document.activeElement === shown.start() };
    shown.held.release();
    await expect.poll(shown.card).toEqual(after);
    // After a download the focus goes back to 导出稿件. With no 重试, it goes to 取消.
    await expect.poll(() => document.activeElement === (end === "ready" ? shown.entry() : shown.cancel())).toBe(true);
    // The workspace also reads its activity on a timer, so the test keeps only the requests of the export.
    const exportRequests = shown.methods.slice(sent).filter((request) =>
      request.includes("/anti-forgery-challenges") || request.includes(EXPORTS));
    expect({ waiting, pages: pages.stop(), sent: exportRequests, files: await shown.files(),
      outcome: shown.root.querySelector("[data-readable-export]")?.getAttribute("data-export-outcome"),
      unexpected: shown.unexpected })
      .toEqual({
        waiting: { card: EXPORTING, focus: true },
        pages: [OPEN, EXPORTING, after],
        // A historical acknowledgement ends the command with no retry.
        sent: [`POST /api/v1/projects/${PROJECT}/anti-forgery-challenges`, `POST ${EXPORTS}`,
          ...end === "ready" ? [`GET ${page(EXPORT_A)}`] : []],
        files,
        outcome: end,
        unexpected: [],
      });
  } finally {
    await shown.close();
  }
});

it.each([
  { result: "failed", first: () => ended("failed") },
  { result: "outcome_unknown", first: () => ended("outcome_unknown") },
  { result: "unavailable", first: () => jsonResponse({ schema_id: "storyos.problem.v1", code: "resource_unavailable",
    message: "The requested resource is unavailable." }, 404) },
])("keeps the card open with 这次没有导出成功。 and 重试 after a $result export, and 重试 downloads a new export",
  async ({ first }) => {
    let posts = 0;
    const shown = await exportPage((method, path) => {
      if (path === EXPORTS && method === "POST") {
        posts += 1;
        return admitted(posts === 1 ? EXPORT_A : EXPORT_B);
      }
      if (method !== "GET") return undefined;
      if (path === page(EXPORT_A)) return first();
      return path === page(EXPORT_B) ? ready(EXPORT_B) : undefined;
    });
    try {
      await shown.open();
      shown.start()?.click();
      await expect.poll(shown.card).toEqual({ sentence: "这次没有导出成功。", button: { text: "重试", disabled: false } });
      const afterFailure = { files: shown.count(), focus: document.activeElement === shown.start() };
      shown.start()?.click();
      await expect.poll(shown.card).toBe("closed");
      expect({ afterFailure, posts, files: await shown.files(), unexpected: shown.unexpected })
        .toEqual({ afterFailure: { files: 0, focus: true }, posts: 2, files: [FILE], unexpected: [] });
    } finally {
      await shown.close();
    }
  });

// After a send with no answer, 重试 sends the same command again. A close ends the intent, so the next 导出 is a new
// command with a new key, which gives the present text.
it("keeps the idempotency key at 重试 and takes a new key after a close", async () => {
  let posts = 0;
  const shown = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") {
      posts += 1;
      // The first command has no answer at its send and at its one retry.
      if (posts <= 2) throw new TypeError("Failed to fetch");
      return admitted();
    }
    return path === page(EXPORT_A) && method === "GET" ? ready() : undefined;
  });
  try {
    await shown.open();
    shown.start()?.click();
    await expect.poll(shown.card).toEqual({ sentence: "这次没有导出成功。", button: { text: "重试", disabled: false } });
    // 重试 sends the first command again.
    shown.arm((path, method) => path === EXPORTS && method === "POST");
    shown.start()?.click();
    await expect.poll(shown.held.held).toBe(1);
    shown.cancel()?.click();
    await expect.poll(shown.card).toBe("closed");
    await shown.open();
    shown.start()?.click();
    await expect.poll(shown.held.held).toBe(2);
    shown.held.release();
    await expect.poll(shown.card).toBe("closed");
    const [first, second, retried, next] = shown.keys;
    expect({ files: await shown.files(), unexpected: shown.unexpected, keys: shown.keys.length,
      sameAtRetry: first === second && second === retried, newAfterClose: next !== retried })
      .toEqual({ files: [FILE], unexpected: [], keys: 4, sameAtRetry: true, newAfterClose: true });
  } finally {
    await shown.close();
  }
});

it("starts no download after a close of the card during the export, and the next export downloads", async () => {
  let reads = 0;
  let readyRead!: () => void;
  const late = new Promise<void>((resolve) => { readyRead = resolve; });
  let posts = 0;
  const shown = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") {
      posts += 1;
      return admitted(posts === 1 ? EXPORT_A : EXPORT_B);
    }
    if (method !== "GET") return undefined;
    if (path === page(EXPORT_B)) return ready(EXPORT_B);
    if (path !== page(EXPORT_A)) return undefined;
    reads += 1;
    // The first export reads its progress, then its second read waits until the card is closed. Its text is not the
    // text of the next export, so that a download of it shows in the record.
    return reads === 1 ? ended("in_progress")
      : late.then(() => jsonResponse({ ...readyExport, manuscript_utf8: "late" }));
  });
  try {
    await shown.open();
    shown.start()?.click();
    await expect.poll(() => reads).toBe(2);
    shown.cancel()?.click();
    await expect.poll(shown.card).toBe("closed");
    readyRead();
    await shown.decided(`GET ${page(EXPORT_A)}`, 2);
    const afterLate = { files: shown.count(), card: shown.card() };
    await shown.open();
    expect(shown.card()).toEqual(OPEN);
    shown.start()?.click();
    await expect.poll(shown.card).toBe("closed");
    expect({ afterLate, reads, files: await shown.files(), unexpected: shown.unexpected })
      .toEqual({ afterLate: { files: 0, card: "closed" }, reads: 2, files: [FILE], unexpected: [] });
  } finally {
    await shown.close();
  }
});

// Export A polls. The author closes the card and starts export B. Then a read of A fails. 正在导出… of B stays.
it("keeps 正在导出… of a later export when a read of an earlier export fails", async () => {
  let reads = 0;
  let failRead!: () => void;
  const failing = new Promise<void>((resolve) => { failRead = resolve; });
  let posts = 0;
  const shown = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") {
      posts += 1;
      return admitted(posts === 1 ? EXPORT_A : EXPORT_B);
    }
    if (method !== "GET") return undefined;
    if (path === page(EXPORT_B)) return ready(EXPORT_B);
    if (path !== page(EXPORT_A)) return undefined;
    reads += 1;
    return reads === 1 ? ended("in_progress") : failing.then(() => { throw new TypeError("Failed to fetch"); });
  });
  try {
    await shown.open();
    shown.start()?.click();
    await expect.poll(() => reads).toBe(2);
    shown.cancel()?.click();
    await expect.poll(shown.card).toBe("closed");
    await shown.open();
    shown.arm(challenges);
    shown.start()?.click();
    await expect.poll(shown.held.held).toBe(1);
    const pages = recordPages(shown.card);
    failRead();
    await shown.decided(`GET ${page(EXPORT_A)}`, 2);
    const afterFailure = shown.card();
    shown.held.release();
    await expect.poll(shown.card).toBe("closed");
    expect({ afterFailure, pages: pages.stop(), files: await shown.files(), unexpected: shown.unexpected })
      .toEqual({ afterFailure: EXPORTING, pages: [EXPORTING, "closed"], files: [FILE], unexpected: [] });
  } finally {
    await shown.close();
  }
});

it("closes the card at Esc, also during 正在导出…, and at a press beside it, and gives the focus back", async () => {
  const shown = await exportPage((method, path) => (path === EXPORTS && method === "POST" ? admitted() : undefined));
  try {
    await shown.open();
    const focusAtOpen = document.activeElement === shown.start();
    await userEvent.keyboard("{Escape}");
    await expect.poll(shown.card).toBe("closed");
    const focusAfterEsc = document.activeElement === shown.entry();

    await shown.open();
    shown.arm(challenges);
    shown.start()?.click();
    await expect.poll(shown.held.held).toBe(1);
    await userEvent.keyboard("{Escape}");
    await expect.poll(shown.card).toBe("closed");
    const focusAfterEscDuringExport = document.activeElement === shown.entry();
    shown.arm(() => false);
    shown.held.release();
    // The closed export ends at the answer to its command, and the page then sends no read of it.
    await shown.decided(`POST ${EXPORTS}`);
    const afterAnswer = { card: shown.card(),
      reads: shown.methods.filter((request) => request.startsWith(`GET ${EXPORTS}/`)) };

    await shown.open();
    // A press that starts in the card and ends beside it keeps the card: the browser sends the click to the dialog.
    shown.dialog()?.querySelector(".workspace-card")?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    shown.dialog()?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    const openAfterPressInCard = shown.card() !== "closed";
    await userEvent.click(shown.dialog()!, { position: { x: 4, y: 4 } });
    await expect.poll(shown.card).toBe("closed");
    expect({ afterAnswer, focusAtOpen, focusAfterEsc, focusAfterEscDuringExport, openAfterPressInCard,
      focusAfterBeside: document.activeElement === shown.entry(), files: shown.count(), unexpected: shown.unexpected })
      .toEqual({ afterAnswer: { card: "closed", reads: [] }, focusAtOpen: true, focusAfterEsc: true,
        focusAfterEscDuringExport: true, openAfterPressInCard: true, focusAfterBeside: true, files: 0, unexpected: [] });
  } finally {
    await shown.close();
  }
});

it("shows the grey sentence and 全部稿件 checked with the counts of the Volumes and the Chapters", async () => {
  const shown = await exportPage(() => undefined);
  try {
    await shown.open();
    const content = shown.dialog()?.querySelector(".workspace-card-content");
    expect({ text: content?.textContent, checked: content?.querySelectorAll("input[type=radio]:checked").length,
      radios: content?.querySelectorAll("input[type=radio]").length, unexpected: shown.unexpected })
      .toEqual({ text: "保存为一个文本文件，下载到这台电脑。全部稿件1 卷 1 章选择卷和章", checked: 1, radios: 2,
        unexpected: [] });
  } finally {
    await shown.close();
  }
});

it("names the file with the Project title, with _ for each character that a file name cannot have", () => {
  expect(exportFileName("雾/尽\\时:与*月?同\"归<一>|\u0007\u009f卷")).toBe("雾_尽_时_与_月_同_归_一____卷.txt");
});

// The selection of Volumes and Chapters (#2363). The Current Chapter is Chapter A, in the second Volume.
const C1 = "018f0000-0000-7001-8000-000000000a01";
const C2 = "018f0000-0000-7001-8000-000000000a02";
const C3 = "018f0000-0000-7001-8000-000000000a03";
const chapterOf = (chapter_id: string, title: string, order: string) => ({ chapter_id, title, order });
const VOLUMES = (): Volume[] => [
  { volume_id: "018f0000-0000-7001-8000-000000000a11", title: "卷一", order: "1",
    chapters: [chapterOf(C1, "第一章", "1"), chapterOf(C2, "第二章", "2")] },
  { volume_id: VOLUME, title: "卷二", order: "2",
    chapters: [chapterOf(CHAPTER, "Chapter A", "1"), chapterOf(C3, "第三章", "2")] },
  { volume_id: "018f0000-0000-7001-8000-000000000a13", title: "卷三", order: "3", chapters: [] },
];
const inCard = <E extends Element>(selector: string) => [...document.querySelectorAll<E>(`dialog[open] ${selector}`)];
const range = (name: "all" | "selected") => inCard<HTMLInputElement>(`[data-export-range="${name}"]`)[0]!;
const volumeCheck = (title: string) => inCard<HTMLElement>("[data-export-volume]")
  .find((volume) => volume.querySelector(".export-volume-row .export-check-name")?.textContent === title)
  ?.querySelector<HTMLInputElement>(".export-volume-row input");
const chapterCheck = (title: string) => inCard<HTMLElement>("[data-export-chapter]")
  .find((row) => row.textContent === title)?.querySelector("input");
const fold = (title: string) => volumeCheck(title)?.closest(".export-volume-row")
  ?.querySelector<HTMLButtonElement>("[data-export-fold]");
/** The list as the author sees it: each Volume, its open state and check, and each Chapter row that shows. */
const listOf = () => inCard<HTMLElement>("[data-export-volume]").map((volume) => {
  const check = volume.querySelector<HTMLInputElement>(".export-volume-row input")!;
  return { title: volume.querySelector(".export-volume-row .export-check-name")?.textContent,
    open: volume.querySelector("[data-export-fold]")?.getAttribute("aria-expanded") === "true",
    check: check.indeterminate ? "mixed" : check.checked ? "checked" : "none",
    chapters: [...volume.querySelectorAll<HTMLElement>("[data-export-chapter]")]
      .map((row) => `${row.querySelector("input")!.checked ? "☑" : "☐"} ${row.textContent}`) };
});

it("opens with 全部稿件, and 选择卷和章 shows each Volume with a Chapter, with only the Current Chapter selected", async () => {
  const shown = await exportPage(() => undefined, VOLUMES);
  // The place of the card is CSS, so the test loads the stylesheet of the workspace.
  const style = Object.assign(document.createElement("link"), { rel: "stylesheet", href: "/src/writing-workspace.css" });
  await new Promise((resolve) => { style.onload = resolve; document.head.append(style); });
  try {
    await shown.open();
    const top = () => document.querySelector(".export-card")?.getBoundingClientRect().top;
    // The closed card is in the middle of the window, and the card top stays when the list opens. The layout box has
    // no transform of the open animation.
    const box = document.querySelector<HTMLElement>(".export-card")!;
    const middle = Math.abs(box.offsetTop + box.offsetHeight / 2 - window.innerHeight / 2) <= 1;
    const atOpen = { all: range("all").checked, list: listOf(), card: shown.card(), top: top(), middle };
    range("selected").click();
    await expect.poll(() => listOf().length).toBe(2);
    expect({ atOpen, list: listOf(), card: shown.card(), topStays: top() === atOpen.top,
      counts: inCard(".export-choice small")[0]?.textContent, unexpected: shown.unexpected })
      .toEqual({
        atOpen: { all: true, list: [], card: OPEN, top: atOpen.top, middle: true },
        list: [{ title: "卷一", open: false, check: "none", chapters: [] },
          { title: "卷二", open: true, check: "mixed", chapters: ["☑ Chapter A", "☐ 第三章"] }],
        card: { sentence: "已选 1 章", button: { text: "导出", disabled: false } },
        topStays: true,
        // 全部稿件 counts each row of the tree, also the Volume with no Chapter.
        counts: "3 卷 4 章",
        unexpected: [],
      });
  } finally {
    style.remove();
    await shown.close();
  }
});

it("selects and clears the Chapters of a Volume, reaches each row with Tab, and sends nothing with nothing selected",
  async () => {
    const shown = await exportPage(() => undefined, VOLUMES);
    try {
      await shown.open();
      range("selected").click();
      await expect.poll(() => listOf().length).toBe(2);
      volumeCheck("卷二")!.click();
      const all = { list: listOf()[1], card: shown.card() };
      volumeCheck("卷二")!.click();
      const none = { list: listOf()[1], card: shown.card(),
        grey: shown.start()?.hasAttribute("data-export-empty") };
      shown.start()?.click();
      await act(async () => {});
      fold("卷一")!.focus();
      const path: (string | null | undefined)[] = [];
      for (let step = 0; step < 6; step += 1) {
        if (step > 0) await userEvent.keyboard("{Tab}");
        const focused = document.activeElement;
        path.push(focused?.getAttribute("aria-label") ?? focused?.closest("label")?.textContent);
      }
      await userEvent.keyboard(" ");
      expect({ all, none, path, afterSpace: listOf()[1], card: shown.card(), selections: shown.selections,
        unexpected: shown.unexpected })
        .toEqual({
          all: { list: { title: "卷二", open: true, check: "checked", chapters: ["☑ Chapter A", "☑ 第三章"] },
            card: { sentence: "已选 2 章", button: { text: "导出", disabled: false } } },
          none: { list: { title: "卷二", open: true, check: "none", chapters: ["☐ Chapter A", "☐ 第三章"] },
            card: { sentence: "还没有选择", button: { text: "导出", disabled: true } }, grey: true },
          path: ["展开 卷一", "卷一", "折叠 卷二", "卷二", "Chapter A", "第三章"],
          afterSpace: { title: "卷二", open: true, check: "mixed", chapters: ["☐ Chapter A", "☑ 第三章"] },
          card: { sentence: "已选 1 章", button: { text: "导出", disabled: false } },
          selections: [],
          unexpected: [],
        });
    } finally {
      await shown.close();
    }
  });

// Each selection is its own command: 重试 of a selection keeps its key, and another selection takes a new key.
it("exports the selected Chapters in the order of the tree, and two selections do not share one command", async () => {
  let posts = 0;
  const shown = await exportPage((method, path) => {
    if (path === EXPORTS && method === "POST") {
      posts += 1;
      if (posts <= 2) throw new TypeError("Failed to fetch");
      return admitted();
    }
    return path === page(EXPORT_A) && method === "GET" ? ready() : undefined;
  }, VOLUMES);
  try {
    await shown.open();
    range("selected").click();
    await expect.poll(() => listOf().length).toBe(2);
    fold("卷一")!.click();
    await expect.poll(() => chapterCheck("第二章")).toBeTruthy();
    chapterCheck("第二章")!.click();
    shown.start()?.click();
    await expect.poll(shown.card).toEqual({ sentence: "这次没有导出成功。", button: { text: "重试", disabled: false } });
    chapterCheck("第二章")!.click();
    shown.start()?.click();
    await expect.poll(shown.card).toBe("closed");
    const [first, retried, other] = shown.keys;
    expect({ selections: shown.selections, sameAtRetry: first === retried, newForOther: other !== first,
      files: await shown.files(), unexpected: shown.unexpected })
      .toEqual({ selections: [[C2, CHAPTER], [C2, CHAPTER], [CHAPTER]], sameAtRetry: true, newForOther: true,
        files: [FILE], unexpected: [] });
  } finally {
    await shown.close();
  }
});

it("keeps the card open with the sentence after a refused selection, and the list shows the tree of that moment",
  async () => {
    let volumes = VOLUMES();
    let posts = 0;
    const shown = await exportPage((method, path) => {
      if (path !== EXPORTS || method !== "POST") return undefined;
      posts += 1;
      // Another tab deleted 第三章 before the command (`crates/storyos-server/src/readable_export.rs`).
      volumes = volumes.map((volume) => ({ ...volume,
        chapters: volume.chapters.filter((chapter) => chapter.chapter_id !== C3) }));
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "export_selection_changed",
        message: "The selected Chapters are not the live Chapters of the Project." }, 422);
    }, () => volumes);
    try {
      await shown.open();
      range("selected").click();
      await expect.poll(() => listOf().length).toBe(2);
      chapterCheck("第三章")!.click();
      shown.start()?.click();
      await expect.poll(() => shown.card()).toEqual({ sentence: "选中的章节有变化，请重新选择。",
        button: { text: "导出", disabled: false } });
      await expect.poll(() => listOf()[1]?.chapters).toEqual(["☑ Chapter A"]);
      expect({ posts, selections: shown.selections, list: listOf(), unexpected: shown.unexpected })
        .toEqual({ posts: 1, selections: [[CHAPTER, C3]],
          list: [{ title: "卷一", open: false, check: "none", chapters: [] },
            { title: "卷二", open: true, check: "checked", chapters: ["☑ Chapter A"] }],
          unexpected: [] });
    } finally {
      await shown.close();
    }
  });

// A change of the choice or of the selection ends the last attempt (#2363): its sentence goes, 导出 shows, and the next
// export is a new command. While the export waits, the choices and the list take no change.
it("ends the last attempt at a change of the choice or of the selection, and takes no change during the export",
  async () => {
    let posts = 0;
    const shown = await exportPage((method, path) => {
      if (path === EXPORTS && method === "POST") {
        posts += 1;
        if (posts <= 4) throw new TypeError("Failed to fetch");
        return admitted();
      }
      return path === page(EXPORT_A) && method === "GET" ? ready() : undefined;
    }, VOLUMES);
    const FAILED = { sentence: "这次没有导出成功。", button: { text: "重试", disabled: false } };
    try {
      await shown.open();
      range("selected").click();
      await expect.poll(() => listOf().length).toBe(2);
      chapterCheck("第三章")!.click();
      shown.start()?.click();
      await expect.poll(shown.card).toEqual(FAILED);
      range("all").click();
      const afterChoice = shown.card();
      range("selected").click();
      await expect.poll(() => listOf().length).toBe(2);
      const back = { card: shown.card(), list: listOf()[1]?.chapters };
      shown.start()?.click();
      await expect.poll(shown.card).toEqual(FAILED);
      chapterCheck("第三章")!.click();
      const afterCheck = shown.card();
      shown.arm((path, method) => path === EXPORTS && method === "POST");
      shown.start()?.click();
      await expect.poll(shown.held.held).toBe(1);
      chapterCheck("Chapter A")!.click();
      volumeCheck("卷一")!.click();
      // The Volume in the middle state keeps its dash.
      volumeCheck("卷二")!.click();
      // A press of a fold symbol opens and closes no Volume.
      fold("卷一")!.click();
      fold("卷二")!.click();
      range("all").click();
      await act(async () => {});
      const during = { card: shown.card(), list: listOf(), selected: range("selected").checked };
      shown.held.release();
      await expect.poll(shown.card).toBe("closed");
      const [first, retried, second, secondRetried, last] = shown.keys;
      expect({ afterChoice, back, afterCheck, during, selections: shown.selections,
        keys: [first === retried, second === secondRetried, second !== first, last !== second],
        files: await shown.files(), unexpected: shown.unexpected })
        .toEqual({
          afterChoice: OPEN,
          back: { card: { sentence: "已选 2 章", button: { text: "导出", disabled: false } },
            list: ["☑ Chapter A", "☑ 第三章"] },
          afterCheck: { sentence: "已选 1 章", button: { text: "导出", disabled: false } },
          during: { card: { ...EXPORTING, sentence: "已选 1 章" }, selected: true,
            list: [{ title: "卷一", open: false, check: "none", chapters: [] },
              { title: "卷二", open: true, check: "mixed", chapters: ["☑ Chapter A", "☐ 第三章"] }] },
          selections: [[CHAPTER, C3], [CHAPTER, C3], [CHAPTER, C3], [CHAPTER, C3], [CHAPTER]],
          keys: [true, true, true, true],
          files: [FILE],
          unexpected: [],
        });
    } finally {
      await shown.close();
    }
  });

// The card can open before the first read of the tree. The list takes its first state when it first shows with the tree.
it("gives the list its first state when it first shows with the tree", async () => {
  const shown = await exportPage(() => undefined, VOLUMES,
    { holdsAtMount: (path, method) => method === "GET" && path === `/api/v1/projects/${PROJECT}/manuscript/tree` });
  try {
    await shown.open();
    range("selected").click();
    await act(async () => {});
    const before = { list: listOf(), card: shown.card() };
    shown.held.release();
    await expect.poll(() => listOf().length).toBe(2);
    expect({ before, list: listOf(), card: shown.card(), unexpected: shown.unexpected }).toEqual({
      before: { list: [], card: { sentence: "还没有选择", button: { text: "导出", disabled: true } } },
      list: [{ title: "卷一", open: false, check: "none", chapters: [] },
        { title: "卷二", open: true, check: "mixed", chapters: ["☑ Chapter A", "☐ 第三章"] }],
      card: { sentence: "已选 1 章", button: { text: "导出", disabled: false } },
      unexpected: [],
    });
  } finally {
    await shown.close();
  }
});

// `owned-command.ts`: after a Challenge rate limit (status 429), the export waits for Retry-After and one second, and
// sends the one retry, as the deletes do. The Server gives a Retry-After of 1 or more; 3 gives a wait of 4000 ms, which
// is not the wait of a header that is absent. The clock of the test ends that wait at once, and the fake refuses each
// Challenge until it ends, so a retry with no wait fails.
it("waits after a Challenge rate limit and then exports", async () => {
  let limited = 0;
  let waited = false;
  const waits: number[] = [];
  const realTimeout = globalThis.setTimeout;
  const clock = vi.spyOn(globalThis, "setTimeout");
  let shown: Awaited<ReturnType<typeof exportPage>> | undefined;
  try {
    clock.mockImplementation((callback, timeout) => {
      if (timeout !== 4000) return realTimeout(callback, timeout);
      waits.push(timeout);
      return realTimeout(() => { waited = true; callback(); }, 0);
    });
    shown = await exportPage((method, path) => {
      if (path === EXPORTS && method === "POST") return admitted();
      return path === page(EXPORT_A) && method === "GET" ? ready() : undefined;
    }, undefined, { challenge: () => {
      if (waited) return undefined;
      limited += 1;
      // `crates/storyos-server/src/lib.rs`: status 429, Retry-After, and the problem `challenge_rate_limited`.
      return new Response(JSON.stringify({ schema_id: "storyos.problem.v1",
        code: "challenge_rate_limited", message: "The command challenge rate limit is exceeded." }),
      { status: 429, headers: { "content-type": "application/json", "retry-after": "3" } });
    } });
    await shown.open();
    shown.start()?.click();
    await expect.poll(shown.card).toBe("closed");
    expect({ limited, waits, posts: shown.keys.length, files: await shown.files(), unexpected: shown.unexpected })
      .toEqual({ limited: 1, waits: [4000], posts: 1, files: [FILE], unexpected: [] });
  } finally {
    clock.mockRestore();
    await shown?.close();
  }
});
