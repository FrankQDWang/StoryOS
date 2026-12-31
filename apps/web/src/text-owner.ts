import type { GetEditorSessionResponse } from "../../../generated/typescript/storyos-public-release-1/client.mjs";
import { AUTHOR_EDIT_BATCH_IDLE_MS } from "./author-edit-limit.ts";
import type { ChapterHistory, InputMark } from "./chapter-edit-history.ts";
import { uuidV7 } from "./client-identity.ts";
import { DECISION_SEND_LIMIT_MS, limitedFetch } from "./decision-request-limit.ts";
import { primitiveBlocks } from "./earlier-base-catch-up.ts";
import type { CandidateSelectionEdit } from "./editor-types.ts";
import { givesBlocks, namedBlockIds, paragraphsEqual, type CapturedManuscriptEdit, type ManuscriptParagraph } from "./manuscript-doc.ts";
import { changesNothing, inCandidate, inChapter, isSent, takePageTexts } from "./page-texts.ts";
import { refusesRequest } from "./refused-command.ts";
import { createSaveLane, type LaneStep } from "./save-lane.ts";
import { createServerTexts } from "./server-texts.ts";
import { marksEnd, marksGo, ownerOf } from "./text-marks.ts";
import { afterRevision, onCandidate, onChapter, toList } from "./text-place.ts";
import type { TextChange, UnsavedCandidateText, UnsavedText } from "./text-record.ts";
import { unanswered } from "./command-tries.ts";
import { closeKey, requestOf, sendText, unitsOf, type SaveEnd, type SentText } from "./text-save.ts";
import type { TextsPart, TextsView, UnsavedTextsOptions } from "./texts-view.ts";

/**
 * What comes after the Server did not take a text. `refused`: it goes to the list. `closed` and `stale`: it goes again on the
 * text of the Server. `held`: a Block has an open candidate, and the page reads which one. The Blocks go to the list then.
 */
type Stop = "refused" | "closed" | "stale" | "held" | ReadonlySet<string>;

/** The text of the page around one act of the author. */
export interface TextHold {
  /** The sequences of the kept places: a text that comes in one of them goes before each letter of after the press. */
  readonly places: readonly number[];
  flush(): Promise<boolean>;
  /** After `flush`: another Chapter with a text from before the press, for example with letters that wait for its open. */
  elsewhere(): Promise<string | undefined>;
  end(): void;
}

/** A Chapter that the page shows before its Session. */
export interface MadeChapter {
  readonly chapterId: string;
  /** Its text with no letter of the page. `undefined`: the page does not have it yet. */
  blocks(): readonly ManuscriptParagraph[] | undefined;
  readonly history: ChapterHistory;
}

/**
 * The Server never had it (`refused`), it is gone (`deleted`), the page went to another Chapter (`left`), or its letters wait
 * for its open before its delete (`waits`).
 */
export type MadeEnd = "refused" | "deleted" | "left" | "waits";

export type UnsavedTexts = Awaited<ReturnType<typeof createTextOwner>>;

