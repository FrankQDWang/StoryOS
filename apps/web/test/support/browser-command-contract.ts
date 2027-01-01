export const storyOSBrowserCommandNames = {
  authorEditSubmissionHold: "storyosAuthorEditSubmissionHold",
  clipboardPermission: "storyosClipboardPermission",
  clientSessionCookie: "storyosClientSessionCookie",
  frameRequests: "storyosFrameRequests",
  imeComposition: "storyosImeComposition",
  networkLoss: "storyosNetworkLoss",
  projectReceipts: "storyosProjectReceipts",
  reducedMotion: "storyosReducedMotion",
  systemColours: "storyosSystemColours",
  trustedInput: "storyosTrustedInput",
  productionHost: "storyosProductionHost",
  settleWorkerOnce: "storyosSettleWorkerOnce",
  testProgress: "storyosTestProgress",
} as const;

export type ImeCompositionRequest = { readonly operation: "cancel" } | {
  /** With none, the composition goes to the selection, as a real input method does. */
  readonly replacementEnd?: number;
  readonly replacementStart?: number;
  readonly selectionEnd: number;
  readonly selectionStart: number;
  readonly text: string;
}

type TrustedKey = "backspace" | "cut" | "delete" | "enter" | "paste" | "tab"
  | "move_block_up" | "move_block_down" | "retype_block" | "paragraph_menu" | "select_all" | "undo_latest_author_action";

/**
 * `click_block_end` and `click_block_start` click at the end or at the start of the manuscript block at `block`, then
 * press `key` at once when the request has one. `pointer_down` moves the mouse 3 page px inside the left edge of the first element of `selector`
 * in the test frame, at the middle of its height, and presses its button, or the right button with `right`. `pointer_up` releases that button where the
 * mouse is. `pointer_move` moves the mouse to a place of the window of the frame that has `selector`. `space_down` and `space_up` press and release Space on the focused element, so a test can change the page
 * between the two halves of a press.
 */
export type TrustedInputRequest =
  | Readonly<{ operation: TrustedKey }>
  | Readonly<{ operation: "pointer_down"; selector: string; right?: true }>
  | Readonly<{ operation: "pointer_move"; selector: string; x: number; y: number }>
  | Readonly<{ operation: "pointer_up"; right?: true }>
  | Readonly<{ operation: "space_down" | "space_up" }>
  | Readonly<{ operation: "insert_text"; text: string }>
  | Readonly<{ operation: "click_block_end" | "click_block_start"; block: number; key?: TrustedKey }>;

export type ClipboardPermissionRequest = Readonly<{ action: "clear" | "grant" }>;

export type ClientSessionCookieRequest =
  | Readonly<{ action: "clear" }>
  | Readonly<{ action: "set"; value: string }>;

export type ImeCompositionResult = Readonly<{ kind: "ime_composition_applied" }>;
export type TrustedInputResult = Readonly<{ kind: "trusted_input_applied" }>;
export type ClipboardPermissionResult = Readonly<{ kind: "clipboard_permission_updated" }>;
/** The `prefers-reduced-motion` value of the page. */
export type ReducedMotionRequest = Readonly<{ reducedMotion: "reduce" | "no-preference" }>;
export type ReducedMotionResult = Readonly<{ kind: "reduced_motion_updated" }>;
export type SystemColoursRequest = Readonly<{ colours: "light" | "dark" }>;
export type SystemColoursResult = Readonly<{ kind: "system_colours_updated" }>;
export type TestProgressRequest = Readonly<{ step: "start" | "end"; id: string; name: string }>;
export type TestProgressResult = Readonly<{ kind: "test_progress_recorded" }>;
export type ClientSessionCookieResult = Readonly<{ kind: "client_session_cookie_updated" }>;
/**
 * `hold_set_current_chapter` holds the Set Current Chapter command requests in place of the Author Edit commands, and
 * `hold_chapter_read` holds the Chapter reads (`GET .../chapters/<id>`). With `lose_set_current_chapter`, the Server
 * gets the next two Set Current Chapter command requests, and their responses do not arrive.
 */
