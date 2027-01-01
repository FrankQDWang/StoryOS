import noto from "./fonts/noto.css?url";
import round from "./fonts/round.css?url";
import wenkai from "./fonts/wenkai.css?url";
import yozai from "./fonts/yozai.css?url";

/**
 * The look, the font, and the text size that the author chose for this browser (docs/design/ui-standards.md, "The looks"
 * and "The fonts and the text size"). index.html loads this module before the first frame, so it imports no other module:
 * the build writes each address of a style sheet into it.
 */

export const DAY_LOOKS = ["paper", "folio", "moss", "swiss"] as const;
export const NIGHT_LOOKS = ["ink", "moon"] as const;
type DayLook = typeof DAY_LOOKS[number];
type NightLook = typeof NIGHT_LOOKS[number];
export type Look = DayLook | NightLook;

export const FONTS = ["song", "noto", "fangsong", "kai", "wenkai", "yozai", "hei", "round"] as const;
export type Font = typeof FONTS[number];
export const TEXT_SIZES = ["smallest", "smaller", "standard", "larger", "largest"] as const;
export type TextSize = typeof TEXT_SIZES[number];

/** The fonts that the Server has. Each other font is on the computer. */
const SHEETS: { readonly [font in Font]?: string } = { noto, wenkai, yozai, round };

/** The chosen look, or `auto` for the look of the system, and the last day look and the last night look for `auto`. */
export interface LookChoice { readonly chosen: Look | "auto"; readonly day: DayLook; readonly night: NightLook }

/** One choice of this browser. Each open tab shows it, and the next page load starts with it. */
export interface Choice<Value> {
  /** The choice of this page, the same object until the next change. */
  now(): Value;
  /** Shows the choice of the author now, and keeps it for each page of this browser. */
  choose(next: Value): void;
  /** Calls `watcher` after each change of the choice, also one of another tab, until the returned function runs. */
  watch(watcher: () => void): () => void;
}

function choiceOf<Value>(key: string, read: (kept: string | null) => Value, write: (value: Value) => string,
  show: (value: Value) => void): Choice<Value> {
  const watchers = new Set<() => void>();
  const kept = () => {
    try {
      return read(globalThis.localStorage.getItem(key));
    } catch {
      return read(null);
    }
  };
  let value = kept();
  const change = (next: Value) => {
    value = next;
    show(value);
    for (const watcher of watchers) watcher();
  };
  show(value);
  globalThis.addEventListener("storage", (event) => {
    // The key is null when another tab clears the storage.
    if (event.key === key || event.key === null) change(kept());
  });
  return {
    now: () => value,
    choose(next) {
      change(next);
      try {
        globalThis.localStorage.setItem(key, write(next));
      } catch {
        // The page has the choice until its reload.
      }
    },
    watch(watcher) {
      watchers.add(watcher);
      return () => { watchers.delete(watcher); };
    },
  };
}

const root = document.documentElement;
const systemNight = matchMedia("(prefers-color-scheme: dark)");
const START: LookChoice = { chosen: "auto", day: "paper", night: "ink" };

const isDay = (value: string | undefined): value is DayLook => DAY_LOOKS.some((look) => look === value);
const isNight = (value: string | undefined): value is NightLook => NIGHT_LOOKS.some((look) => look === value);

const withLook = (choice: LookChoice, chosen: Look | "auto"): LookChoice => ({ ...choice, chosen,
  ...isDay(chosen) ? { day: chosen } : {}, ...isNight(chosen) ? { night: chosen } : {} });

/** The choice of a kept value: `chosen day night`, or one of the two words of an earlier release. */
function readLook(kept: string | null): LookChoice {
  if (kept === "light") return withLook(START, "paper");
  if (kept === "dark") return withLook(START, "ink");
  const [chosen, day, night, ...more] = kept?.split(" ") ?? [];
  return isDay(day) && isNight(night) && (chosen === "auto" || chosen === day || chosen === night) && more.length === 0
    ? { chosen, day, night } : START;
}

function showLook({ chosen, day, night }: LookChoice): void {
  root.dataset.look = chosen !== "auto" ? chosen : systemNight.matches ? night : day;
}

let sheet: HTMLLinkElement | undefined;

function showFont(font: Font): void {
  root.dataset.font = font;
  const href = SHEETS[font];
  if (sheet?.getAttribute("href") === href) return;
  sheet?.remove();
  sheet = href === undefined ? undefined : Object.assign(document.createElement("link"), { rel: "stylesheet", href });
  if (sheet !== undefined) document.head.append(sheet);
}

/**
 * Keeps the text at the top of the view of the manuscript there. The browser does this for a font, but not when a margin
 * changes, and the gap of the paragraphs goes with the text size. The place in a paragraph is a part of its height, and
 * no point of the window, because the settings card can lie over the text.
 */
function showTextSize(size: TextSize): void {
  const panel = document.querySelector(".editor-panel");
  const edge = panel?.getBoundingClientRect().top ?? 0;
  const block = [...panel?.querySelector("[data-manuscript-editor]")?.children ?? []]
    .find((each) => each.getBoundingClientRect().bottom > edge);
  const before = block?.getBoundingClientRect();
  root.dataset.textSize = size;
  if (panel === null || block === undefined || before === undefined) return;
  const after = block.getBoundingClientRect();
  const passed = before.top < edge ? (edge - before.top) / before.height : 0;
  panel.scrollTop += after.top - before.top + passed * (after.height - before.height);
}

/** One of `words`, or `start` for each other kept value. */
const oneOf = <Word extends string>(words: readonly Word[], start: Word) => (kept: string | null): Word =>
  words.find((word) => word === kept) ?? start;

export const look = choiceOf("colours", readLook, ({ chosen, day, night }) => `${chosen} ${day} ${night}`, showLook);
export const font = choiceOf("font", oneOf(FONTS, "song"), String, showFont);
export const textSize = choiceOf("text-size", oneOf(TEXT_SIZES, "standard"), String, showTextSize);

export function chooseLook(chosen: Look | "auto"): void {
  look.choose(withLook(look.now(), chosen));
}

systemNight.addEventListener("change", () => { showLook(look.now()); });
