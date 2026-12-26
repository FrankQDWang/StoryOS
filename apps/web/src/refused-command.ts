import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { UpdateMemoryEntryRefusalCode } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/**
 * Whether `error` is a refusal before Admission (status 422) with the code `code`: a text above the Context item
 * limit (ADR 0052), a refused Command Challenge, a Project with no available assistance, an export selection that
 * is not a set of live Chapters, or a refused change of a Memory Entry (ADR 0132). The Server gives each only with
 * the status 422.
 */
export function refusedWith(error: unknown,
  code: "instruction_over_item_limit" | "challenge_invalid" | "assistance_unavailable" | "export_selection_changed"
    | UpdateMemoryEntryRefusalCode,
): boolean {
  return error instanceof StoryOSProtocolError && error.status === 422 && problemCode(error.responseBody) === code;
}

/** Whether the Server refused the request: a 4xx answer. A rate limit (status 429) is no answer about the request. */
export const refusedByServer = (error: unknown): boolean => error instanceof StoryOSProtocolError
  && error.status !== undefined && error.status >= 400 && error.status < 500 && error.status !== 429;

/** The problem code of a refused command (a 4xx answer), "" when its body has none, or `undefined` for another error. */
export function commandRefusalCode(error: unknown): string | undefined {
  if (!(error instanceof StoryOSProtocolError) || error.code !== "command_http_error" || error.status === undefined
    || error.status < 400 || error.status >= 500) return undefined;
  return problemCode(error.responseBody) ?? "";
}

/** Whether `error` is a 4xx answer with a problem of StoryOS. Such an answer proves that the command changed nothing. */
export function refusedByStoryOS(error: unknown): boolean {
  if (!commandRefusalCode(error)) return false;
  const problem = JSON.parse((error as StoryOSProtocolError).responseBody!) as { schema_id?: unknown };
  return problem.schema_id === "storyos.problem.v1";
}

function problemCode(body: string | undefined): string | undefined {
  if (typeof body !== "string") return undefined;
  try {
    const code = (JSON.parse(body) as { code?: unknown }).code;
    return typeof code === "string" ? code : undefined;
  } catch {
    return undefined;
  }
}

/** Whether the Server refused a Command Challenge. The same idempotency key gets the refused nonce again. */
export const challengeRefused = (error: unknown): boolean => refusedWith(error, "challenge_invalid");

/** Removes `flight` from `flights`. A newer flight of the same intent stays. */
export function forgetFlight<Flight>(flights: Map<string, Flight>, identity: string, flight: Flight): void {
  if (flights.get(identity) === flight) flights.delete(identity);
}

/** Gives the result of `send`. When the Server refuses its Command Challenge, `flight` is forgotten. */
export async function forgettingRefusedFlight<Flight, Result>(
  flights: Map<string, Flight>,
  identity: string,
  flight: Flight,
  send: () => Promise<Result>,
): Promise<Result> {
  try {
    return await send();
  } catch (error) {
    if (challengeRefused(error)) forgetFlight(flights, identity, flight);
    throw error;
  }
}