export type AuthorEditSubmissionHoldRequest = Readonly<{
  action: "hold" | "hold_set_current_chapter" | "hold_chapter_read" | "lose_set_current_chapter"
    | "release";
}>;
type AuthorEditSubmissionHoldResult = Readonly<{
  kind: "author_edit_submission_hold_updated";
}>;
export type ProductionHostRequest = Readonly<{
  scenario: "open_edit_reload_two_pages" | "prose_request" | "first_owner_edit"
    | "conflicted_proposal" | "run_evidence" | "captured_memory" | "multi_proposal" | "removal_proposal" | "paragraph_menu" | "candidate_input" | "candidate_undo" | "accept_typing" | "accept_before_open" | "candidate_conflict" | "composer_controls"
    | "selection_reference" | "research_journey" | "skill_journey" | "plan_journey" | "replacement_journey" | "subrun_journey" | "run_preview_journey" | "stage9_journey" | "project_conversations" | "project_settings"
    | "memory_settings_journey" | "stage7_journey" | "author_voice_journey" | "stage11_journey" | "effort_journey"
    | "chapter_switch_load" | "chapter_switch_load_outcome"
    | "history_requests" | "first_frame";
}>;
export type ProductionHostResult = Readonly<{ kind: "production_host_verified" }>;
/** The expected Receipts of one Project. `listed` counts only the command kinds of `receipts`. */
export type ProjectReceiptsRequest = Readonly<{
  projectId: string;
  receipts: Readonly<Record<string, number>>;
  kinds: "all" | "listed";
  authorActions?: number;
  /** The result kind and the resulting heads of the last Receipts of the one listed command kind, in their order. */
  lastResults?: readonly Readonly<{ result: string; heads: readonly string[] }>[];
}>;

function exactObject(value: unknown, keys: readonly string[], label: string): object {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError(`${label} must be an object`);
  }
  const actualKeys = Object.keys(value).sort();
  const expectedKeys = [...keys].sort();
  if (
    actualKeys.length !== expectedKeys.length
    || actualKeys.some((key, index) => key !== expectedKeys[index])
  ) {
    throw new TypeError(`${label} has unsupported fields`);
  }
  return value;
}

function property(value: object, key: string): unknown {
  return Reflect.get(value, key);
}

function boundedText(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > 1_048_576) {
    throw new TypeError(`${label} must be a bounded string`);
  }
  return value;
}

function boundedIndex(value: unknown, maximum: number, label: string): number {
  if (!Number.isSafeInteger(value) || typeof value !== "number" || value < 0 || value > maximum) {
    throw new TypeError(`${label} must be a valid text index`);
  }
  return value;
}

export function parseImeCompositionRequest(value: unknown): ImeCompositionRequest {
  if (typeof value === "object" && value !== null && property(value, "operation") === "cancel") {
    exactObject(value, ["operation"], "IME cancellation request");
    return { operation: "cancel" };
  }
  const replaces = typeof value === "object" && value !== null && "replacementStart" in value;
  const request = exactObject(value, [...replaces ? ["replacementEnd", "replacementStart"] : [], "selectionEnd",
    "selectionStart", "text"], "IME composition request");
  const text = boundedText(property(request, "text"), "IME composition text");
  const replacement = !replaces ? {} : {
    replacementStart: boundedIndex(property(request, "replacementStart"), 1_048_576, "IME replacement start"),
    replacementEnd: boundedIndex(property(request, "replacementEnd"), 1_048_576, "IME replacement end"),
  };
  const selectionStart = boundedIndex(
    property(request, "selectionStart"),
    text.length,
    "IME selection start",
  );
  const selectionEnd = boundedIndex(
    property(request, "selectionEnd"),
    text.length,
    "IME selection end",
  );
  if ((replacement.replacementStart ?? 0) > (replacement.replacementEnd ?? 0) || selectionStart > selectionEnd) {
    throw new TypeError("IME composition ranges must be ordered");
  }
  return { ...replacement, selectionEnd, selectionStart, text };
}

/** True for `right: true`. Each other value of `right` is not in the contract. */
function rightOf(value: object): boolean {
  if (!("right" in value)) return false;
  if (value.right !== true) throw new TypeError("trusted input right must be true");
  return true;
}

