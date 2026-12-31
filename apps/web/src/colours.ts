/**
 * The look of the page that the author chose for this browser (docs/design/ui-standards.md, "The looks"). index.html
 * loads this module before the first frame, so it imports nothing.
 */

export const DAY_LOOKS = ["paper", "folio", "moss", "swiss"] as const;
export const NIGHT_LOOKS = ["ink", "moon"] as const;
type DayLook = typeof DAY_LOOKS[number];
type NightLook = typeof NIGHT_LOOKS[number];
export type Look = DayLook | NightLook;

/** The chosen look, or `auto` for the look of the system, and the last day look and the last night look for `auto`. */
export interface LookChoice { readonly chosen: Look | "auto"; readonly day: DayLook; readonly night: NightLook }

const KEY = "colours";
const START: LookChoice = { chosen: "auto", day: "paper", night: "ink" };
const systemNight = matchMedia("(prefers-color-scheme: dark)");
const watchers = new Set<() => void>();

const isDay = (value: string | undefined): value is DayLook => DAY_LOOKS.some((look) => look === value);
const isNight = (value: string | undefined): value is NightLook => NIGHT_LOOKS.some((look) => look === value);

const withLook = (choice: LookChoice, chosen: Look | "auto"): LookChoice => ({ ...choice, chosen,
  ...isDay(chosen) ? { day: chosen } : {}, ...isNight(chosen) ? { night: chosen } : {} });

/** The choice of a kept value: `chosen day night`, or one of the two words of an earlier release. */
function choiceOf(value: string | null): LookChoice {
  if (value === "light") return withLook(START, "paper");
  if (value === "dark") return withLook(START, "ink");
  const [chosen, day, night, ...more] = value?.split(" ") ?? [];
  return isDay(day) && isNight(night) && (chosen === "auto" || chosen === day || chosen === night) && more.length === 0
    ? { chosen, day, night } : START;
}

function kept(): LookChoice {
  try {
    return choiceOf(globalThis.localStorage.getItem(KEY));
  } catch {
    return START;
  }
}

let choice = kept();

/** The root names the look that shows, for ui-base.css. */
function show(): void {
  const { chosen, day, night } = choice;
  document.documentElement.dataset.look = chosen !== "auto" ? chosen : systemNight.matches ? night : day;
}

function change(next: LookChoice): void {
  choice = next;
  show();
  for (const watcher of watchers) watcher();
}

/** The choice of this page, the same object until the next change. */
export const lookChoice = (): LookChoice => choice;

/** Shows the choice of the author now, and keeps it for each page of this browser. */
export function chooseLook(look: Look | "auto"): void {
  change(withLook(choice, look));
  try {
    globalThis.localStorage.setItem(KEY, `${choice.chosen} ${choice.day} ${choice.night}`);
  } catch {
    // The page has the choice until its reload.
  }
}

/** Calls `watcher` after each change of the choice, also one of another tab, until the returned function runs. */
export function watchLook(watcher: () => void): () => void {
  watchers.add(watcher);
  return () => { watchers.delete(watcher); };
}

show();
systemNight.addEventListener("change", show);
globalThis.addEventListener("storage", ({ key }) => {
  // The key is null when another tab clears the storage.
  if (key === KEY || key === null) change(kept());
});
