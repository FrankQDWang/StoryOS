import { expect, it } from "vitest";

import { createChallengeAdmissionWait, type ChallengeAdmissionWait, type TimerHandle }
  from "../../src/challenge-admission-wait.ts";
import type { EditorReadyState } from "../../src/editor-types.ts";
import { requestResult } from "../../src/indexed-db-request.ts";
// A namespace import: the file loads also on 903656bb, which does not export the retry.
import * as withdrawal from "../../src/withdraw-block-proposal.ts";
import { REFUSED, refusedByTheFake, server, WITHDRAWAL_REFUSED, withdrawn, type ChallengeAnswer }
  from "./decision-page-fake.ts";
import { openJournalAppendTestWorkspace } from "./local-edit-journal-append-fixture.ts";
import { candidateFor, type Proposal } from "./proposal-display-harness.ts";

// The cells of a Withdrawal for #2188: a 429 of the Challenge only delays the Withdrawal, for a first call and for a
// retry of a stored record with no nonce. The Withdrawal has its own record and not the Journal, so its cells are
// here and not in decision-flow.integration.test.ts.

/** Timers that record the delay of each timer. A timer fires at once, apart from `hold`: then it waits. */
function fakeTimers(hold: boolean, onSet: () => void) {
  const delays: number[] = [];
  const cleared: TimerHandle[] = [];
  return { delays, cleared,
    setTimeoutImpl: (callback: () => void, timeout: number): TimerHandle => {
      delays.push(timeout);
      queueMicrotask(hold ? onSet : callback);
      return delays.length;
    },
    clearTimeoutImpl: (timer: TimerHandle) => { cleared.push(timer); } };
}

/** The stored Withdrawal records: the settlement, and `nonce` when the record has one. */
async function stored(workspace: EditorReadyState): Promise<string[]> {
  const prefix = `withdraw:${workspace.partition.journal_partition_id}:`;
  const rows = await requestResult(workspace.database.transaction("metadata", "readonly").objectStore("metadata")
    .getAll(IDBKeyRange.bound(prefix, `${prefix}￿`))) as { settlement: string; nonce?: string }[];
  return rows.map((row) => `${row.settlement}${row.nonce === undefined ? "" : " nonce"}`);
}

function call(kind: "first call" | "retry", workspace: EditorReadyState, proposal: Proposal, fetchImpl: typeof fetch,
  admission?: ChallengeAdmissionWait, waiting?: (on: boolean) => void) {
  // A variable and not a literal: the options of 903656bb have no `wait`.
  const options = { baseUrl: location.origin, fetchImpl, cryptoImpl: crypto, workspace,
    proposalId: proposal.proposal_id, proposalRevisionId: proposal.revision_id,
    targetRevisionId: workspace.session.base_snapshot.authoritative_head_revision_id,
    ...admission === undefined ? {} : { wait: { admission, ...waiting === undefined ? {} : { waiting } } } };
  return kind === "retry" ? withdrawal.retryPendingDisplayedWithdraw(options)
    : withdrawal.withdrawDisplayedBlockProposal(options);
}

type Cell = { challenge: ChallengeAnswer[]; command?: true; cancel?: "timer" | "open"; challenges: number;
  result: string; timers: number[]; stored: string; same?: true };
const CANCELLED = "throws The wait of the decision was cancelled";
const CELLS: Cell[] = [
  ...(["429 1", "429 5", "429 60", "429 hop", "429 hop 0", "429 hop 61", "429 hop abc"] as const)
    .map((answer): Cell => ({ challenge: [answer, "ok"], command: true, challenges: 2, result: "returns",
      timers: [/^429 \d+$/.test(answer) ? Number(answer.slice(4)) * 1000 : 1000], stored: "settled nonce" })),
  { challenge: ["429 5", "429 5", "ok"], command: true, challenges: 3, result: "returns", timers: [5000, 5000],
    stored: "settled nonce" },
  { challenge: ["429 5", "429 5", "429 5", "ok"], command: true, challenges: 4, result: "returns",
    timers: [5000, 5000, 5000], stored: "settled nonce" },
  { challenge: ["429 5", "lost"], challenges: 2, result: "throws Failed to fetch", timers: [5000],
    stored: "unresolved" },
  { challenge: ["429 5"], cancel: "timer", challenges: 1, result: CANCELLED, timers: [5000], stored: "unresolved" },
  { challenge: ["429 5"], cancel: "open", challenges: 1, result: CANCELLED, timers: [], stored: "unresolved" },
  // A pin: a good answer to an open request continues as on 903656bb.
  { challenge: ["ok"], command: true, cancel: "open", challenges: 1, result: "returns", timers: [],
    stored: "settled nonce" },
  // Rule 5: a rejection of the `fetch` of the Challenge request goes to the caller at once and unchanged, also the
  // error of an earlier HTTP 429 answer, first and after a wait.
  // An HTTP 200 answer whose body read fails also goes to the caller: only the status 429 starts a wait.
  ...([["saved 429", "throws StoryOS command failed with HTTP 429"],
    ["body saved 429", "throws StoryOS command failed with HTTP 429"], ["revoked", "throws a value that cannot be read"]] as const)
    .flatMap(([answer, result]): Cell[] => [
      { challenge: [answer], challenges: 1, result, timers: [], stored: "unresolved", same: true },
      { challenge: ["429 5", answer], challenges: 2, result, timers: [5000], stored: "unresolved", same: true }]),
];

