import { defineBrowserCommand } from "@vitest/browser-playwright";
import type { Request, Route } from "playwright";
import type { BrowserCommandContext } from "vitest/node";

import {
  parseAuthorEditSubmissionHoldRequest,
  parseClientSessionCookieRequest,
  parseClipboardPermissionRequest,
  parseReducedMotionRequest,
  parseSystemColoursRequest,
  parseFrameRequestsRequest,
  parseImeCompositionRequest,
  parseProjectReceiptsRequest,
  parseProductionHostRequest,
  parseSettleWorkerOnceRequest,
  parseTestProgressRequest,
  parseTrustedInputRequest,
  storyOSBrowserCommandNames,
} from "./browser-command-contract";
import { settleOnce } from "./acceptance";
import { recordTestProgress } from "./running-reporter";
import { verifyProductionRunEvidence } from "./production-run-evidence-command";
import { verifyProductionChapterSwitchLoad, verifyProductionHostJourney } from "./production-host-command";
import { verifyProductionProseRequest } from "./production-prose-request-command";
import { verifyProductionCapturedMemory } from "./production-captured-memory.ts";

import { verifyProductionComposerControls } from "./production-composer-controls.ts";

import { verifyProductionMultiProposal } from "./production-multi-proposal-command.ts";
import { verifyProductionRemovalProposal } from "./production-removal-proposal-command.ts";
import { verifyProductionAcceptBeforeOpen, verifyProductionAcceptTyping, verifyProductionCandidateConflict, verifyProductionCandidateInput, verifyProductionCandidateUndo,
  verifyProductionParagraphMenu }
  from "./production-paragraph-menu-command.ts";
import { verifyProductionSelectionReference } from "./production-selection-reference-command.ts";
import { verifyProductionResearchJourney } from "./production-research-journey-command.ts";
import { verifyProductionSkillJourney } from "./production-skill-journey-command.ts";
import { verifyProductionEffortJourney } from "./production-effort-journey-command.ts";
import { verifyProductionPlanJourney } from "./production-plan-journey-command.ts";
import { verifyProductionReplacementJourney } from "./production-replacement-journey-command.ts";
import { verifyProductionRunPreviewJourney } from "./production-run-preview-journey-command.ts";
import { verifyProductionSubrunJourney } from "./production-subrun-journey-command.ts";
import { verifyProductionStage9Journey } from "./production-stage9-journey-command.ts";
import { verifyProductionProjectConversations } from "./production-project-conversations-command.ts";
import { verifyProductionMemorySettings } from "./production-memory-settings-command.ts";
import { verifyProductionProjectSettings } from "./production-project-settings-command.ts";
import { verifyProductionStage7Journey } from "./production-stage7-journey-command.ts";
import { verifyProductionAuthorVoiceJourney } from "./production-author-voice-journey-command.ts";
import { verifyProductionStage11Journey } from "./production-stage11-journey-command.ts";
import { verifyProductionHistoryRequests } from "./production-history-requests-command.ts";
import { verifyProductionFirstFrame } from "./production-first-frame-command.ts";
import { assertProjectReceipts } from "./project-receipts.ts";

const CLIENT_SESSION_COOKIE = "storyos_session";
const AUTHOR_EDIT_COMMAND_PATH = /^\/api\/v1\/projects\/[^/]+\/manuscript\/author-edits$/u;
const SET_CURRENT_CHAPTER_PATH = /^\/api\/v1\/projects\/[^/]+\/current-chapter$/u;
const CHAPTER_READ_PATH = /^\/api\/v1\/projects\/[^/]+\/chapters\/[^/]+$/u;

function authorEditCommand(url: URL): boolean {
  return AUTHOR_EDIT_COMMAND_PATH.test(url.pathname);
}

function setCurrentChapterCommand(url: URL): boolean {
  return SET_CURRENT_CHAPTER_PATH.test(url.pathname);
}

function chapterRead(url: URL): boolean {
  return CHAPTER_READ_PATH.test(url.pathname);
}

// The record of the requests of the application frame, from `start` to `read`.
let frameRequests: { readonly requests: string[]; readonly listener: (request: Request) => void } | undefined;

let authorEditHold: {
  readonly release: () => void;
  readonly route: (url: URL) => boolean;
  readonly handler: (route: Route, request: Request) => Promise<void>;
} | undefined;

async function focusedApplicationFrame(context: BrowserCommandContext) {
  const testFrame = await context.frame();
  if (testFrame !== context.page.mainFrame()) {
    for (const frame of [testFrame, ...testFrame.childFrames()]) {
      if (await frame.locator(":focus").count() > 0) return frame;
    }
  }
  throw new Error("the privileged input target must be inside the application frame");
}

