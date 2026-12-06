import { getProposal } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type { BlockProposalInspect, ProjectScope } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { failureOf, retryWaits } from "./run-watch.ts";

export type ProposalLocator = {
  proposalId: string;
  runId: string;
  decisionId: string;
};

/**
 * One Proposal read. A read with no `proposal` failed: `again` after no answer, the status 429, or a status 5xx, and
 * `stop` after another status or an answer of another scope or another source. `startHead` is the head that the list
 * gave for the Proposal when the read started, if the list had it.
 */
export type ProposalRead = {
  locator: ProposalLocator;
  proposal?: BlockProposalInspect | undefined;
  failure?: "again" | "stop" | undefined;
  startHead?: string | undefined;
};

/**
 * A read with an answer is current for the list head `head` when its revision is that head, or when it started with
 * that head: then it started after the answer of the list, so its answer is not earlier than the list (#2105).
 */
export function currentRead(read: ProposalRead, head: string): boolean {
  return read.proposal !== undefined && (read.startHead === head || read.proposal.revision_id === head);
}

export async function readProposal(scope: ProjectScope, locator: ProposalLocator, baseUrl: string,
  fetchImpl: typeof fetch): Promise<ProposalRead> {
  try {
    const response = await getProposal({ baseUrl, fetchImpl, projectId: scope.project_id,
      proposalId: locator.proposalId });
    const { proposal } = response;
    if (response.project_scope.owner_user_id !== scope.owner_user_id
      || response.project_scope.project_id !== scope.project_id
      || proposal.proposal_id !== locator.proposalId
      || (locator.runId !== "" && (proposal.source.kind !== "agent_run_decision"
        || proposal.source.run_id !== locator.runId))
      || (locator.decisionId !== "" && (proposal.source.kind !== "agent_run_decision"
        || proposal.source.decision_id !== locator.decisionId))) {
      return { locator, failure: "stop" };
    }
    return { locator: locator.runId === "" && proposal.source.kind === "agent_run_decision" ? {
      proposalId: locator.proposalId, runId: proposal.source.run_id, decisionId: proposal.source.decision_id,
    } : locator, proposal };
  } catch (error) {
    return { locator, failure: failureOf(error).again ? "again" : "stop" };
  }
}

/**
 * One read and its outcome. `firstHead` is the head of the first list answer after the start of the read that has its
 * Proposal. Only a failure with no start head uses it.
 */
type Entry = { read: Promise<ProposalRead>; locator: ProposalLocator; done?: ProposalRead; firstHead?: string | undefined };

/**
 * The Proposal reads of one display for one scope, Chapter, and Server (#2105). A refresh removes only the reads that
 * it names, so the next `read` of such a Proposal goes to the Server, and each other `read` gives the earlier read.
 * At each list answer and at each outcome of a read, the cache removes each read of a listed Proposal that has an
 * outcome and is not current (`currentRead`). An open read stays until its outcome. A read that fails with `again`
 * reads again after a wait: 1 s, doubled to 8 s, and an answer starts the waits again (ADR 0112 section 6). At the end
 * of a wait, the display reads only the Proposals that it needs.
 */
export class ProposalReadCache {
  private readonly entries = new Map<string, Entry>();
  private readonly waits = new Map<string, ReturnType<typeof retryWaits>>();
  private heads = new Map<string, string>();

  private readonly identity: readonly unknown[];
  private readonly request: (locator: ProposalLocator) => Promise<ProposalRead>;
  private readonly readAgain: () => void;

  /** `readAgain` is called when the cache removes a read after an outcome: the display then calls `read`. */
  constructor(identity: readonly unknown[], request: (locator: ProposalLocator) => Promise<ProposalRead>,
    readAgain: () => void) {
    this.identity = identity;
    this.request = request;
    this.readAgain = readAgain;
  }