export function parseTrustedInputRequest(value: unknown): TrustedInputRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("trusted input request must be an object");
  }
  const operation = property(value, "operation");
  if (operation === "insert_text") {
    const request = exactObject(value, ["operation", "text"], "trusted input request");
    return {
      operation,
      text: boundedText(property(request, "text"), "trusted input text"),
    };
  }
  if (operation === "pointer_down") {
    const right = rightOf(value);
    const request = exactObject(value, ["operation", ...right ? ["right"] : [], "selector"], "trusted input request");
    return { operation, selector: boundedText(property(request, "selector"), "trusted input selector"), ...right ? { right } : {} };
  }
  if (operation === "pointer_move") {
    const request = exactObject(value, ["operation", "selector", "x", "y"], "trusted input request");
    const [x, y] = [property(request, "x"), property(request, "y")];
    if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) throw new TypeError("trusted input place must have two numbers");
    return { operation, selector: boundedText(property(request, "selector"), "trusted input selector"), x, y };
  }
  if (operation === "pointer_up") {
    const right = rightOf(value);
    exactObject(value, ["operation", ...right ? ["right"] : []], "trusted input request");
    return { operation, ...right ? { right } : {} };
  }
  if (operation === "space_down" || operation === "space_up") {
    exactObject(value, ["operation"], "trusted input request");
    return { operation };
  }
  if (operation === "click_block_end" || operation === "click_block_start") {
    const keyed = typeof value === "object" && value !== null && "key" in value;
    const request = exactObject(value, keyed ? ["operation", "block", "key"] : ["operation", "block"],
      "trusted input request");
    const block = boundedIndex(property(request, "block"), 1_048_576, "trusted input block");
    return keyed ? { operation, block, key: trustedKey(property(request, "key")) } : { operation, block };
  }
  exactObject(value, ["operation"], "trusted input request");
  return { operation: trustedKey(operation) };
}

function trustedKey(value: unknown): TrustedKey {
  if (value === "backspace" || value === "cut" || value === "delete"
    || value === "enter" || value === "paste" || value === "tab"
    || value === "move_block_up" || value === "move_block_down"
    || value === "retype_block" || value === "paragraph_menu" || value === "select_all"
    || value === "undo_latest_author_action") {
    return value;
  }
  throw new TypeError("trusted input operation is unsupported");
}

export function parseClipboardPermissionRequest(value: unknown): ClipboardPermissionRequest {
  const request = exactObject(value, ["action"], "clipboard permission request");
  const action = property(request, "action");
  if (action !== "clear" && action !== "grant") {
    throw new TypeError("clipboard permission action is unsupported");
  }
  return { action };
}

export function parseReducedMotionRequest(value: unknown): ReducedMotionRequest {
  const request = exactObject(value, ["reducedMotion"], "reduced motion request");
  const reducedMotion = property(request, "reducedMotion");
  if (reducedMotion !== "reduce" && reducedMotion !== "no-preference") {
    throw new TypeError("reduced motion value is unsupported");
  }
  return { reducedMotion };
}

export function parseSystemColoursRequest(value: unknown): SystemColoursRequest {
  const colours = property(exactObject(value, ["colours"], "system colours request"), "colours");
  if (colours !== "light" && colours !== "dark") throw new TypeError("system colours value is unsupported");
  return { colours };
}

export function parseClientSessionCookieRequest(value: unknown): ClientSessionCookieRequest {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new TypeError("Client Session cookie request must be an object");
  }
  const action = property(value, "action");
  if (action === "clear") {
    exactObject(value, ["action"], "Client Session cookie request");
    return { action };
  }
  if (action === "set") {
    const request = exactObject(value, ["action", "value"], "Client Session cookie request");
    const sessionValue = boundedText(property(request, "value"), "Client Session cookie value");
    if (sessionValue.length === 0 || /[\u0000-\u0020;,\u007f]/u.test(sessionValue)) {
      throw new TypeError("Client Session cookie value is invalid");
    }
    return { action, value: sessionValue };
  }
  throw new TypeError("Client Session cookie action is unsupported");
}

