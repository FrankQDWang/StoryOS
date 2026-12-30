import { getProposal } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import type {
  BlockProposalInspect, OpenProposalSource, ProjectScope, ProposalSourceInspect,
} from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { failureOf, retryWaits } from "./run-watch.ts";

export type ProposalLocator = {
  proposalId: string;
  runId: string;
  decisionId: string;
};

/** The locator of a Proposal and its source, or `undefined` for a source that is not a decision of a Run. */
export function proposalLocatorOf(proposalId: string, source: OpenProposalSource | ProposalSourceInspect)
  : ProposalLocator | undefined {
  return source.kind === "agent_run_decision"
    ? { proposalId, runId: source.run_id, decisionId: source.decision_id } : undefined;
}

/** The values of one run of the display: the causes of a refresh, the locators, and the heads of the list. */
export type ProposalReadRun = {
  full: readonly unknown[];
  refreshKey: number;
  reportedAt: ReadonlyMap<string, number>;
  locators: readonly ProposalLocator[];
  /** `undefined` while the list has no answer, and `[]` for a failed list. */
  heads: readonly string[] | undefined;
  /** A change removes each read, also a read in flight, so each read of the run starts after it. */
  restart?: number;
};

/**
 * One Proposal read. A read with no `proposal` failed: `again` after no answer, the status 429, or a status 5xx, and
 * `stop` after another status or an answer of another scope or another source. `startHead` is the head that the list
 * gave for the Proposal when the read started, if the list had it. `ofCopy`: the copy of the page gave it, and this display
 * did not read it.
 */
export type ProposalRead = {
  locator: ProposalLocator;
  ofCopy?: true;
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
    const response = await getProposal({ baseUrl,
      fetchImpl: limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {}), projectId: scope.project_id,
      proposalId: locator.proposalId });
    const { proposal } = response;
    if (response.project_scope.owner_user_id !== scope.owner_user_id
      || response.project_scope.project_id !== scope.project_id
      || proposal.proposal_id !== locator.proposalId || !sourceFits(proposal, locator)) {
      return { locator, failure: "stop" };
    }
    return { locator: locator.runId === "" ? proposalLocatorOf(locator.proposalId, proposal.source) ?? locator : locator,
      proposal };
  } catch (error) {
    return { locator, failure: failureOf(error).again ? "again" : "stop" };
  }
}

/** True when `proposal` comes from the Run and the decision that `locator` names, when it names them. */
const sourceFits = ({ source }: BlockProposalInspect, { runId, decisionId }: ProposalLocator) => (runId === ""
  && decisionId === "") || (source.kind === "agent_run_decision" && (runId === "" || source.run_id === runId)
  && (decisionId === "" || source.decision_id === decisionId));

/**
 * One read and its outcome. `firstHead` is the head of the first list answer after the start of the read that has its
 * Proposal. Only a failure with no start head uses it.
 */
type Entry = { read: Promise<ProposalRead>; locator: ProposalLocator; done?: ProposalRead; firstHead?: string | undefined };

/**
 * The Proposal reads of one display for one scope, Chapter, and Server (#2105). At each list answer and at each outcome
 * of a read, the cache removes each read of a listed Proposal that has an outcome and is not current (`currentRead`).
 * An open read stays until its outcome. A read that fails with `again` reads again after a wait: 1 s, doubled to 8 s,
 * and an answer starts the waits again (ADR 0112).
 */
export class ProposalReadCache {
  private readonly entries = new Map<string, Entry>();
  private readonly waits = new Map<string, ReturnType<typeof retryWaits>>();
  private heads = new Map<string, string>();
  private refreshed: { full: readonly unknown[]; refreshKey: number } | undefined;
  private restarted: number | undefined;

  private readonly identity: readonly unknown[];
  private readonly request: (locator: ProposalLocator) => Promise<ProposalRead>;
  private readonly readAgain: () => void;

  /** `readAgain` is called when the cache removes a read after an outcome: the display then calls `readsFor`. */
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

  /**
   * The reads of one run of the display, in the order of `run.locators`. The refresh, the retain, and the comparison of
   * the heads come before the reads: each removes reads that must start again, and the heads give the start head of a
   * new read.
   */
  readsFor(run: ProposalReadRun): Promise<ProposalRead[]> {
    if (run.restart !== this.restarted) {
      if (this.restarted !== undefined) this.entries.clear();
      this.restarted = run.restart;
    }
    this.refreshFor(run.full, run.refreshKey, run.reportedAt);
    this.retain(new Set(run.locators.map((locator) => locator.proposalId)));
    if (run.heads !== undefined) this.compareHeads(run.heads);
    return Promise.all(run.locators.map((locator) => this.read(locator)));
  }

