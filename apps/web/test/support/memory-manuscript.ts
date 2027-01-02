/**
 * The manuscript of the Memory replay (issue 2810). It has no label: the events are in a file that only the report and the
 * examination of the payloads read. The scenes are original text, written for this repository. 24 Chapters have one written scene of their own, which is an event
 * that a later scene can need. Each Chapter also has ordinary scenes, which the numbers below choose and fill in, so the manuscript
 * is the same each time. Most of the ordinary events close in some Chapters, and some stay open. It is no real prose.
 */
import manuscript from "../../../../fixtures/continuation-cases/memory-losses/manuscript.json" with { type: "json" };

export type Chapter = { title: string; blocks: string[] };
type Thread = { kind: string; open: string[]; close: string[] };
/** The names of an ordinary event, which its later part has too. */
type Names = Record<string, string>;

export const LAST_CHAPTER = 300;
const written = new Map(manuscript.written.map((each) => [each.chapter, each]));
const threads: Thread[] = manuscript.threads;
const KINDS = [...new Set(threads.map(({ kind }) => kind))];
const TOWNS = [...new Set(manuscript.written.map(({ town }) => town))];
const PEOPLE = [..."赵钱孙李周吴郑王冯陈蒋沈杨朱秦许何吕施张"].flatMap((family) => ["阿福", "三叔", "老大", "老四", "掌柜"].map((given) => family + given));
const TRADES = ["卖豆腐的", "磨坊的", "打铁的", "编筐的", "开茶馆的", "做酱的", "裁衣服的", "卖瓜的", "养鸭的", "贩布的", "修鞋的", "卖油的"];
const COUNTS = ["三", "四", "五", "六", "八", "十", "十二", "十六", "二十"];
const DAYS = ["五", "七", "十", "十二", "十五", "二十"];
const COINS = ["二十", "三十", "四十", "六十", "八十", "一百二十", "三百"];

const fill = (blocks: readonly string[], names: Names) =>
  blocks.map((block) => block.replace(/\{([^}]+)\}/gu, (_, name: string) => names[name]!));

/** The Chapters from 1 to 300. Each Chapter depends only on those before it. */
export const CHAPTERS: readonly Chapter[] = (() => {
  let state = 2810;
  const below = (count: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return (state >>> 16) % count;
  };
  const pick = <Value>(from: readonly Value[]) => from[below(from.length)]!;
  const open: { thread: Thread; names: Names; closes: number }[] = [];
  return Array.from({ length: LAST_CHAPTER }, (_, index) => {
    const number = index + 1;
    const own = written.get(number);
    const town = own?.town ?? pick(TOWNS);
    const other = pick(TOWNS.filter((each) => each !== town));
    const daily = (place: number) => fill(manuscript.daily[(number * 5 + place * 3) % manuscript.daily.length]!,
      { 镇: town, 数: pick(COUNTS), 钱: pick(COINS) });
    // The event of a written Chapter has two ordinary events of its kind beside it.
    const kinds = own === undefined ? [pick(KINDS), pick(KINDS)] : [own.kind, own.kind, pick(KINDS)];
    const opened = kinds.map((kind, place) => {
      const same = threads.filter((each) => each.kind === kind);
      const thread = own !== undefined && place < 2 ? same[place]! : pick(same);
      const names = { 镇: town, 他镇: other, 甲: pick(PEOPLE), 乙: pick(PEOPLE), 业: pick(TRADES), 数: pick(COUNTS), 日: pick(DAYS), 钱: pick(COINS) };
      if (names.甲 === names.乙) names.乙 = "周先生";
      // One of six stays open.
      if (below(6) > 0) open.push({ thread, names, closes: number + 3 + below(10) });
      return fill(thread.open, names);
    });
    const closed = open.filter(({ closes }) => closes === number).map(({ thread, names }) => fill(thread.close, names));
    const scenes = [daily(0), opened[0]!, daily(1), ...own === undefined ? [] : [own.blocks], daily(2), ...opened.slice(1), daily(3),
      ...closed, ...Array.from({ length: own === undefined ? 2 : 6 }, (_, more) => daily(4 + more))];
    return { title: town, blocks: scenes.flat() };
  });
})();

/** A scene that the author started, and its town. It is the last Chapter of the manuscript when the request goes out. */
export const STARTED_SCENES: readonly { id: string; chapter: Chapter }[] =
  manuscript.scenes.map(({ id, town, blocks }) => ({ id, chapter: { title: town, blocks } }));
