/** The record of one attempt of a continuation case (issue 2777), and the facts that it gives. */
import type { CreateAgentRunRequest } from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { Configuration, ResolvedPosition, Snapshot } from "./continuation-cases.ts";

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
  rejection: string | null; mapping_revision: string; usage: unknown; payload: unknown };
export type EmbeddingRequest = { embedding_attempt_id: string; cause: string; settlement: string | null; rejection: string | null };
/** A Run that is not the Run of the draft: a Subrun of it, or a background Run. */
export type OtherRun = { run_id: string; kind: string; parent_run_id: string | null; status: string; requests: SentRequest[] };
export type WorkingTarget = NonNullable<CreateAgentRunRequest["create_agent_run_input"]["working_target"]>;
export type ReplayedRun = {
  run_id: string;
  status: string;
  /** From the admission of the Run to its end. */
  milliseconds: number | null;
  configuration: Configuration;
  requests: SentRequest[];
  /** `work_note` is the text for the author beside the call. */
  tool_calls: { function_name: string; state: string; refusal: string | null; arguments: unknown; result_text: string | null; work_note: string | null }[];
  draft: { answer: string | null; candidates: { chapter: number; block: number; text: string }[] };
};
export type AttemptRecord = {
  case: string;
  attempt: number;
  destination: Destination;
  snapshot: Snapshot;
  position: ResolvedPosition | null;
  /** The Working Target of the request: what its form carries of the position. A caret needs the request form of issue 2779. */
  sent_position: WorkingTarget | null;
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

export const refusesSubscription = (requests: readonly { rejection: string | null }[]) =>
  requests.some(({ rejection }) => rejection?.includes(REFUSED_SUBSCRIPTION) === true);

/** Why no attempt can follow this one, or `undefined`. It reads facts of the record only. */
export function stopReason(record: AttemptRecord): string | undefined {
  if (refusesSubscription([...modelRequests(record), ...record.embedding_requests])) return "the provider refused the subscription";
  return record.run === null || ENDED.includes(record.run.status) ? undefined : `its Run did not end: ${record.run.status}`;
}
