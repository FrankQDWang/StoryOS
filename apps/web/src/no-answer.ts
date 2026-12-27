import { StoryOSProtocolError } from "../../../generated/typescript/storyos-public-release-1/client.mjs";

/** The first pause between two tries of a request that gets no answer. Each later pause has two times its length (ADR 0159). */
export const FIRST_RETRY_PAUSE_MS = 250;
const LONGEST_RETRY_PAUSE_MS = 5_000;
export const longerPause = (pause: number): number => Math.min(pause * 2, LONGEST_RETRY_PAUSE_MS);

/** A request got no answer of the Server, so it has no result yet, and it can go again. */
export class NoAnswerError extends Error {}

/** No network, an HTTP 5xx, the status 429 of another hop, and an answer that is no JSON tell nothing about the request. */
export const isNoAnswer = (error: unknown): boolean => error instanceof StoryOSProtocolError
  ? Number(error.status) >= 500 || error.status === 429 || String(error.code).endsWith("_invalid_json")
  : error instanceof TypeError || error instanceof NoAnswerError;
