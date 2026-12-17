import { act } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import exportedFixture from "../../../../generated/golden-wire/storyos-public-release-1/export-human-readable-manuscript.json";
import readyExportFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-human-readable-manuscript-export.json";
import assistanceFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-project-assistance.json";
import openProposalsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-chapter-open-proposals.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { HISTORICAL_ACKNOWLEDGEMENT_MESSAGE } from "../../src/historical-acknowledgement.ts";
import { exportFileName } from "../../src/manuscript-readable-export.tsx";
import { captureDownloads } from "../support/download-capture.ts";
import { heldRequests, recordPages } from "./at-click-support.ts";
import {
  closeOpenedChapter,
  historicalProblem,
  mountApp,
  openedChapterRoute,
  recordingFetch,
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
 * page go into `files`, and `keys` has the idempotency key of each export command.
 */
async function exportPage(route: Route) {
  const scenario = createBrowserScenario();
  const chapters = [{ chapter_id: CHAPTER, title: "Chapter A", order: "1" }];
  const unexpected: string[] = [];
  const { fetchImpl, methods } = recordingFetch(openedChapterRoute(scenario, "2", chapters, (method, path) => {
    // `manuscript_statistics.rs`: the Server gives 503 while the statistics projection is not ready.
    if (method === "GET" && path === `/api/v1/projects/${PROJECT}/manuscript/statistics`) {
      return jsonResponse({ schema_id: "storyos.problem.v1", code: "projection_not_ready",
        message: "The required statistics projection watermark is not ready." }, 503);
    }
    const answer = path.startsWith(EXPORTS) ? route(method, path) : WORKSPACE_READS[`${method} ${path}`]?.();
    if (answer === undefined) unexpected.push(`${method} ${path}`);
    return answer;
  }));
  const keys: (string | null)[] = [];
  const keyed: typeof fetch = (input, init) => {
    const path = new URL(input instanceof Request ? input.url : input).pathname;
    if (path === EXPORTS && init?.method === "POST") keys.push(new Headers(init.headers).get("idempotency-key"));
    return fetchImpl(input, init);
  };
  // The open of the page also sends a Challenge, so the hold starts at `arm`.
  let holds: ((path: string, method: string) => boolean) | undefined;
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
  const cancel = () => dialog()?.querySelector<HTMLButtonElement>(".export-cancel") ?? null;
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
  return { root: loaded.root, methods, unexpected, answered, held, keys, entry, dialog, start, cancel, card, files,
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

// The Server admits an export with 202.
const admitted = (exportId = EXPORT_A) => jsonResponse(JSON.parse(JSON.stringify(forProject(exportedFixture))
  .replaceAll(EXPORT_A, exportId)), 202);
const ready = (exportId = EXPORT_A) => jsonResponse({ ...forProject(readyExportFixture), export_id: exportId });
const { content_sha256: _sha, manuscript_utf8: _text, ...pageFields } = forProject(readyExportFixture);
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
      : late.then(() => jsonResponse({ ...forProject(readyExportFixture), manuscript_utf8: "late" }));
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
      .toEqual({ text: "保存为一个文本文件，下载到这台电脑。全部稿件1 卷 1 章", checked: 1, radios: 1, unexpected: [] });
  } finally {
    await shown.close();
  }
});

it("names the file with the Project title, with _ for each character that a file name cannot have", () => {
  expect(exportFileName("雾/尽\\时:与*月?同\"归<一>|\u0007\u009f卷")).toBe("雾_尽_时_与_月_同_归_一____卷.txt");
});
