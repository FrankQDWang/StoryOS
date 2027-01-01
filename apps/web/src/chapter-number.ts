/** The live Chapters of a book, in its order. */
export type ChapterOrder = { volumes: readonly { chapters: readonly { chapter_id: string; title: string }[] }[] };

/** What a reader shows for a Chapter. The stored title stays as the author typed it. */
export interface ShownTitle {
  /** Its title as the Server has it. */
  readonly stored: string;
  /** Its place among the numbered Chapters. A 楔子 or a 番外 has none. */
  readonly number: number | undefined;
  /** The title with no number, or nothing. */
  readonly name: string;
  readonly shown: string;
}

// The same rule as `crates/storyos-core/src/chapter_title.rs`. `fixtures/chapter-titles/books.json` tests both.
// 第一回合 and 第一节课 are names.
const TYPED_NUMBER = /^第(?:\d+|[零〇一二两三四五六七八九十百千万]+)(?:章|[回节](?=$|[\p{White_Space}：:、.·\-—]))[\p{White_Space}：:、.·\-—]*/u;
// The white space of Rust: `\s` and `trim` also take U+FEFF.
const SPACES_AROUND = /^\p{White_Space}+|\p{White_Space}+$/gu;
const NO_NUMBER = /^(?:番外|(?:楔子|序章|序言|序幕|序|引子|前言|后记|尾声)(?![\p{Alphabetic}\p{N}]))/u;

export const chapterNameOf = (title: string): string => title.replace(SPACES_AROUND, "").replace(TYPED_NUMBER, "");
/** The title that is stored for a Chapter with no name. No reader shows its number. */
export const numberOnly = (number: number): string => `第${number}章`;

/** The title of a Volume, or of a Chapter that the page does not find in its tree. */
export const storedTitle = (stored: string): ShownTitle => ({ stored, number: undefined, name: stored, shown: stored });

/** The titles of the live Chapters, by their ids. */
export function chapterTitles({ volumes }: ChapterOrder): ReadonlyMap<string, ShownTitle> {
  let numbered = 0;
  return new Map(volumes.flatMap(({ chapters }) => chapters.map(({ chapter_id: id, title: stored }) => {
    const name = chapterNameOf(stored);
    const number = NO_NUMBER.test(name) ? undefined : numbered += 1;
    return [id, { stored, number, name,
      shown: number === undefined ? name : name === "" ? numberOnly(number) : `${numberOnly(number)} ${name}` }] as const;
  })));
}