function parseResult<Kind extends string>(
  value: unknown,
  kind: Kind,
  label: string,
): Readonly<{ kind: Kind }> {
  const result = exactObject(value, ["kind"], `${label} result`);
  if (property(result, "kind") !== kind) {
    throw new TypeError(`${label} result is invalid`);
  }
  return { kind };
}

export function parseImeCompositionResult(value: unknown): ImeCompositionResult {
  return parseResult(value, "ime_composition_applied", "IME composition");
}

export function parseTrustedInputResult(value: unknown): TrustedInputResult {
  return parseResult(value, "trusted_input_applied", "trusted input");
}

export function parseClipboardPermissionResult(value: unknown): ClipboardPermissionResult {
  return parseResult(value, "clipboard_permission_updated", "clipboard permission");
}

export function parseReducedMotionResult(value: unknown): ReducedMotionResult {
  return parseResult(value, "reduced_motion_updated", "reduced motion");
}

export function parseSystemColoursResult(value: unknown): SystemColoursResult {
  return parseResult(value, "system_colours_updated", "system colours");
}

export function parseTestProgressRequest(value: unknown): TestProgressRequest {
  const request = exactObject(value, ["id", "name", "step"], "test progress request");
  const step = property(request, "step");
  if (step !== "start" && step !== "end") throw new TypeError("test progress step is unsupported");
  return { step, id: boundedText(property(request, "id"), "test ID"),
    name: boundedText(property(request, "name"), "test name") };
}

export function parseTestProgressResult(value: unknown): TestProgressResult {
  return parseResult(value, "test_progress_recorded", "test progress");
}

export function parseClientSessionCookieResult(value: unknown): ClientSessionCookieResult {
  return parseResult(value, "client_session_cookie_updated", "Client Session cookie");
}

export function parseAuthorEditSubmissionHoldRequest(
  value: unknown,
): AuthorEditSubmissionHoldRequest {
  const request = exactObject(value, ["action"], "Author Edit submission hold request");
  const action = property(request, "action");
  if (action !== "hold" && action !== "hold_set_current_chapter" && action !== "hold_chapter_read"
    && action !== "lose_set_current_chapter" && action !== "release") {
    throw new TypeError("Author Edit submission hold action is unsupported");
  }
  return { action };
}

export function parseAuthorEditSubmissionHoldResult(
  value: unknown,
): AuthorEditSubmissionHoldResult {
  return parseResult(
    value,
    "author_edit_submission_hold_updated",
    "Author Edit submission hold",
  );
}

export function parseProductionHostRequest(value: unknown): ProductionHostRequest {
  const request = exactObject(value, ["scenario"], "production host request");
  const scenario = property(request, "scenario");
  if (scenario !== "open_edit_reload_two_pages" && scenario !== "prose_request" && scenario !== "first_owner_edit" && scenario !== "conflicted_proposal" && scenario !== "run_evidence" && scenario !== "captured_memory" && scenario !== "multi_proposal" && scenario !== "removal_proposal" && scenario !== "paragraph_menu" && scenario !== "candidate_input" && scenario !== "candidate_undo" && scenario !== "accept_typing" && scenario !== "accept_before_open" && scenario !== "candidate_conflict" && scenario !== "composer_controls" && scenario !== "selection_reference" && scenario !== "research_journey" && scenario !== "skill_journey" && scenario !== "plan_journey" && scenario !== "replacement_journey" && scenario !== "subrun_journey" && scenario !== "run_preview_journey" && scenario !== "stage9_journey" && scenario !== "project_conversations" && scenario !== "project_settings" && scenario !== "memory_settings_journey" && scenario !== "stage7_journey" && scenario !== "author_voice_journey" && scenario !== "stage11_journey" && scenario !== "effort_journey" && scenario !== "chapter_switch_load" && scenario !== "chapter_switch_load_outcome" && scenario !== "history_requests" && scenario !== "first_frame") {
    throw new TypeError("production host scenario is unsupported");
  }
  return { scenario };
}

export function parseProductionHostResult(value: unknown): ProductionHostResult {
  return parseResult(value, "production_host_verified", "production host");
}

