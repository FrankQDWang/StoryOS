import { expect } from "vitest";
import { userEvent } from "vitest/browser";
import proposalFixture from "../../../../generated/golden-wire/storyos-public-release-1/get-proposal.json";
import skillsFixture from "../../../../generated/golden-wire/storyos-public-release-1/list-skills.json";
import { openWorkspace, P, RUN } from "./chapter-arrival-harness.ts";
import { OWNER, PROJECT, jsonResponse } from "./scenario.ts";

/** The conversation of the panel in the workspace. */
export const view = () => document.querySelector<HTMLElement>(".assistant-conversation")!;
/** The message field of the composer. */
export const messageField = () => document.querySelector<HTMLTextAreaElement>('textarea[name="assistant-message"]')!;

/** Writes `text` in the message field and sends it with Enter. */
export async function send(text: string) {
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(messageField(), text);
  messageField().dispatchEvent(new Event("input", { bubbles: true }));
  messageField().focus();
  await userEvent.keyboard("{Enter}");
}

/**
 * Opens the workspace with a Server that admits each Run, sends `message`, and waits for the Run Watch. `give` sends
 * the next Run read as an event of the Run Watch, and the Server gives it at a later Run read. The Server gives the Runs
 * `runIds`, then `RUN`. With `firstText`, the first Run read has that answer text. With `skills`, the Skills read gives
 * these Skills. With `proposals`, the Server gives the read of each of these Proposals, of a Decision of `RUN`.
 */
export async function sendMessage({ runIds = [], message = "这一章的节奏对吗？", firstText, skills, proposals = [] }: {
  runIds?: string[]; message?: string; firstText?: string; skills?: readonly object[];
  proposals?: readonly { proposalId: string; decisionId: string }[] } = {}) {
  const workspace = await openWorkspace((server) => {
    server.assistance = true;
    server.acceptEdits = true;
    server.sessionBases = true;
    server.acceptRuns = true;
    server.admitRuns = true;
    server.runIds = runIds;
    const scope = { owner_user_id: OWNER, project_id: PROJECT };
    // The answers have the form of the golden wire files of the Skills read and of the Proposal read.
    if (skills !== undefined) server.routes.set(`GET ${P}/skills`, () => jsonResponse({ ...skillsFixture, project_scope: scope, skills }));
    for (const { proposalId, decisionId } of proposals) {
      server.routes.set(`GET ${P}/proposals/${proposalId}`, () => jsonResponse({ ...proposalFixture, project_scope: scope,
        proposal: { ...proposalFixture.proposal, proposal_id: proposalId,
          source: { ...proposalFixture.proposal.source, run_id: RUN, decision_id: decisionId } } }));
    }
  });
  if (firstText !== undefined) {
    let run = workspace.server.run;
    Object.defineProperty(workspace.server, "run", { configurable: true, get: () => run, set: (value: typeof run) => {
      run = run === undefined && value !== undefined ? { ...value, run_preview: { answer_text: firstText } } : value;
    } });
  }
  await send(message);
  await expect.poll(() => workspace.server.watch.open).toBe(1);
  return {
    workspace,
    give(fields: object) {
      const read = { ...workspace.server.run!, ...fields };
      workspace.server.run = read;
      workspace.server.watch.last.send(read);
    },
  };
}

type SentWorkspace = Awaited<ReturnType<typeof sendMessage>>["workspace"];

/**
 * Sends the Steering Input `text` in the composer. It waits for the new Run Watch, because the page closes the earlier one
 * after the answer to a Steering Input.
 */
export async function sendSteering({ server }: SentWorkspace, text: string) {
  const steered = () => server.requests.filter((name) => name.endsWith("/steering-inputs")).length;
  const before = { steered: steered(), watches: server.watch.watches.length };
  await send(text);
  await expect.poll(() => [steered(), server.watch.watches.length, server.watch.open])
    .toEqual([before.steered + 1, before.watches + 1, 1]);
}

/** The Steering Input that the fake Server retained last: as it is before a RunStep reads it, and as a RunStep reads it. */
export function lastInput({ server }: SentWorkspace) {
  const items = (server.run?.timeline ?? []) as { kind: string; steering_input?: object }[];
  const unread = items.filter((item) => item.kind === "steering_input").at(-1)!;
  return { unread, read: { ...unread, steering_input: { ...unread.steering_input,
    input_snapshot_id: "018f0000-0000-7001-8000-000000010a07", model_attempt_id: "018f0000-0000-7001-8000-000000010a08" } } };
}
