import { type AuthorQueue, type Entry, isCommand, isUndo, undosOf } from "./author-queue.ts";
import type { ServerActs } from "./chapter-edit-history.ts";
import { afterReplace, type PlaceRow, replacementCounts, type ReplacementPlaces, withChoice } from "./replacement-view.ts";

/** One 替换 or 不换 of the author on a card since the load. */
interface Made {
  /** The place of its entry, and of the latest act of the author directly after its press. */
  readonly place: number;
  readonly since: number;
  /** What the card showed at the press, and what it shows after it. */
  readonly before: ReplacementPlaces;
  readonly after: ReplacementPlaces;
  /** A read has the result of its answer. */
  readonly read: boolean;
}
interface Card {
  places: ReplacementPlaces | undefined;
  made: readonly Made[];
  /** The number of the latest read. A change of the card on this page ends each earlier one. */
  turn: number;
  /** The number of the saves at the start of the read that gave `places`, and of the read in flight. */
  known: number | undefined;
  reads: number | undefined;
}

/** What a card shows. */
export interface ShownReplacement {
  /** `undefined` before the first read: the read of the Run gives the counts of the call. */
  places: ReplacementPlaces | undefined;
  /** The page does not have the state of the Server after an act of the author on this card, so its buttons wait. */
  waits: boolean;
  /** The next ⌘Z takes the last 替换 of this card back. */
  undoes: boolean;
  /** The places to change of each pair at the press of 不换 of the card, while the card is refused. */
  refused: readonly number[] | undefined;
}

/**
 * The replacements that the assistant suggests in the open Project (ADR 0170), with the one copy of the present places of
 * each card, which the card, the drawer, and the two buttons use. Each act shows at its press, and it goes through the
 * queue of the page (ADR 0164). The Server gives the state after each answer and after each ⌘Z.
 */
export interface ReplacementCards {
  subscribe: (listener: () => void) => () => void;
  /** It changes with each change of what a card shows. */
  version: () => number;
  of: (toolCallId: string) => ShownReplacement;
  /** The author comes to the card or to its drawer: a card with no read, or with one from before a save, reads. */
  comes: (toolCallId: string) => void;
  /** Something in the manuscript was saved. */
  saved: () => void;
  /** `press` puts the act into the queue, and `began` runs when it is there. */
  replace: (toolCallId: string, press: (began: () => void) => void) => void;
  refuse: (toolCallId: string, press: (began: () => void) => void) => void;
  /** `press` puts the choice into the queue. Its `ended` tells if the Server has it. */
  choose: (toolCallId: string, row: PlaceRow, change: boolean, press: (ended: (applied: boolean) => void) => void) => void;
  close: () => void;
}

/** The acts that change what a card shows: a read during one of them can have the state before it. */
const changesCards = (entry: Entry) => isUndo(entry) || isCommand(entry)
  && (entry.act.kind === "replace" || entry.act.kind === "refuse-replacement" || entry.act.kind === "choose-place");

export function createReplacementCards({ queue, acts, read }: {
  queue: { snapshot: () => { entries: readonly Entry[] }; subscribe: AuthorQueue["subscribe"] };
  acts: () => Pick<ServerActs, "last" | "at">;
  read: (toolCallId: string) => Promise<ReplacementPlaces>;
}): ReplacementCards {
  const cards = new Map<string, Card>();
  const listeners = new Set<() => void>();
  let version = 0;
  let saves = 0;
  const tell = () => {
    version += 1;
    for (const listener of [...listeners]) listener();
  };
  const cardOf = (id: string): Card => {
    const card = cards.get(id) ?? { places: undefined, made: [], turn: 0, known: undefined, reads: undefined };
    cards.set(id, card);
    return card;
  };
  const entries = () => queue.snapshot().entries;
  const busy = () => entries().some(changesCards);
  const waits = ({ place }: Made) => entries().some((entry) => entry.place === place);
  const undoing = ({ place }: Made) => undosOf(entries()).some(({ at }) => at === place);
  /** The act has no effect now: the Server refused it, or ⌘Z took it back. */
  const gone = (made: Made) => !waits(made) && acts().at(made.place) === undefined;

  const readNow = (id: string) => {
    const card = cardOf(id);
    if (busy()) return;
    const mine = ++card.turn;
    const from = saves;
    card.reads = from;
    void read(id).then((places) => {
      if (mine !== card.turn) return;
      Object.assign(card, { places, known: from, reads: undefined });
      card.made = card.made.filter((made) => !gone(made)).map((made) => ({ ...made, read: true }));
      tell();
    }, () => { if (mine === card.turn) card.reads = undefined; });
  };
  const endsRead = (card: Card) => {
    card.turn += 1;
    card.reads = undefined;
  };
  const shownPlaces = (card: Card): ReplacementPlaces | undefined => {
    const back = card.made.find((made) => undoing(made) || gone(made));
    const last = card.made.at(-1);
    return back !== undefined ? back.before : last !== undefined && !last.read ? last.after : card.places;
  };
  let wasBusy = false;
  const stopQueue = queue.subscribe(() => {
    const now = busy();
    if (wasBusy && !now) {
      // No read is from after the last act, or the Server refused a choice while another act was there.
      for (const [id, card] of cards) {
        if (card.places !== undefined && card.known === undefined || card.made.some((made) => !made.read || gone(made))) readNow(id);
      }
    }
    wasBusy = now;
    if (cards.size > 0) tell();
  });
  const act = (id: string, after: (before: ReplacementPlaces) => ReplacementPlaces, press: (began: () => void) => void) => {
    press(() => {
      const card = cardOf(id);
      const before = shownPlaces(card);
      if (before === undefined) return;
      endsRead(card);
      card.known = undefined;
      card.made = [...card.made, { place: entries().at(-1)!.place, since: acts().last, before, after: after(before), read: false }];
      tell();
    });
  };
  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    version: () => version,
    of: (id) => {
      const card = cards.get(id);
      const last = card?.made.at(-1);
      const holds = last !== undefined && !undoing(last) && !gone(last);
      return { places: card && shownPlaces(card), waits: card !== undefined && shownPlaces(card) !== card.places,
        undoes: holds && last.after.state !== "refused" && last.since === acts().last,
        refused: holds && last.after.state === "refused" ? replacementCounts(last.before).pairs : undefined };
    },
    comes: (id) => {
      const { known, reads } = cardOf(id);
      if (known !== saves && reads !== saves) readNow(id);
    },
    saved: () => { saves += 1; },
    replace: (id, press) => { act(id, afterReplace, press); },
    refuse: (id, press) => { act(id, (before) => ({ ...before, state: "refused", chapters: [] }), press); },
    choose: (id, row, change, press) => {
      const card = cardOf(id);
      if (card.places === undefined) return;
      endsRead(card);
      card.places = withChoice(card.places, { blockId: row.block.manuscript_block_id, digest: row.block.text_digest, at: row.at, change });
      tell();
      press((applied) => {
        if (applied) return;
        card.known = undefined;
        readNow(id);
      });
    },
    close: () => {
      stopQueue();
      for (const card of cards.values()) card.turn += 1;
    },
  };
}
