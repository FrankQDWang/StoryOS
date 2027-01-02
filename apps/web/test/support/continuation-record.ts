/** The record of one attempt of a continuation case (issue 2777), and the facts that it gives. */
import type { Configuration, Snapshot, WorkingTarget } from "./continuation-cases.ts";

export type Destination = "host_fake" | "volcengine_agent_plan";
/** The two destination settings of a Server or a Worker pass. An absent embedding destination removes the one of the caller. */
export const destinationSettings = (model: Destination, embedding?: Destination) =>
  ({ STORYOS_MODEL_DESTINATION: model, STORYOS_EMBEDDING_DESTINATION: embedding });
/** The states of a Run that ended. */
export const ENDED: readonly string[] = ["completed", "refused", "cancelled"];
/** The native code of the provider for a subscription that it refuses. */
const REFUSED_SUBSCRIPTION = "InvalidSubscription";

/** One model request of the Run, as the store has it. The identity of the attempt (UUID v7) gives its time. */
export type SentRequest = { model_attempt_id: string; response_reference: string | null; role: string; dispatch_state: string;
  /** The reason that the destination gave when it rejected the request. */
  rejection: string | null;
  /** `not_submitted`: the request did not leave this computer. */
  submission: string | null; mapping_revision: string; usage: unknown; payload: unknown;
  /** The RunStep, which the calls of this request have too. */
  step: number;
  /** The cached part of the reported input, or `null` when the destination did not report it. */
  cached_input_tokens: number | null;
  /** When the first paragraph was complete: of a text for the manuscript, and of a text for the author. */
  first_paragraph_at: { change?: string; message?: string } | null;
  /** A call of this request made a suggestion. */
  suggested: boolean };
/** `work_note` is the text for the author beside the call. */
export type ToolCall = { step: number; function_name: string; state: string; refusal: string | null; arguments: unknown; result_text: string | null; work_note: string | null };
export type EmbeddingRequest = { embedding_attempt_id: string; cause: string; settlement: string | null; rejection: string | null };
/** A Run that is not the Run of the draft: a Subrun of it, or a background Run. */
export type OtherRun = { run_id: string; kind: string; parent_run_id: string | null; status: string;
  requests: SentRequest[]; tool_calls: ToolCall[] };
export type ReplayedRun = {
  run_id: string;
  status: string;
  started_at: string;
  /** From the admission of the Run to its end. */
  milliseconds: number | null;
  configuration: Configuration;
  requests: SentRequest[];
  tool_calls: ToolCall[];
  draft: { answer: string | null; candidates: { chapter: number; block: number; text: string }[] };
};
export type AttemptRecord = {
  case: string;
  attempt: number;
  destination: Destination;
  /** The commit of the release package of the Server and the Worker. */
  commit: string;
  snapshot: Snapshot;
  /** The Working Target of the request, which carries the position. */
  working_target: WorkingTarget | null;
  request: string;
  /** The Run of the draft, or `null` when a pinned source was missing or different, so its request did not leave. */
  run: ReplayedRun | null;
  /** Each other Run of the Project that sent a model request, without the Runs of the starting Conversation. */
  other_runs: OtherRun[];
  embedding_requests: EmbeddingRequest[];
  logs: { server: string; worker: string };
};

/** The model requests of the attempt: those of the draft, of its Subruns, and of each background Run. */
export const modelRequests = ({ run, other_runs: others }: AttemptRecord): SentRequest[] =>
  [...run?.requests ?? [], ...others.flatMap(({ requests }) => requests)];

/** The Run of the draft and its Subruns. */
export const runsOfDraft = ({ run, other_runs: others }: AttemptRecord): { requests: SentRequest[]; tool_calls: ToolCall[] }[] =>
  run === null ? [] : [run, ...others.filter(({ kind, parent_run_id: parent }) => kind === "subrun" && parent === run.run_id)];

export const hasReportedUsage = ({ usage }: SentRequest) => (usage as { kind?: string } | null)?.kind === "reported";
/** The tokens of one kind of a request. An unknown usage gives 0, and `hasReportedUsage` tells it apart. */
export const usedTokens = ({ usage }: SentRequest, kind: "input_tokens" | "output_tokens") => (usage as Record<string, unknown> | null)?.[kind] as number | undefined ?? 0;
/** The reported input and output tokens of the requests. */
export const tokensOf = (requests: readonly SentRequest[]) =>
  requests.reduce((sum, each) => sum + usedTokens(each, "input_tokens") + usedTokens(each, "output_tokens"), 0);

export const refusesSubscription = (requests: readonly { rejection: string | null }[]) =>
  requests.some(({ rejection }) => rejection?.includes(REFUSED_SUBSCRIPTION) === true);

/** The questions of the searches by meaning. With no vector, a search gives the list of exact terms, and its Run completes. */
const searchQuestions = <Request extends { cause: string }>(requests: readonly Request[]) => requests.filter(({ cause }) => cause === "search_question");

/** The connection to the model failed: a request did not leave, or no complete answer came, also after the recovery. */
export const lostConnection = (runs: readonly { status: string; requests: readonly { submission: string | null }[] }[], embeddings: readonly EmbeddingRequest[]) =>
  runs.some(({ status, requests }) => status === "waiting" || status === "paused" || requests.some(({ submission }) => submission === "not_submitted"))
  || searchQuestions(embeddings).some(({ settlement }) => settlement === "not_submitted" || settlement === "outcome_unknown");

/** The first request that the provider refused with an HTTP status or for a quota. */
export const limitRefusal = (requests: readonly { rejection: string | null }[]) =>
  requests.find(({ rejection }) => rejection !== null && /^http_\d|quota/iu.test(rejection));

/**
 * Why no attempt can follow this one, or `undefined`. It reads facts of the record only. `refused`: the provider refused the
 * subscription, or it refused a request with an HTTP status or for a quota, and the Run did not complete or the request was the question
 * of a search. A refusal with the name of a condition, for example `input_too_long`, is an end of the attempt.
 */
export function stopReason(record: AttemptRecord): { refused: boolean; reason: string } | undefined {
  const requests = modelRequests(record);
  if (refusesSubscription([...requests, ...record.embedding_requests])) return { refused: true, reason: "the provider refused the subscription" };
  const refused = limitRefusal([...record.run?.status === "completed" ? [] : requests, ...searchQuestions(record.embedding_requests)]);
  if (refused !== undefined) return { refused: true, reason: `the provider refused a request: ${refused.rejection}` };
  return record.run === null || ENDED.includes(record.run.status) ? undefined
    : { refused: false, reason: `its Run did not end: ${record.run.status}` };
}