/**
 * `start` records each request of the application frame when it starts, as its method and its path. `read` ends the
 * record and gives its requests in their order.
 */
export type FrameRequestsRequest = Readonly<{ action: "start" | "read" }>;
export type FrameRequestsResult = Readonly<{ kind: "frame_requests_recorded"; requests: readonly string[] }>;

export function parseFrameRequestsRequest(value: unknown): FrameRequestsRequest {
  const request = exactObject(value, ["action"], "Frame request record request");
  const action = property(request, "action");
  if (action !== "start" && action !== "read") throw new TypeError("Frame request record action is unsupported");
  return { action };
}

export function parseFrameRequestsResult(value: unknown): FrameRequestsResult {
  const result = exactObject(value, ["kind", "requests"], "Frame request record result");
  const requests: unknown = property(result, "requests");
  if (property(result, "kind") !== "frame_requests_recorded" || !Array.isArray(requests)
    || requests.some((request) => typeof request !== "string")) {
    throw new TypeError("Frame request record result is invalid");
  }
  return { kind: "frame_requests_recorded", requests: requests as string[] };
}

export function parseSettleWorkerOnceRequest(value: unknown): void {
  exactObject(value, [], "Worker settlement request");
}

export function parseSettleWorkerOnceResult(value: unknown): Readonly<{ kind: "worker_settled" }> {
  return parseResult(value, "worker_settled", "Worker settlement");
}

export function parseProjectReceiptsRequest(value: unknown): ProjectReceiptsRequest {
  const optional = ["authorActions", "lastResults"]
    .filter((key) => typeof value === "object" && value !== null && key in value);
  const withAuthorActions = optional.includes("authorActions");
  const request = exactObject(value, ["projectId", "receipts", "kinds", ...optional], "Project Receipt request");
  const projectId = boundedText(property(request, "projectId"), "Project ID");
  const kinds = property(request, "kinds");
  if (kinds !== "all" && kinds !== "listed") throw new TypeError("Project Receipt kinds must be all or listed");
  let authorActions: number | undefined;
  if (withAuthorActions) {
    const count = property(request, "authorActions");
    if (typeof count !== "number" || !Number.isSafeInteger(count)) {
      throw new TypeError("Author Action count must be an integer");
    }
    authorActions = count;
  }
  const listed = property(request, "receipts");
  if (typeof listed !== "object" || listed === null) throw new TypeError("Project Receipts must be an object");
  const receipts: Record<string, number> = {};
  for (const kind of Object.keys(listed)) {
    const count = property(listed, kind);
    if (typeof count !== "number" || !Number.isSafeInteger(count)) {
      throw new TypeError("Project Receipt count must be an integer");
    }
    receipts[kind] = count;
  }
  const lastResults = optional.includes("lastResults") ? parseLastResults(property(request, "lastResults"), receipts)
    : undefined;
  return { projectId, receipts, kinds, ...(authorActions === undefined ? {} : { authorActions }),
    ...(lastResults === undefined ? {} : { lastResults }) };
}

/** The last results of one command kind. The kind is a name of letters, because the query names it. */
function parseLastResults(value: unknown, receipts: Record<string, number>) {
  const kinds = Object.keys(receipts);
  if (kinds.length !== 1 || !/^[A-Za-z]+$/u.test(kinds[0]!)) {
    throw new TypeError("Project Receipt last results need one listed command kind");
  }
  if (!Array.isArray(value) || value.length === 0) throw new TypeError("Project Receipt last results must be a list");
  return value.map((item: unknown) => {
    const entry = exactObject(item, ["result", "heads"], "Project Receipt result");
    const result = boundedText(property(entry, "result"), "Receipt result");
    const heads = property(entry, "heads");
    if (!Array.isArray(heads)) throw new TypeError("Receipt heads must be a list");
    return { result, heads: heads.map((head: unknown) => boundedText(head, "Receipt head")) };
  });
}

export function parseProjectReceiptsResult(
  value: unknown,
): Readonly<{ kind: "project_receipts_verified" }> {
  return parseResult(value, "project_receipts_verified", "Project Receipts");
}