for (const kind of ["first call", "retry"] as const) {
  for (const cell of CELLS) {
    const title = `Withdrawal, ${kind === "retry" ? "stored unresolved with no nonce (a lost Challenge): retry"
      : "stored none: first call"}, Challenge ${cell.challenge.join(", ")}${cell.cancel === undefined ? ""
      : `, a cancel while ${cell.cancel === "timer" ? "the timer waits" : "the Challenge request is open"}`}`;
    it(title, async () => {
      const test = await openJournalAppendTestWorkspace();
      const { workspace } = test;
      const proposal = candidateFor(workspace);
      const transport = server(workspace, proposal, cell.command === true ? [withdrawn({ kind: "resolved" })] : [], [],
        [...kind === "retry" ? ["lost" as const] : [], ...cell.challenge]);
      try {
        if (kind === "retry") {
          await expect(call("first call", workspace, proposal, transport.fetchImpl)).rejects.toThrow("Failed to fetch");
          expect(await stored(workspace)).toEqual(["unresolved"]);
        }
        const keysFrom = transport.challengeKeys.length;
        let admission: ChallengeAdmissionWait | undefined;
        const timers = fakeTimers(cell.cancel === "timer", () => admission?.cancel());
        admission = createChallengeAdmissionWait(timers);
        let open = cell.cancel === "open";
        const send = transport.fetchImpl;
        // The display unmounts while the first Challenge request of the call is open.
        const fetchImpl: typeof fetch = (input, init) => {
          if (open && String(input instanceof Request ? input.url : input).endsWith("/anti-forgery-challenges")) {
            open = false;
            admission?.cancel();
          }
          return send(input, init);
        };
        // `waiting` is true from each 429 until the next Challenge request starts.
        const waiting: boolean[] = [];
        let caught: unknown;
        const result = await call(kind, workspace, proposal, fetchImpl, admission, (on) => { waiting.push(on); })
          .then(() => "returns", (error: unknown) => {
            caught = error;
            // A revoked Proxy throws at each read.
            try {
              return `throws ${error instanceof Error ? error.message : String(error)}`;
            } catch {
              return "throws a value that cannot be read";
            }
          });
        if (cell.same) expect(caught === transport.rejected()).toBe(true);
        const keys = transport.challengeKeys.slice(keysFrom);
        expect({ result, challenges: keys.length, keys: new Set(keys).size, commands: transport.commands.length,
          timers: timers.delays, cleared: timers.cleared.length, stored: await stored(workspace), waiting,
          unexpected: transport.unexpected })
          .toEqual({ result: cell.result, challenges: cell.challenges, keys: 1, commands: cell.command === true ? 1 : 0,
            timers: cell.timers, cleared: cell.cancel === "timer" ? 1 : 0, stored: [cell.stored],
            waiting: [false, ...cell.timers.flatMap((_, index) => index < cell.challenges - 1 ? [true, false] : [true])],
            unexpected: [] });
      } finally {
        await test.close();
      }
    });
  }
}

it.each([...REFUSED, ...WITHDRAWAL_REFUSED].map(([name, native, refused]) => [name, native, refused] as const))(
  "the fake with a planned Withdrawal refuses each request that the Server or a native `fetch` refuses: %s",
  (name, native, refused) => refusedByTheFake(name, native, refused, () => [], [withdrawn({ kind: "resolved" })]));
