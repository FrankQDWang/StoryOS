import { commands } from "vitest/browser";

import {
  type AuthorEditSubmissionHoldRequest,
  type ClientSessionCookieRequest,
  type ClientSessionCookieResult,
  type ClipboardPermissionRequest,
  type ClipboardPermissionResult,
  type ReducedMotionRequest,
  type ReducedMotionResult,
  type SystemColoursRequest,
  type SystemColoursResult,
  type FrameRequestsRequest,
  type ImeCompositionRequest,
  type ImeCompositionResult,
  type ProjectReceiptsRequest,
  type ProductionHostRequest,
  type ProductionHostResult,
  type TestProgressRequest,
  type TestProgressResult,
  type TrustedInputRequest,
  type TrustedInputResult,
  parseAuthorEditSubmissionHoldResult,
  parseClientSessionCookieResult,
  parseClipboardPermissionResult,
  parseReducedMotionResult,
  parseSystemColoursResult,
  parseFrameRequestsResult,
  parseImeCompositionResult,
  parseProjectReceiptsResult,
  parseProductionHostResult,
  parseSettleWorkerOnceResult,
  parseTestProgressResult,
  parseTrustedInputResult,
  storyOSBrowserCommandNames,
} from "./browser-command-contract";

async function invokeStoryOSCommand(name: string, request: unknown): Promise<unknown> {
  const command: unknown = Reflect.get(commands, name);
  if (typeof command !== "function") {
    throw new Error(`StoryOS Browser Command ${name} is unavailable`);
  }
  const result: unknown = await Reflect.apply(command, commands, [request]);
  return result;
}

export async function applyImeComposition(
  request: ImeCompositionRequest,
): Promise<ImeCompositionResult> {
  return parseImeCompositionResult(
    await invokeStoryOSCommand(storyOSBrowserCommandNames.imeComposition, request),
  );
}

/**
 * While held, the Author Edit command requests of the page wait and do not reach the Server. With
 * `hold_set_current_chapter`, the Set Current Chapter command requests wait, and `data-storyos-held-requests` on the
 * root element of the application frame counts them. With `lose_set_current_chapter`, the Server gets the next two Set
 * Current Chapter command requests, and the page gets no response to them.
 */
export async function updateAuthorEditSubmissionHold(
  request: AuthorEditSubmissionHoldRequest,
): Promise<void> {
  parseAuthorEditSubmissionHoldResult(
    await invokeStoryOSCommand(storyOSBrowserCommandNames.authorEditSubmissionHold, request),
  );
}

export async function applyTrustedInput(
  request: TrustedInputRequest,
): Promise<TrustedInputResult> {
  return parseTrustedInputResult(
    await invokeStoryOSCommand(storyOSBrowserCommandNames.trustedInput, request),
  );
}

export async function recordTestProgress(request: TestProgressRequest): Promise<TestProgressResult> {
  return parseTestProgressResult(await invokeStoryOSCommand(storyOSBrowserCommandNames.testProgress, request));
}

export async function updateReducedMotion(request: ReducedMotionRequest): Promise<ReducedMotionResult> {
  return parseReducedMotionResult(await invokeStoryOSCommand(storyOSBrowserCommandNames.reducedMotion, request));
}

/** Takes the network from the browser and gives it back. */
export async function loseNetwork(): Promise<void> {
  await invokeStoryOSCommand(storyOSBrowserCommandNames.networkLoss, undefined);
}

/** Gives the browser a system with light or with dark colours. */
export async function updateSystemColours(request: SystemColoursRequest): Promise<SystemColoursResult> {
  return parseSystemColoursResult(await invokeStoryOSCommand(storyOSBrowserCommandNames.systemColours, request));
}

export async function updateClipboardPermission(
  request: ClipboardPermissionRequest,
): Promise<ClipboardPermissionResult> {
  return parseClipboardPermissionResult(
    await invokeStoryOSCommand(storyOSBrowserCommandNames.clipboardPermission, request),
  );
}

export async function updateClientSessionCookie(
  request: ClientSessionCookieRequest,
): Promise<ClientSessionCookieResult> {
  return parseClientSessionCookieResult(
    await invokeStoryOSCommand(storyOSBrowserCommandNames.clientSessionCookie, request),
  );
}

export async function verifyProductionHost(
  request: ProductionHostRequest,
): Promise<ProductionHostResult> {
  return parseProductionHostResult(
    await invokeStoryOSCommand(storyOSBrowserCommandNames.productionHost, request),
  );
}

/**
 * `start` records each request of the application frame when it starts, as its method and its path. `read` ends the
 * record and gives its requests in their order.
 */
export async function recordFrameRequests(request: FrameRequestsRequest): Promise<readonly string[]> {
  return parseFrameRequestsResult(
    await invokeStoryOSCommand(storyOSBrowserCommandNames.frameRequests, request),
  ).requests;
}

export async function settleWorkerOnce(): Promise<void> {
  parseSettleWorkerOnceResult(
    await invokeStoryOSCommand(storyOSBrowserCommandNames.settleWorkerOnce, {}),
  );
}

export async function assertPageProjectReceipts(request: ProjectReceiptsRequest): Promise<void> {
  parseProjectReceiptsResult(
    await invokeStoryOSCommand(storyOSBrowserCommandNames.projectReceipts, request),
  );
}