/** One owner of the unsaved texts of one Project. `openUnsavedTexts` gives the one of the page. */
export async function createTextOwner({ baseUrl, scope, fetchImpl, cryptoImpl, openDatabase, hasUnread, reads, ...timers }: UnsavedTextsOptions) {
  const { setTimeoutImpl = (callback, timeout) => globalThis.setTimeout(callback, timeout),
    clearTimeoutImpl = (timer) => { globalThis.clearTimeout(timer); } } = timers;
  const readImpl = limitedFetch(fetchImpl, DECISION_SEND_LIMIT_MS, () => {});
  const mintId = () => uuidV7(cryptoImpl);
  const stops = new Map<string, Stop>();
  const server = createServerTexts();
  let view: TextsView | undefined;
  let over = false;
  // What each call of `flush` that waits looks at.
  const checks = new Set<() => void>();
  const publish = () => {
    if (over) return;
    for (const check of [...checks]) check();
    view = undefined;
    part?.onChange?.();
  };
  const texts = await takePageTexts({ scope, openDatabase, mintId, onChange: publish });
  const { place, writes, inputsOf } = texts;
  const change = (step: TextChange) => texts.change(step, part?.history);
  // The Chapter of the editor part, `null` with none, and `undefined` before the first part.
  let chapterId: string | null | undefined;
  let part: TextsPart | undefined;
  // It takes text beside the Chapter of the part. Its `blocks` can be from before its last save, `saved`. Nothing of it goes before its Session, because the Server can refuse it.
  let made: (MadeChapter & { saved?: readonly ManuscriptParagraph[] }) | undefined;
  let asked = false;
  // The texts up to `through` go. A later one waits for a pause of the input.
  let through = texts.last;
  // The texts up to this one are from before the load. A text keeps its sequence when it goes on a new base.
  const loaded = texts.last;
  // The Chapters with letters from before the load that went into no request: the letters wait for the open of their Chapter.
  const forOpen = new Set<string>();
  let idle: ReturnType<typeof setTimeoutImpl> | undefined;
  // The keys with a request on its way, or with the write before it.
  const flights = new Set<string>();
  // No text of the open Chapter goes before the next part: the Server refused one, and the page does not know why.
  let halted = false;
  // The Server refused the read of a candidate, so its text waits for `tryNow` or the next part.
  let unreadable = false;
  // The Revision of the base when the Server had another text than the one of a save.
  let otherAt: string | undefined;
  // Each hold in its order: the last text that can go before its end, its one Chapter, and true for the press of an act.
  const holds = new Map<symbol, { readonly last: number; readonly chapter?: string | null | undefined; readonly pressed: boolean }>();
  // No input joins a text up to this one.
  let cut = 0;
  let closing: Promise<boolean> | undefined;
  let ends = 0;

  const textsOf = (id: string | null) => texts.all.filter((text) => text.chapter_id === id);
  const ofChapter = () => chapterId === undefined ? texts.all.filter(isSent) : textsOf(chapterId);
  /** True for a Chapter that takes no text on the page. */
  const isAway = (id: string) => chapterId !== undefined && id !== chapterId && id !== made?.chapterId;
  /** The last text that can go before the end of each hold of the open Chapter. */
  const holdsHere = () => [...holds.values()].flatMap(({ last, chapter }) => chapter === undefined || chapter === chapterId ? [last] : []);
  /** The last text that no hold stops. */
  const free = () => Math.min(texts.last, ...holdsHere());
  const hold = (last: number, pressed = false, chapter?: string | null) => {
    const own = Symbol();
    holds.set(own, { last, chapter, pressed });
    return {
      /** After the end it does nothing: ⇧⌘Z can take a ⌘Z away during its `flush`. */
      to(next: number): void { if (holds.has(own)) holds.set(own, { last: next, chapter, pressed }); },
      end(): void {
        holds.delete(own);
        saves.wake();
      },
    };
  };
  const ofCandidate = (owner: string) => texts.all.filter(inCandidate).filter(({ candidate }) => ownerOf(candidate) === owner);
  /** A text of a candidate from before a load: the page does not know the text of the Server yet. It is not in the order. */
  const waitsForRead = (text: UnsavedText) => inCandidate(text) && server.candidate(ownerOf(text.candidate)) === undefined
    && !ofCandidate(ownerOf(text.candidate)).some(isSent);
  const opensAgain = (): LaneStep => {
    if (!asked) {
      asked = true;
      part?.onEarlierBase();
    }
    return "rest";
  };
  /** Stops the sends of the open Chapter. A text of another Chapter goes to the list, and it stops nothing. */
  const halts = ({ chapter_id: chapter }: UnsavedText): LaneStep => {
    if (chapterId !== undefined && chapter !== chapterId) return "next";
    halted = true;
    publish();
    return "rest";
  };
  const ended = (text: SentText, end: SaveEnd): LaneStep => {
    const own = inputsOf(text);
    switch (end.kind) {
      case "applied":
        marksEnd(text, own, end.action);
        if (inChapter(text)) server.applied(text, own, end);
        break;
      case "revised":
        marksEnd(text, own, end.action);
        server.revised(text as UnsavedCandidateText, end.revision, end.session);
        ends += 1;
        void change({ remove: [text], put: afterRevision(texts.all, text.candidate!.revision_id, end.revision) });
        return "next";
      case "no_effect":
        break;
      case "conflicted": case "refused": case "closed":
        stops.set(text.key, end.kind !== "conflicted" ? end.kind : end.reason === "stale_authoritative_head" ? "stale"
          : end.reason === "proposal_head_present" && inChapter(text) ? "held" : "refused");
        publish();
        return "next";
      case "not_taken": {
        if (text.sequence <= loaded && refusesRequest(end.error)) {
          // Each load would end here again, and the Chapter would take no letter.
          stops.set(text.key, "refused");
          publish();
          return "next";
        }
        const { sent: _sent, ...unsent } = text;
        void change({ put: [unsent as UnsavedText] });
        return halts(text);
      }
      case "no_answer":
        return "no_answer";
      case "not_closed":
        return halts(text);
    }
    ends += 1;
    if (inChapter(text) && text.chapter_id === made?.chapterId) made.saved = text.after;
    void change({ remove: [text] });
    return "next";
  };
  /** The Blocks of a refused request that have an open candidate: only their text goes into the list (ADR 0158). */
  const findBlocks = async (text: SentText): Promise<LaneStep> => {
    let open: ReadonlySet<string>;
    try {
      open = await reads.openBlocks(text.chapter_id, readImpl);
    } catch (error) {
      return unanswered(error) ? "no_answer" : halts(text);
    }
    const named = text.sent.author_edit_units.flatMap((unit) => unit.normalized_primitives.flatMap(primitiveBlocks));
    const both = named.filter((block) => open.has(block));
    stops.set(text.key, new Set(both.length > 0 ? both : named));
    publish();
    return "next";
  };
  /** The Server did not take the text, and the page knows all that `placeTexts` needs. */
  const isStopped = ({ key }: UnsavedText) => stops.has(key) && stops.get(key) !== "held";

  /** Puts the texts of the open Chapter on the text of the Server. A text whose request can be at the Server stays as it is. */
  const placeTexts = (): void => {
    const own = ofChapter().filter(inChapter);
    const first = own[0];
    const base = server.session?.base_snapshot;
    if (first !== undefined && (!isSent(first) || isStopped(first))) {
      const stop = stops.get(first.key);
      // An open decision keeps the base, so the same conflict comes again: the text waits for the next part.
      if (stop === "stale" && base?.authoritative_head_revision_id === first.sent?.expected_authoritative_revision_id) halted = true;
      const at = { place, heads: base?.proposal_head_revision_ids.length ?? 0, mintId };
      if (typeof stop === "object" || stop === "refused") void change(onChapter(own, server.blocks, { ...at, ended: stop }));
      else {
        // The texts from before and after the press of a decision that waits stay two texts.
        let [blocks, from] = [server.blocks, 0];
        const [inputs, shown] = [inputsOf(own.at(-1)!), own.at(-1)!.after];
        for (const to of [...holdsHere(), texts.last]) {
          const part = own.filter(({ sequence }) => sequence > from && sequence <= to);
          if (part.length === 0) continue;
          const step = onChapter(part, blocks, at);
          void change(step);
          blocks = step.remove === undefined ? part.at(-1)!.after : step.put?.filter(inChapter).at(-1)?.after ?? blocks;
          from = to;
        }
        inputs.history?.edits.merged(server.blocks, shown, blocks);
      }
    }
    for (const text of ofChapter().filter(inCandidate)) {
      if (stops.has(text.key)) void change(onCandidate(ofCandidate(ownerOf(text.candidate)), place, undefined));
    }
  };

  /** Sends the request. `first` is false when the Server can have it already. */
  const send = async (text: SentText, first: boolean): Promise<LaneStep> => {
    flights.add(text.key);
    const { session } = server;
    const own = session?.base_snapshot.chapter_id === text.chapter_id ? { session } : {};
    try {
      const end = await sendText(text, { baseUrl, scope, fetchImpl, cryptoImpl, ...own, first });
      // A late answer changes nothing. The next owner sends the same key and gets the same Receipt.
      return texts.isOver ? "rest" : ended(text, end);
    } catch {
      return halts(text);
    } finally {
      flights.delete(text.key);
      others.wake();
      candidates.wake();
    }
  };
  /** The next text of the open Chapter and its candidates. There is one order, because a save of the Chapter moves its Revision. */
  const saves = createSaveLane(async () => {
    if (halted || asked || texts.isOver || closing !== undefined) return "rest";
    if (server.isBehind) {
      const read = await server.readAgain(baseUrl, scope.project_id, readImpl);
      if (read !== "other") {
        publish();
        return read;
      }
      // One base opens the Project one time.
      const at = server.session?.base_snapshot.authoritative_head_revision_id;
      if (otherAt !== at) opensAgain();
      else halted = true;
      otherAt = at;
      publish();
      return "rest";
    }
    const text = ofChapter().find((item) => !waitsForRead(item) && (chapterId !== undefined || !isStopped(item)));
    if (text === undefined || flights.has(text.key)) return "rest";
    if (isStopped(text)) {
      // The page opened on a later Revision while the request was on its way, so it has the text of the Server already.
      const head = server.session?.base_snapshot.authoritative_head_revision_id;
      if (stops.get(text.key) !== "stale" || head === undefined || head === text.sent?.expected_authoritative_revision_id) return opensAgain();
      placeTexts();
      return "next";
    }
    if (isSent(text) && stops.has(text.key)) return findBlocks(text);
    if (isSent(text)) return send(text, false);
    const { session } = server;
    if (text.sequence > Math.min(through, free()) || session === undefined) return "rest";
    if (inChapter(text) && !paragraphsEqual(text.before, session.base_snapshot.materialized_revision.blocks)) return opensAgain();
    const own = inputsOf(text);
    if (changesNothing(text) && own.freeBlock === undefined) {
      void change({ remove: [text] });
      return "next";
    }
    const sent = requestOf(text, session, { freeBlock: own.freeBlock, takesBack: marksGo(text, own, session) });
    if (sent === undefined) {
      // It has no form, or it is above a limit.
      stops.set(text.key, "refused");
      return "next";
    }
    // The text takes no letter from here on, so a letter during the write starts the next one.
    const goes = { ...text, sent };
    flights.add(text.key);
    // A command that starts during the write can move the base, so the request does not go.
    if (await change({ put: [goes] }) && !texts.isOver && closing === undefined && text.sequence <= free()) return send(goes, true);
    flights.delete(text.key);
    others.wake();
    if (!texts.isOver) {
      void change({ put: [text] });
      placeTexts();
    }
    return "rest";
  }, timers);

  /** The reads of the candidates with text from before a load. They stop no other text. */
  const candidates = createSaveLane(async () => {
    const waiting = new Map(ofChapter().filter(inCandidate).filter(waitsForRead).map(({ candidate }) => [ownerOf(candidate), candidate]));
    if (waiting.size === 0 || chapterId === undefined || unreadable || texts.isOver) return "rest";
    const steps = await Promise.all([...waiting].map(async ([owner, target]): Promise<LaneStep> => {
      try {
        const read = await reads.candidate(target, readImpl);
        if (texts.isOver || server.candidate(owner) !== undefined) return "next";
        if (read !== undefined) server.readCandidate(owner, read.revision, read.text);
        // A save of another part of the Proposal can end during the read, and the read then has the Revision from before it.
        void change(onCandidate(ofCandidate(owner), place, read && { ...read, revision: server.latest(read.revision) }));
        saves.wake();
        return "next";
      } catch (error) {
        if (unanswered(error)) return "no_answer";
        unreadable = true;
        publish();
        return "next";
      }
    }));
    return steps.includes("no_answer") ? "no_answer" : "next";
  }, timers);

  /**
   * The texts of the Chapters that no editor shows go into the list, or they wait for its open (`forOpen`). The key of a
   * request closes first (ADR 0159).
   */
  const others = createSaveLane(async () => {
    // A Chapter with a request on its way comes after the end of that request.
    const busy = new Set(texts.all.filter(({ key }) => flights.has(key)).map(({ chapter_id: chapter }) => chapter));
    const text = texts.all.find(({ chapter_id: chapter }) => isAway(chapter) && !busy.has(chapter) && !forOpen.has(chapter));
    if (text === undefined || texts.isOver) return "rest";
    const own = () => textsOf(text.chapter_id);
    const open = () => own().filter(isSent).find((item) => !stops.has(item.key));
    const sent = open();
    if (sent !== undefined) {
      flights.add(sent.key);
      const end = await closeKey(sent, { baseUrl, scope, fetchImpl, cryptoImpl }).catch(() => undefined);
      flights.delete(sent.key);
      saves.wake();
      if (texts.isOver) return "rest";
      // A refusal is for example an expired login, and the close goes again after the pauses.
      return end === undefined || end.kind === "not_closed" ? "no_answer" : ended(sent, end);
    }
    const chapters = await reads.chapters(readImpl).catch(() => undefined);
    if (chapters === undefined) return "no_answer";
    const canWait = chapters.has(text.chapter_id) && inChapter(text) && own().every((item) => inChapter(item) && !isSent(item) && item.sequence <= loaded);
    // The author can be back in the Chapter.
    if (!isAway(text.chapter_id) || open() !== undefined) return "next";
    if (canWait) {
      forOpen.add(text.chapter_id);
      publish();
    } else void change(toList(own(), place, { chapterRemoved: !chapters.has(text.chapter_id) }));
    return "next";
  }, timers);
  const lanes = [saves, candidates, others];

  const clearIdle = () => { if (idle !== undefined) clearTimeoutImpl(idle); };
  const goesNow = () => {
    clearIdle();
    through = texts.last;
    saves.wake();
  };
  /** The network, the author, or an act that needs the text is back: each step goes at once. */
  const tryNow = () => {
    if (over) return;
    unreadable = false;
    void writes.write();
    if (asked) part?.onEarlierBase();
    for (const lane of lanes) lane.now();
  };
  globalThis.addEventListener("online", tryNow);
  saves.wake();

  /** Sends the texts up to `last`. True when the Server has them all. It ends with the present try, not with a later one. */
  const sendsTo = async (last: number): Promise<boolean> => {
    void writes.write();
    candidates.now();
    await candidates.rests();
    through = Math.max(through, last);
    saves.now();
    const isDone = () => !server.isBehind && !ofChapter().some(({ sequence }) => sequence <= last);
    // The sends go on while the author writes, so their rest is not the end of this wait.
    return new Promise((resolve) => {
      const end = () => {
        checks.delete(check);
        resolve(isDone());
      };
      const check = () => { if (isDone()) end(); };
      checks.add(check);
      check();
      void saves.rests().then(end);
    });
  };

  /** The text of the open Chapter, or of the one of `makes`, before the text with the sequence `at`. */
  const textBefore = (id: string, at = Infinity) => {
    const last = textsOf(id).filter(inChapter).filter(({ sequence }) => sequence < at).at(-1);
    return { last, blocks: last?.after ?? (id === chapterId ? server.blocks : made!.saved ?? made!.blocks()!) };
  };
  /** The text of an input, and the last text with the same target. `given` is false when the editor has another text than the page. */
  const chapterInput = (edit: CapturedManuscriptEdit, into: string, at = Infinity) => {
    const { last, blocks: before } = textBefore(into, at);
    const text: UnsavedText = { ...texts.newText(into), before, after: edit.resultingBlocks };
    return { last, text, given: givesBlocks(before, edit, edit.resultingBlocks), block: namedBlockIds(edit)[0] };
  };
  const candidateInput = ({ target, priorText, resultingBody }: CandidateSelectionEdit) => {
    const candidate = { ...target, revision_id: server.latest(target.revision_id) };
    const owner = ownerOf(candidate);
    const last = ofCandidate(owner).at(-1);
    if (last === undefined && server.candidate(owner)?.revisions.includes(candidate.revision_id) !== true) {
      server.readCandidate(owner, candidate.revision_id, priorText);
    }
    const before = last?.after ?? server.candidate(owner)?.text ?? priorText;
    const text: UnsavedText = { ...texts.newText(chapterId!), candidate, before, after: resultingBody };
    return { last, text, given: before === priorText, block: candidate.manuscript_block_id };
  };
  return {
    /** The store has a text that this page cannot read. */
    unread: texts.unread || hasUnread?.() === true,
    snapshot(): TextsView {
      if (view !== undefined) return view;
      const own = ofChapter();
      const textWaits = texts.all.some(({ chapter_id: chapter }) => !forOpen.has(chapter));
      return view = { blocks: own.filter(inChapter).at(-1)?.after ?? server.blocks, candidates: server.candidatesWith(own),
        chapterSaved: own.length === 0 && !server.isBehind,
        saveState: halted || unreadable || writes.lost || writes.failed ? "needs_attention" : textWaits || server.isBehind || writes.waits ? "saving" : "saved",
        textWaits,
        waitsForOpen: texts.all.some(({ chapter_id: chapter }) => forOpen.has(chapter)),
        texts: own, session: server.session, halted, onlyOnPage: writes.onlyOnPage, lost: writes.lost, ends, listWrites: writes.listWrites };
    },

    /**
     * Waits for the ends of the requests from before the load, until the first one with no answer, `limitMs` at most (#1972).
     * An open reads the Session after it.
     */
    async sentEnds(limitMs: number): Promise<void> {
      let timer: ReturnType<typeof setTimeoutImpl>;
      await Promise.race([saves.rests(), new Promise<void>((resolve) => { timer = setTimeoutImpl(resolve, limitMs); })]);
      clearTimeoutImpl(timer!);
    },
    /**
     * An editor part shows the Chapter of `read`, or the Project has no Chapter. The later one of `read` and the Session of the
     * page counts. In this one step the texts go on its text, and each later `snapshot` has the result. Gives the end of the part.
     */
    adopt(read: GetEditorSessionResponse | undefined, next?: TextsPart): () => void {
      part = next;
      [asked, halted, unreadable] = [false, false, false];
      if (read === undefined) server.clear();
      else server.install(read);
      chapterId = server.session?.base_snapshot.chapter_id ?? null;
      if (made?.chapterId === chapterId) made = undefined;
      if (chapterId !== null) forOpen.delete(chapterId);
      placeTexts();
      through = texts.last;
      publish();
      for (const lane of lanes) lane.now();
      return () => { if (part === next) part = undefined; };
    },

    /**
     * The page shows a Chapter before its Session, and `join` takes its text until its Session. The returned function ends
     * this: the text goes into 本地恢复内容 with the reason of `end`. It gives false when the Chapter opened.
     */
    makes(next: MadeChapter): (end: MadeEnd) => boolean {
      const own = made = { ...next };
      view = undefined;
      return (end) => {
        if (made === own) made = undefined;
        if (chapterId === next.chapterId) return false;
        if (end === "waits") forOpen.add(next.chapterId);
        else if (end !== "left") void change(toList(textsOf(next.chapterId), place, { chapterRemoved: end === "deleted" }));
        publish();
        others.wake();
        return true;
      };
    },

    /** The Chapters that the tree has now. The letters that wait for another one go into the list. */
    treeHas(has: (id: string) => boolean): void {
      for (const id of forOpen) {
        if (has(id)) continue;
        forOpen.delete(id);
        void change(toList(textsOf(id), place, { chapterRemoved: true }));
      }
    },

    /** The text of the Chapter `id` of `makes`, with its letters. */
    textOf: (id: string) => made?.chapterId === id ? textBefore(id).blocks : undefined,

    /**
     * Takes one input of the open Chapter, or of the Chapter `into` of `makes`. Gives the key of its text, or `undefined` when the page takes no more input: then the text of the
     * editor is in the list whole, because it is not the text of the page or another page has the edit. After `close`, or with
     * no Chapter for it, it does nothing. `atOnce` is for an input that ends a run, for example a paste.
     */
    join(edit: CapturedManuscriptEdit | CandidateSelectionEdit, { mark, atOnce = false, into = chapterId }: { mark?: InputMark | undefined; atOnce?: boolean; into?: string | null | undefined } = {})
      : string | undefined {
      if (over || typeof into !== "string" || into !== chapterId && into !== made?.chapterId) return undefined;
      const { last, text: fresh, given, block } = edit.kind === "candidate_selection" ? candidateInput(edit) : chapterInput(edit, into, mark?.at);
      if (!given || writes.lost) {
        void change(toList([fresh], place));
        return undefined;
      }
      const cancels = mark?.move === "cancel";
      const alone = cancels || edit.kind === "move_block";
      // A step of ⌘Z and another input have two texts, so that the save of the step can name what it takes back.
      const joins = mark?.at === undefined && last !== undefined && last === textsOf(into).at(-1) && !isSent(last) && !alone && last.sequence > cut
        && inputsOf(last).alone !== true
        && inputsOf(last).marks.some(({ move }) => move !== undefined) === (mark?.move !== undefined);
      const joined = mark?.at !== undefined ? { ...fresh, sequence: mark.at }
        : joins ? { ...fresh, sequence: last.sequence, key: last.key, before: last.before } as UnsavedText : fresh;
      const heads = into === chapterId ? server.session?.base_snapshot.proposal_head_revision_ids : [];
      const text = joins && !changesNothing(joined) && unitsOf(joined, heads?.length ?? 0) === undefined ? fresh : joined;
      texts.setInputs(text.key, { marks: [...inputsOf(text).marks, ...mark === undefined ? [] : [mark]], history: into === chapterId ? part?.history : made!.history, alone,
        freeBlock: cancels ? block : undefined });
      // The text before a new one goes now.
      if (text === fresh || mark?.at !== undefined) through = texts.last;
      if (changesNothing(text) && !cancels) {
        // A letter and its deletion: the Server has this text.
        void change({ remove: [text] });
      } else void change({ put: [text] });
      saves.wake();
      clearIdle();
      if (atOnce) goesNow();
      else idle = setTimeoutImpl(goesNow, AUTHOR_EDIT_BATCH_IDLE_MS);
      return text.key;
    },

    /** Sends the texts from before the call (`sendsTo`). A letter after it starts a text of its own, so the wait does not become longer. */
    flush(): Promise<boolean> {
      cut = texts.last;
      return sendsTo(cut);
    },
    /**
     * The press of an act that needs the Server: at its turn, `flush` sends the texts from before the press, and the ones in
     * the `kept` places after them. Each later one waits for `end`. A command of the tree (`ofTree`) is an act of each Chapter.
     * `into` is the Chapter of the act.
     */
    press(kept = 0, ofTree = false, into = chapterId): TextHold {
      const first = texts.keepPlaces(kept);
      const places = Array.from({ length: kept }, (_, at) => first + at);
      cut = texts.last;
      const [last, own] = [cut, hold(cut, true, ofTree ? undefined : into)];
      return {
        places,
        async flush() {
          own.to(last);
          const saved = await sendsTo(last);
          own.to(0);
          return saved;
        },
        async elsewhere() {
          await others.rests();
          return texts.all.find(({ sequence, chapter_id: chapter }) => sequence <= last && chapter !== chapterId)?.chapter_id ?? undefined;
        },
        end: own.end,
      };
    },
    /** True when the Chapter has texts with no end, and each one is from after the press of an act that waits or runs. */
    get waitsForAct(): boolean {
      const pressed = [...holds.values()].flatMap(({ last, chapter, pressed: ofAct }) =>
        ofAct && (chapter === undefined || chapter === chapterId) ? [last] : []);
      return !server.isBehind && ofChapter().length > 0 && ofChapter().every(({ sequence }) => sequence > Math.min(texts.last, ...pressed));
    },
    /** True when the last state is in the store, or in the list when another page has the edit. */
    written: () => writes.write(),
    /** True when the text with the key has no end. */
    isOpen: (key: string): boolean => texts.all.some((text) => text.key === key),
    /** No new request goes until the caller calls the returned function. One that went out goes on, and so does its repeat. */
    pause(): () => void { return hold(0).end; },
    /** After `pause`: waits for the saves that went out. True when the Server has no text that the page has no answer for. */
    async sendsEnd(): Promise<boolean> {
      await saves.rests();
      return !server.isBehind && !ofChapter().some(isSent);
    },
    /** The Session of the open Chapter after a decision or an Author Undo of the page. The texts go on its text. */
    installs(read: GetEditorSessionResponse): void {
      server.install(read);
      placeTexts();
      publish();
      saves.wake();
    },
    /** An Author Undo of a decision gave the Proposal of the Revision `of` its next one `to`: the letters in its other candidates go on that. */
    follows(of: string, to: string): void {
      const from = server.latest(of);
      if (from === to) return;
      server.follows(from, to);
      void change({ put: afterRevision(texts.all, from, to) });
    },
    tryNow,
    /** True from the call of `close`, until no place takes the last letters. */
    get closes(): boolean { return closing !== undefined; },
    /**
     * The page loses the edit, or shows no Project. The last state goes to the store, and nothing after that. False when no
     * place takes it, for example on a full disk: the owner goes on then, because the page is the one place of the letters.
     * The texts of a deleted Project go with it.
     */
    close(deleted = false): Promise<boolean> {
      return closing ??= (async () => {
        if (!await texts.close(deleted)) {
          closing = undefined;
          saves.wake();
          return false;
        }
        view = this.snapshot();
        over = true;
        clearIdle();
        globalThis.removeEventListener("online", tryNow);
        for (const lane of lanes) lane.close();
        part = undefined;
        return true;
      })();
    },
  };
}
