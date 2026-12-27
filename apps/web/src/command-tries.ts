import { DECISION_RETRY_LIMIT_MS, DECISION_SEND_LIMIT_MS } from "./decision-request-limit.ts";
import { historicalAcknowledgementUnavailable } from "./historical-acknowledgement.ts";
import { commandRefusalCode } from "./refused-command.ts";

/** The end of the tries of one command. `lost`: no request got an answer, so only a read can tell the result. */
export type TriesEnd<Answer> = { readonly answer: Answer } | { readonly error: unknown; readonly lost: boolean };

/**
 * Sends one command that is not text until its result is known (ADR 0164, rule 5). `send` sends the same request with the
 * same key each time, so the command has one effect. After no answer it goes again with a longer limit, because the Server
 * can drop the work of a stopped request. Then `read` reads the state of the Server, and tells if the read came. After it
 * the Server answers again, and the same request tells if it was applied, and its Author Action.
 */
export async function tryCommand<Answer>(send: (limitMs: number) => Promise<Answer>, read: () => Promise<boolean>)
  : Promise<TriesEnd<Answer>> {
  const once = (limitMs: number) => send(limitMs).then((answer) => ({ answer }), (error: unknown) =>
    ({ error, lost: commandRefusalCode(error) === undefined && !historicalAcknowledgementUnavailable(error) }));
  const isLost = (end: TriesEnd<Answer>) => "lost" in end && end.lost;
  let end: TriesEnd<Answer> = await once(DECISION_SEND_LIMIT_MS);
  if (isLost(end)) end = await once(DECISION_RETRY_LIMIT_MS);
  return isLost(end) && await read() ? once(DECISION_RETRY_LIMIT_MS) : end;
}