  /**
   * The one read of a decision (#2541), and the latest read for the display. A Proposal that the decision read takes the
   * place of the read from before it, also of one in flight. It does not replace a read that started or answered after
   * the start of the decision's read, because that one can have a later state.
   */
  async readForDecision(locator: ProposalLocator): Promise<{ read: ProposalRead; latest: ProposalRead }> {
    const { proposalId } = locator;
    const entry = this.entries.get(proposalId);
    const before = entry?.done;
    const startHead = this.heads.get(proposalId);
    const read = { ...await this.request(locator), startHead };
    const now = this.entries.get(proposalId);
    if (now?.done?.proposal !== undefined && now.done !== before) return { read, latest: now.done };
    if (read.proposal !== undefined && now === entry) {
      this.entries.set(proposalId, { locator, read: Promise.resolve(read), done: read });
    }
    return { read, latest: read };
  }

  /** Takes away a read of a Proposal in flight, whose answer can have the state before a decision (#2562). */
  discardOpen(proposalId: string) {
    if (this.entries.get(proposalId)?.done === undefined) this.entries.delete(proposalId);
  }

  /**
   * Applies the two causes of a refresh. A change of `full` (a settled Author Edit, a decision, an Author Undo) reads
   * again each read with an outcome. A new `refreshKey` reads again each Proposal that its reports name, also after an
   * open read, and each failed read.
   */
  private refreshFor(full: readonly unknown[], refreshKey: number, reportedAt: ReadonlyMap<string, number>) {
    const earlier = this.refreshed;
    this.refreshed = { full, refreshKey };
    if (earlier === undefined) return;
    const all = full.some((value, index) => !Object.is(value, earlier.full[index]));
    const named = earlier.refreshKey === refreshKey ? new Set<string>() : new Set([...reportedAt].flatMap(
      ([proposalId, key]) => key > earlier.refreshKey && key <= refreshKey ? [proposalId] : []));
    for (const [proposalId, entry] of [...this.entries]) {
      if (named.has(proposalId) || (entry.done !== undefined && (all
        || (earlier.refreshKey !== refreshKey && entry.done.proposal === undefined)))) this.entries.delete(proposalId);
    }
  }

  /** Takes the heads of a list answer, and removes each read that is not current, so the display reads it again. */
  private compareHeads(heads: readonly string[]) {
    this.heads = new Map(heads.map((head) => {
      const [proposalId = "", revisionId = ""] = head.split("@");
      return [proposalId, revisionId];
    }));
    for (const [proposalId, entry] of [...this.entries]) {
      entry.firstHead ??= this.heads.get(proposalId);
      if (!this.current(proposalId, entry)) this.entries.delete(proposalId);
    }
  }

  /**
   * Removes the read and the waits of each Proposal that `proposalIds` does not have. The answer of its read then
   * changes nothing, and its next failure waits 1 s.
   */
  private retain(proposalIds: ReadonlySet<string>) {
    for (const proposalId of [...this.entries.keys(), ...this.waits.keys()]) {
      if (!proposalIds.has(proposalId)) {
        this.entries.delete(proposalId);
        this.waits.delete(proposalId);
      }
    }
  }

  private read(locator: ProposalLocator): Promise<ProposalRead> {
    // One read of a Proposal serves each locator of that Proposal. Its answer is checked against the locator that asks:
    // an answer of another source is a failure that stops. A failure goes to the wait or to the next refresh.
    const earlier = this.entries.get(locator.proposalId);
    if (earlier !== undefined) {
      return earlier.read.then((result) => result.proposal === undefined || sourceFits(result.proposal, locator)
        ? result : { locator, failure: "stop", startHead: result.startHead });
    }
    const startHead = this.heads.get(locator.proposalId);
    const read = this.request(locator).then((result) => ({ ...result, startHead }));
    const entry: Entry = { locator, read };
    this.entries.set(locator.proposalId, entry);
    void read.then((result) => {
      entry.done = result;
      if (this.entries.get(locator.proposalId) !== entry) return;
      // Each answer sets the wait back to 1 s, also an answer that is not current.
      if (result.proposal !== undefined) this.waits.delete(locator.proposalId);
      if (!this.current(locator.proposalId, entry)) {
        this.entries.delete(locator.proposalId);
        this.readAgain();
      } else if (result.failure === "again") this.wait(locator.proposalId, entry);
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
