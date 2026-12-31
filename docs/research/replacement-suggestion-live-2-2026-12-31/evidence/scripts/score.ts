// The score of one card against the known answers of the tracked fixture
// (crates/storyos-core/src/replacement_manuscript.json). Pure functions, with no request and no read.

export type Pair = { text: string; replacement: string; doubt: boolean };
export type Fixture = { chapters: { title: string; paragraphs: string[] }[];
  requests: { id: string; message: string; pairs: Pair[] }[] };
export type Answer = "换" | "不换" | "拿不准";
export type Side = "change" | "keep" | "unsure";
/** One place of the card: the paragraph, and the change that it names. */
export type Shown = { chapter: number; paragraph: number; start: number; text: string; replacement: string; side: Side; reason?: string };
export type Known = { chapter: number; paragraph: number; start: number; text: string; replacement: string; doubt: boolean; answer: Answer };

const MARK = /〔(换|不换|拿不准)〕/gu;
export const plain = (paragraph: string) => paragraph.replaceAll(MARK, "");

/** Each place of the names of one request, with its known answer: one pass, and the longest name wins. */
export function known(fixture: Fixture, pairs: Pair[]): Known[] {
  const names = pairs.toSorted((a, b) => b.text.length - a.text.length);
  return fixture.chapters.flatMap(({ paragraphs }, chapter) => paragraphs.flatMap((marked, paragraph) => {
    const answers = new Map<number, Answer>();
    let removed = 0;
    for (const mark of marked.matchAll(MARK)) {
      answers.set(mark.index - removed, mark[1] as Answer);
      removed += mark[0].length;
    }
    const text = plain(marked);
    const places: Known[] = [];
    for (let at = 0; at < text.length;) {
      const name = names.find((each) => text.startsWith(each.text, at));
      if (name === undefined) { at += 1; continue; }
      const answer = name.doubt ? answers.get(at + name.text.length) : "换";
      if (answer === undefined) throw new Error(`no answer: ${text.slice(at)}`);
      places.push({ chapter, paragraph, start: at, ...name, answer });
      at += name.text.length;
    }
    return places;
  }));
}

/** The part of a change that is different, so that 秦船长 → 秦老大 and 船长 → 老大 are the same change. */
function key({ chapter, paragraph, start, text, replacement }: { chapter: number; paragraph: number; start: number; text: string; replacement: string }): string {
  let from = 0;
  while (from < text.length && from < replacement.length && text[from] === replacement[from]) from += 1;
  let end = 0;
  while (end < text.length - from && end < replacement.length - from && text.at(-1 - end) === replacement.at(-1 - end)) end += 1;
  return JSON.stringify([chapter, paragraph, start + from, text.slice(from, text.length - end), replacement.slice(from, replacement.length - end)]);
}

const line = (fixture: Fixture, place: Shown | Known) => ({ chapter: fixture.chapters[place.chapter]!.title,
  sentence: plain(fixture.chapters[place.chapter]!.paragraphs[place.paragraph]!), at: place.start, change: `${place.text} → ${place.replacement}` });

export function score(fixture: Fixture, pairs: Pair[], shown: Shown[]) {
  const answers = new Map(known(fixture, pairs).map((place) => [key(place), place]));
  const seen = new Set(shown.map(key));
  const row = (place: Shown) => ({ ...line(fixture, place), reason: place.reason ?? null, answer: answers.get(key(place))?.answer ?? "not a place of the fixture" });
  const of = (side: Side) => shown.filter((place) => place.side === side).map(row);
  const [change, keep, unsure] = [of("change"), of("keep"), of("unsure")];
  const absent = [...answers].filter(([each, { answer }]) => answer === "换" && !seen.has(each)).map(([, place]) => line(fixture, place));
  // 秦船长 → 秦老大 is a known pair, because its places are the ones of 船长.
  const pairs_not_known = [...new Set(shown.map(({ text, replacement }) => `${text} → ${replacement}`))]
    .filter((pair) => !shown.some((place) => `${place.text} → ${place.replacement}` === pair && answers.has(key(place))));
  const known_answers = Object.fromEntries((["换", "不换", "拿不准"] as const).map((answer) => [answer, [...answers.values()].filter((each) => each.answer === answer).length]));
  return {
    known_answers,
    pairs_not_known,
    right_changes: change.filter(({ answer }) => answer === "换").length,
    wrong_changes: change.filter(({ answer }) => answer !== "换"),
    stayed_by_mistake: [...keep.filter(({ answer }) => answer === "换"), ...absent.map((each) => ({ ...each, reason: "the card does not have the place", answer: "换" }))],
    not_sure: unsure,
    stayed_and_not_sure_in_the_fixture: keep.filter(({ answer }) => answer === "拿不准"),
    right_keeps: keep.filter(({ answer }) => answer === "不换").length,
  };
}

/** The arguments of a call with the known answers, for the rehearsal with the fake model. `plant` puts wrong results in it. */
export function answered(fixture: Fixture, pairs: Pair[], blocks: string[][], plant: boolean): string {
  const places = known(fixture, pairs);
  const number = ({ chapter, paragraph, start, text }: Known) => {
    const whole = plain(fixture.chapters[chapter]!.paragraphs[paragraph]!);
    return Array.from({ length: start + 1 }, (_none, at) => whole.startsWith(text, at)).filter(Boolean).length;
  };
  return JSON.stringify({ summary: "全书都找过了。", note: null, pairs: pairs.map((pair) => {
    if (!pair.doubt) return { text: pair.text, replacement: pair.replacement, places: null };
    const own = places.filter(({ text }) => text === pair.text);
    const side = (place: Known): Side => place.answer === "换" ? "change" : place.answer === "不换" ? "keep" : "unsure";
    const sides = own.map((place) => ({ place, side: side(place) }));
    if (plant) {
      // One wrong change, one place that is not sure, and one place that stays by mistake.
      sides.find((each) => each.side === "keep")!.side = "change";
      const [first, second] = sides.filter((each) => each.place.answer === "换");
      first!.side = "unsure";
      second!.side = "keep";
    }
    const list = (of: Side) => sides.filter((each) => each.side === of).map(({ place }) => ({ block_id: blocks[place.chapter]![place.paragraph]!, match: number(place),
      ...of === "change" ? {} : { reason: of === "keep" ? "说的不是他" : "都说得通" } }));
    return { text: pair.text, replacement: pair.replacement, places: { change: list("change"), keep: list("keep"), unsure: list("unsure") } };
  }) });
}
