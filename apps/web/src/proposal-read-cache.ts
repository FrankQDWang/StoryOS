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
 * `stop` after another status or an answer of another scope or another source.
 */
export type ProposalRead = {
  locator: ProposalLocator;
  proposal?: BlockProposalInspect | undefined;
  failure?: "again" | "stop" | undefined;
};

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

/** One read: `head` is the head of the Proposal in the list that the cache had when the read started. */
type Entry = { locator: ProposalLocator; read: Promise<ProposalRead>; done?: ProposalRead; list: unknown;
  startedAt: number; head: string | undefined };

/**
 * The Proposal reads of one display for one scope, Chapter, and Server (#2105). A refresh removes only the reads that
 * it names, so the next `read` of such a Proposal goes to the Server, and each other `read` gives the earlier read.
 * A read that fails with `again` reads again after a wait: 1 s, doubled to 8 s, and an answer starts the waits again
 * (ADR 0112 section 6). At the end of a wait, the display reads only the Proposals that it needs.
 */
export class ProposalReadCache {
  private readonly entries = new Map<string, Entry>();
  private readonly waits = new Map<string, ReturnType<typeof retryWaits>>();
  private list: unknown;
  private heads = new Map<string, string>();

  private readonly identity: readonly unknown[];
  private readonly request: (locator: ProposalLocator) => Promise<ProposalRead>;
  private readonly readAgain: () => void;

  /** `readAgain` is called when a wait ends: the display then calls `read` for its Proposals. */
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

  /** Reads again each Proposal. */
  refreshAll() {
    this.entries.clear();
  }

  /** Reads again each of `proposalIds` and each Proposal whose read has no answer. */
  refresh(proposalIds: Iterable<string>) {
    for (const proposalId of proposalIds) this.entries.delete(proposalId);
    for (const [proposalId, entry] of [...this.entries]) {
      if (entry.done !== undefined && entry.done.proposal === undefined) this.entries.delete(proposalId);
    }
  }

  /**
   * Reads again each Proposal whose answer started before the list `list` and has another revision than its head in
   * that list. An open read that started before the request of the list, `requestedAt`, ends when the list gives a new
   * head for its Proposal. Gives true when a Proposal must be read again.
   */
  compareHeads(list: unknown, heads: readonly string[], requestedAt: number): boolean {
    this.list = list;
    const revisions = new Map(heads.map((head) => {
      const [proposalId = "", revisionId = ""] = head.split("@");
      return [proposalId, revisionId];
    }));
    this.heads = revisions;
    let changed = false;
    for (const [proposalId, entry] of [...this.entries]) {
      const head = revisions.get(proposalId);
      if (entry.done === undefined && entry.startedAt < requestedAt && entry.head !== undefined
        && head !== undefined && head !== entry.head) {
        this.entries.delete(proposalId);
        changed = true;
      }
      const proposal = entry.done?.proposal;
      if (proposal === undefined || entry.list === list) continue;
      entry.list = list;
      if (head !== undefined && head !== proposal.revision_id) {
        this.entries.delete(proposalId);
        changed = true;
      }
    }
    return changed;
  }

  /** Removes the read of each Proposal that `proposalIds` does not have. Its answer then changes nothing. */
  retain(proposalIds: ReadonlySet<string>) {
    for (const proposalId of [...this.entries.keys()]) {
      if (!proposalIds.has(proposalId)) this.entries.delete(proposalId);
    }
  }

  read(locator: ProposalLocator): Promise<ProposalRead> {
    const earlier = this.entries.get(locator.proposalId);
    if (earlier !== undefined && earlier.locator.runId === locator.runId
      && earlier.locator.decisionId === locator.decisionId) return earlier.read;
    // A locator with no Run is less strict, so a read of the Proposal with a Run also gives its Proposal. A failure of
    // that read goes to the wait or to the next refresh, as each failure does.
    if (earlier !== undefined && locator.runId === "" && locator.decisionId === "") return earlier.read;
    const read = this.request(locator);
    const entry: Entry = { locator, read, list: this.list, startedAt: performance.now(),
      head: this.heads.get(locator.proposalId) };
    this.entries.set(locator.proposalId, entry);
    void read.then((result) => {
      entry.done = result;
      if (this.entries.get(locator.proposalId) !== entry) return;
      if (result.proposal !== undefined) this.waits.delete(locator.proposalId);
      else if (result.failure === "again") this.wait(locator.proposalId, entry);
    });
    return read;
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