const modifier = process.platform === "darwin" ? "Meta" : "Control";
const trustedKeys = {
  backspace: "Backspace",
  cut: `${modifier}+X`,
  delete: "Delete",
  enter: "Enter",
  paste: `${modifier}+V`,
  tab: "Tab",
  move_block_up: "Alt+Shift+ArrowUp",
  move_block_down: "Alt+Shift+ArrowDown",
  retype_block: `${modifier}+Alt+1`,
  paragraph_menu: `${modifier}+Slash`,
  select_all: `${modifier}+A`,
  undo_latest_author_action: `${modifier}+Z`,
} as const;

/** The test frame or its application frame, whichever has `selector`. */
async function frameWith(context: BrowserCommandContext, selector: string) {
  const testFrame = await context.frame();
  for (const frame of [testFrame, ...testFrame.childFrames()]) {
    if (await frame.locator(selector).count() > 0) return frame;
  }
  throw new Error(`no frame holds ${selector}`);
}
const editorFrame = (context: BrowserCommandContext) => frameWith(context, "[data-manuscript-editor]");

export const storyOSBrowserCommands = {
  [storyOSBrowserCommandNames.authorEditSubmissionHold]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      const request = parseAuthorEditSubmissionHoldRequest(value);
      if (request.action !== "release") {
        if (authorEditHold !== undefined) throw new Error("Author Edit submissions are already held");
        const reading = request.action === "hold_chapter_read";
        const current = request.action !== "hold" && !reading;
        const losing = request.action === "lose_set_current_chapter";
        let lost = 0;
        const routed = reading ? chapterRead : current ? setCurrentChapterCommand : authorEditCommand;
        const heldMethod = reading ? "GET" : current ? "PUT" : "POST";
        let release = (): void => undefined;
        const released = new Promise<void>((resolve) => {
          release = resolve;
        });
        const orchestrator = context.page.mainFrame();
        const handler = async (route: Route, held: Request): Promise<void> => {
          if (losing && lost < 2 && held.method() === "PUT" && held.frame() !== orchestrator) {
            lost += 1;
            // The Server gets the request and answers, and the page gets a network failure.
            await route.fetch();
            await route.abort("failed");
            return;
          }
          if (!losing && held.method() === heldMethod && held.frame() !== orchestrator) {
            // The test waits for this count before its next step.
            if (current || reading) {
              await held.frame().evaluate(() => {
                const root = document.documentElement;
                root.dataset.storyosHeldRequests = String(Number(root.dataset.storyosHeldRequests ?? "0") + 1);
              });
            }
            await released;
          }
          // A reload aborts a held request, and Playwright then refuses to continue it.
          await route.continue().catch(() => undefined);
        };
        authorEditHold = { release, route: routed, handler };
        await context.page.route(routed, handler);
        return { kind: "author_edit_submission_hold_updated" } as const;
      }
      const hold = authorEditHold;
      authorEditHold = undefined;
      if (hold !== undefined) {
        hold.release();
        await context.page.unroute(hold.route, hold.handler);
      }
      return { kind: "author_edit_submission_hold_updated" } as const;
    },
  ),
  [storyOSBrowserCommandNames.frameRequests]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      const request = parseFrameRequestsRequest(value);
      const earlier = frameRequests;
      frameRequests = undefined;
      if (earlier !== undefined) context.page.off("request", earlier.listener);
      if (request.action === "read") {
        if (earlier === undefined) throw new Error("the requests of the application frame have no record");
        return { kind: "frame_requests_recorded", requests: earlier.requests } as const;
      }
      // The test frame and the orchestrator also load files, so the record has only the frames that they hold.
      const orchestrator = context.page.mainFrame();
      const testFrame = await context.frame();
      const requests: string[] = [];
      const listener = (started: Request) => {
        const frame = started.frame();
        if (frame !== orchestrator && frame !== testFrame) {
          requests.push(`${started.method()} ${new URL(started.url()).pathname}`);
        }
      };
      frameRequests = { requests, listener };
      context.page.on("request", listener);
      return { kind: "frame_requests_recorded", requests: [] } as const;
    },
  ),
  [storyOSBrowserCommandNames.settleWorkerOnce]: defineBrowserCommand<[request: unknown]>(
    async (_context, value) => {
      parseSettleWorkerOnceRequest(value);
      await settleOnce();
      return { kind: "worker_settled" } as const;
    },
  ),
  [storyOSBrowserCommandNames.projectReceipts]: defineBrowserCommand<[request: unknown]>(
    async (_context, value) => {
      const request = parseProjectReceiptsRequest(value);
      await assertProjectReceipts([request.projectId], {
        projects: 1,
        receipts: request.receipts,
        kinds: request.kinds,
        ...(request.authorActions === undefined ? {} : { authorActions: request.authorActions }),
        ...(request.lastResults === undefined ? {} : { lastResults: request.lastResults }),
      });
      return { kind: "project_receipts_verified" } as const;
    },
  ),
  [storyOSBrowserCommandNames.productionHost]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      const request = parseProductionHostRequest(value);
      if (request.scenario === "composer_controls") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionComposerControls(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "multi_proposal") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionMultiProposal(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "paragraph_menu") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionParagraphMenu(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "candidate_input") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionCandidateInput(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "candidate_undo") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionCandidateUndo(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "accept_typing") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionAcceptTyping(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "accept_before_open") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionAcceptBeforeOpen(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "candidate_conflict") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionCandidateConflict(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "removal_proposal") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionRemovalProposal(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "selection_reference") {
        if (process.env.STORYOS_DEV_SERVER === undefined) throw new Error("Packaged Server required");
        await verifyProductionSelectionReference(context.context, process.env.STORYOS_DEV_SERVER);
      } else if (request.scenario === "research_journey") {
        await verifyProductionResearchJourney(context.context);
      } else if (request.scenario === "skill_journey") {
        await verifyProductionSkillJourney(context.context);
      } else if (request.scenario === "plan_journey") {
        await verifyProductionPlanJourney(context.context);
      } else if (request.scenario === "replacement_journey") {
        await verifyProductionReplacementJourney(context.context);
      } else if (request.scenario === "subrun_journey") {
        await verifyProductionSubrunJourney(context.context);
      } else if (request.scenario === "run_preview_journey") {
        await verifyProductionRunPreviewJourney(context.context);
      } else if (request.scenario === "stage9_journey") {
        await verifyProductionStage9Journey(context.context);
      } else if (request.scenario === "project_conversations") {
        await verifyProductionProjectConversations(context.context);
      } else if (request.scenario === "project_settings") {
        await verifyProductionProjectSettings(context.context);
      } else if (request.scenario === "memory_settings_journey") {
        await verifyProductionMemorySettings(context.context);
      } else if (request.scenario === "stage7_journey") {
        await verifyProductionStage7Journey(context.context);
      } else if (request.scenario === "author_voice_journey") {
        await verifyProductionAuthorVoiceJourney(context.context);
      } else if (request.scenario === "stage11_journey") {
        await verifyProductionStage11Journey(context.context);
      } else if (request.scenario === "history_requests") {
        await verifyProductionHistoryRequests(context.context);
      } else if (request.scenario === "first_frame") {
        await verifyProductionFirstFrame(context.context);
      } else if (request.scenario === "effort_journey") {
        await verifyProductionEffortJourney(context.context);
      } else if (request.scenario === "chapter_switch_load" || request.scenario === "chapter_switch_load_outcome") {
        await verifyProductionChapterSwitchLoad(context.context,
          request.scenario === "chapter_switch_load" ? "clock" : "response");
      } else if (request.scenario === "run_evidence") {
        await verifyProductionRunEvidence(context.context);
      } else if (request.scenario === "captured_memory") {
        await verifyProductionCapturedMemory(context.context);
      } else if (request.scenario === "prose_request" || request.scenario === "first_owner_edit" || request.scenario === "conflicted_proposal") {
        await verifyProductionProseRequest(context.context, request.scenario);
      } else {
        await verifyProductionHostJourney(context.context);
      }
      return { kind: "production_host_verified" } as const;
    },
  ),
  [storyOSBrowserCommandNames.imeComposition]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      const request = parseImeCompositionRequest(value);
      await focusedApplicationFrame(context);
      const session = await context.context.newCDPSession(context.page);
      try {
        await session.send("Input.imeSetComposition", "operation" in request
          ? { text: "", selectionStart: 0, selectionEnd: 0 } : request);
      } finally {
        await session.detach();
      }
      return { kind: "ime_composition_applied" } as const;
    },
  ),
  [storyOSBrowserCommandNames.trustedInput]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      const request = parseTrustedInputRequest(value);
      if (request.operation === "click_block_end" || request.operation === "click_block_start") {
        const block = (await editorFrame(context)).locator("[data-manuscript-editor] > :is(p, h1)").nth(request.block);
        // A click just to the right of the last character puts the caret at the end. A click on the left quarter of the
        // first character puts it at the start. The key comes with no wait (#1914).
        const measure = () => block.evaluate((element, atStart) => {
          const box = element.getBoundingClientRect();
          const range = element.ownerDocument.createRange();
          const text = element.firstChild;
          if (!atStart) {
            range.selectNodeContents(element);
            const end = [...range.getClientRects()].at(-1) ?? box;
            return { x: end.right - box.left + 2, y: (end.top + end.bottom) / 2 - box.top, width: box.width };
          }
          if (text?.nodeType !== Node.TEXT_NODE || text.textContent === "") {
            return { x: 2, y: box.height / 2, width: box.width };
          }
          range.setStart(text, 0);
          range.setEnd(text, 1);
          const first = range.getBoundingClientRect();
          return { x: first.left - box.left + first.width / 4, y: (first.top + first.bottom) / 2 - box.top,
            width: box.width };
        }, request.operation === "click_block_start");
        // The page can replace the block during a measurement, and the old block has no size. Each one finds the block again.
        let point = await measure();
        for (let again = 0; point.width === 0 && again < 250; again += 1) {
          await new Promise((resolve) => { setTimeout(resolve, 20); });
          point = await measure();
        }
        if (point.width === 0) throw new Error(`the manuscript block ${request.block} has no size`);
        // The test frame can be scaled, and a click position is in the pixels of the page, not of the element.
        const scale = ((await block.boundingBox())?.width ?? point.width) / point.width;
        const position = { x: point.x * scale, y: point.y * scale };
        await block.click({ position });
        if (request.key !== undefined) await context.page.keyboard.press(trustedKeys[request.key]);
        return { kind: "trusted_input_applied" } as const;
      }
      if (request.operation === "pointer_move") {
        const frame = await frameWith(context, request.selector);
        // The test frame can be scaled, and the mouse has the pixels of the page.
        const box = await (await frame.frameElement()).boundingBox();
        const width = await frame.evaluate(() => innerWidth);
        if (box === null) throw new Error("the test frame has no box");
        const scale = box.width / width;
        await context.page.mouse.move(box.x + request.x * scale, box.y + request.y * scale);
        return { kind: "trusted_input_applied" } as const;
      }
      if (request.operation === "pointer_down") {
        // The position is in page pixels, as the box of Playwright is: on the element, and not on a symbol in it.
        const element = (await frameWith(context, request.selector)).locator(request.selector).first();
        const box = await element.boundingBox();
        if (box === null) throw new Error(`no box for ${request.selector}`);
        await element.hover({ position: { x: Math.min(3, box.width / 2), y: box.height / 2 } });
        await context.page.mouse.down({ button: request.right === true ? "right" : "left" });
        return { kind: "trusted_input_applied" } as const;
      }
      if (request.operation === "pointer_up") {
        await context.page.mouse.up({ button: request.right === true ? "right" : "left" });
        return { kind: "trusted_input_applied" } as const;
      }
      await focusedApplicationFrame(context);
      if (request.operation === "space_down" || request.operation === "space_up") {
        await context.page.keyboard[request.operation === "space_down" ? "down" : "up"]("Space");
        return { kind: "trusted_input_applied" } as const;
      }
      if (request.operation === "insert_text") {
        await context.page.keyboard.insertText(request.text);
      } else {
        await context.page.keyboard.press(trustedKeys[request.operation]);
      }
      return { kind: "trusted_input_applied" } as const;
    },
  ),
  [storyOSBrowserCommandNames.testProgress]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      recordTestProgress(context.testPath ?? "", parseTestProgressRequest(value));
      return { kind: "test_progress_recorded" } as const;
    },
  ),
  [storyOSBrowserCommandNames.clipboardPermission]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      const request = parseClipboardPermissionRequest(value);
      if (request.action === "grant") {
        const origin = new URL(context.page.url()).origin;
        await context.context.grantPermissions(
          ["clipboard-read", "clipboard-write"],
          { origin },
        );
        return { kind: "clipboard_permission_updated" } as const;
      }
      await context.context.clearPermissions();
      return { kind: "clipboard_permission_updated" } as const;
    },
  ),
  [storyOSBrowserCommandNames.reducedMotion]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      await context.page.emulateMedia(parseReducedMotionRequest(value));
      return { kind: "reduced_motion_updated" } as const;
    },
  ),
  // The browser loses its network and gets it back, as when the computer does.
  [storyOSBrowserCommandNames.networkLoss]: defineBrowserCommand(async (context) => {
    await context.context.setOffline(true);
    await context.context.setOffline(false);
  }),
  [storyOSBrowserCommandNames.systemColours]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      await context.page.emulateMedia({ colorScheme: parseSystemColoursRequest(value).colours });
      return { kind: "system_colours_updated" } as const;
    },
  ),
  [storyOSBrowserCommandNames.clientSessionCookie]: defineBrowserCommand<[request: unknown]>(
    async (context, value) => {
      const request = parseClientSessionCookieRequest(value);
      if (request.action === "clear") {
        await context.context.clearCookies({ name: CLIENT_SESSION_COOKIE });
        return { kind: "client_session_cookie_updated" } as const;
      }
      const origin = new URL(context.page.url()).origin;
      await context.context.addCookies([{
        httpOnly: true,
        name: CLIENT_SESSION_COOKIE,
        sameSite: "Strict",
        secure: origin.startsWith("https:"),
        url: `${origin}/`,
        value: request.value,
      }]);
      return { kind: "client_session_cookie_updated" } as const;
    },
  ),
};
