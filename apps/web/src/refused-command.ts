import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UpdateMemoryEntryRefusalCode } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/**
 * Whether `error` is a refusal before Admission (status 422) with the code `code`: a text above the Context item
 * limit (ADR 0052), a wrong Editor Session or a closed key, a Project with no available assistance, an export selection
 * that is not a set of live Chapters, or a refused change of a Memory Entry (ADR 0132). The Server gives each only with
 * the status 422.
 */
export function refusedWith(error: unknown,
  code: "instruction_over_item_limit" | "command_not_applied" | "assistance_unavailable" | "export_selection_changed"
    | UpdateMemoryEntryRefusalCode,
): boolean {
  return error instanceof StoryOSProtocolError && error.status === 422 && problemCode(error.responseBody) === code;
}

/**
 * The problem code of a refused command (a 4xx answer), "" when its body has none, or `undefined` for another error. The
 * status 429 comes from another hop, so it tells nothing about the command.
 */
export function commandRefusalCode(error: unknown): string | undefined {
  if (!(error instanceof StoryOSProtocolError) || error.code !== "command_http_error" || error.status === undefined
    || error.status < 400 || error.status === 429 || error.status >= 500) return undefined;
  return problemCode(error.responseBody) ?? "";
}

/** Whether `error` is a 4xx answer with a problem of StoryOS. Such an answer proves that the command changed nothing. */
export const refusedByStoryOS = (error: unknown): boolean => commandRefusalCode(error) !== undefined
  && isProblem((error as StoryOSProtocolError).responseBody);

/** A 4xx answer of a command or of a read with no problem of StoryOS, for example the page of a proxy. */
export const refusedByAnotherHop = (error: unknown): boolean => error instanceof StoryOSProtocolError
  && error.status !== undefined && error.status >= 400 && error.status < 500 && !isProblem(error.responseBody);

function isProblem(body: string | undefined): boolean {
  return Boolean(problemCode(body))
    && (JSON.parse(body!) as { schema_id?: unknown }).schema_id === "storyos.problem.v1";
}

/** Whether the Server refuses the request itself, and not the login: the same request gets the same refusal later. */
export const refusesRequest = (error: unknown): boolean =>
  error instanceof StoryOSProtocolError && [400, 409, 413, 422].includes(error.status ?? 0);

function problemCode(body: string | undefined): string | undefined {
  if (typeof body !== "string") return undefined;
  try {
    const code = (JSON.parse(body) as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the Server says that a command which expects a valid Editor Session or an open key applied nothing. */
export const nothingApplied = (error: unknown): boolean => refusedWith(error, "command_not_applied");

/** Removes `flight` from `flights`. A newer flight of the same intent stays. */
export function forgetFlight<Flight>(flights: Map<string, Flight>, identity: string, flight: Flight): void {
  if (flights.get(identity) === flight) flights.delete(identity);
}