  matches(identity: readonly unknown[]): boolean {
    return identity.length === this.identity.length
      && identity.every((value, index) => Object.is(value, this.identity[index]));
  }

  /** Reads again each Proposal whose read has an outcome. An open read stays. */
  refreshAll() {
    for (const [proposalId, entry] of [...this.entries]) {
      if (entry.done !== undefined) this.entries.delete(proposalId);
    }
  }

  /** Reads again each of `proposalIds`, also after an open read, and each Proposal whose read failed. */
  refresh(proposalIds: Iterable<string>) {
    for (const proposalId of proposalIds) this.entries.delete(proposalId);
    for (const [proposalId, entry] of [...this.entries]) {
      if (entry.done !== undefined && entry.done.proposal === undefined) this.entries.delete(proposalId);
    }
  }

  /** Takes the heads of a list answer. Gives true when a read is not current, so its Proposal must be read again. */
  compareHeads(heads: readonly string[]): boolean {
    this.heads = new Map(heads.map((head) => {
      const [proposalId = "", revisionId = ""] = head.split("@");
      return [proposalId, revisionId];
    }));
    let changed = false;
    for (const [proposalId, entry] of [...this.entries]) {
      entry.firstHead ??= this.heads.get(proposalId);
      if (!this.current(proposalId, entry)) {
        this.entries.delete(proposalId);
        changed = true;
      }
    }
    return changed;
  }

  /**
   * Removes the read and the waits of each Proposal that `proposalIds` does not have. The answer of its read then
   * changes nothing, and its next failure waits 1 s.
   */
  retain(proposalIds: ReadonlySet<string>) {
    for (const proposalId of [...this.entries.keys(), ...this.waits.keys()]) {
      if (!proposalIds.has(proposalId)) {
        this.entries.delete(proposalId);
        this.waits.delete(proposalId);
      }
    }
  }

  read(locator: ProposalLocator): Promise<ProposalRead> {
    const earlier = this.entries.get(locator.proposalId);
    if (earlier !== undefined && earlier.locator.runId === locator.runId
      && earlier.locator.decisionId === locator.decisionId) return earlier.read;
    // A locator with no Run is less strict, so a read of the Proposal with a Run also gives its Proposal. A failure of
    // that read goes to the wait or to the next refresh, as each failure does.
    if (earlier !== undefined && locator.runId === "" && locator.decisionId === "") return earlier.read;
    const startHead = this.heads.get(locator.proposalId);
    const read = this.request(locator).then((result) => ({ ...result, startHead }));
    const entry: Entry = { locator, read };
    this.entries.set(locator.proposalId, entry);
    void read.then((result) => {
      entry.done = result;
      if (this.entries.get(locator.proposalId) !== entry) return;
      if (!this.current(locator.proposalId, entry)) {
        this.entries.delete(locator.proposalId);
        this.readAgain();
      } else if (result.proposal !== undefined) this.waits.delete(locator.proposalId);
      else if (result.failure === "again") this.wait(locator.proposalId, entry);
    });
    return read;
  }

  /**
   * An open read, and a read of a Proposal that the list does not have, are current. A failure is current only for the
   * head that it started with, or with no start head, for the first head that a later list gave.
   */
  private current(proposalId: string, entry: Entry): boolean {
    const head = this.heads.get(proposalId);
    if (entry.done === undefined || head === undefined) return true;
    return entry.done.proposal === undefined ? (entry.done.startHead ?? entry.firstHead) === head
      : currentRead(entry.done, head);
  }

  /** After the next wait, reads the Proposal again, unless a refresh read it again before the end of the wait. */
  private wait(proposalId: string, entry: Entry) {
    const waits = this.waits.get(proposalId) ?? retryWaits();
    this.waits.set(proposalId, waits);
    setTimeout(() => {
      if (this.entries.get(proposalId) !== entry) return;
      this.entries.delete(proposalId);
      this.readAgain();
    }, waits.next());
  }
}
