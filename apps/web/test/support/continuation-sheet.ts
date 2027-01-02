/**
 * The blind sheet of the comparison (issue 2826): one page for each situation with the five drafts of attempt 1. The sheet and the
 * drafts of the judge name no variant. Only the key does.
 */
import { createHash } from "node:crypto";

import type { ContinuationCase } from "./continuation-cases.ts";
import { type Attempt, OTHERS, VARIANTS } from "./continuation-comparison.ts";
import { type AttemptRecord, runsOfDraft } from "./continuation-record.ts";

const LETTERS = ["A", "B", "C", "D", "E"] as const;
type Letter = typeof LETTERS[number];
/** The draft of each name, and the draft of each letter of each page. */
export type Key = { drafts: Record<string, { case: string; variant: string; attempt: number }>; pages: { case: string; letters: Record<Letter, string> }[] };
/** What the author reads of one draft: a suggestion for the manuscript, or a text in the conversation. `null`: the Run gave no draft. */
export type Draft = { place: "manuscript" | "conversation"; text: string } | null;
type Page = { title: string; request: string; before: string; drafts: Record<Letter, Draft> };
/** The place of each draft of each page, from 1, or `null` for a draft that the author would not use. */
export type Ratings = { page: number; places: Record<Letter, number | null> }[];

/** The values in a random order. `random` gives an integer from 0 and below its argument. */
function shuffled<Value>(values: readonly Value[], random: (below: number) => number): Value[] {
  const order = [...values];
  for (let last = order.length - 1; last > 0; last -= 1) {
    const other = random(last + 1);
    [order[last], order[other]] = [order[other]!, order[last]!];
  }
  return order;
}

/** The new text of each candidate, or the answer when the Run made no suggestion. Another Chapter has its number. */
export function draftOf({ snapshot, run }: AttemptRecord, currentChapter: number): Draft {
  if (run === null) return null;
  const chapters = snapshot.volumes.flatMap((volume) => volume.chapters);
  const { candidates, answer } = run.draft;
  const place = candidates.length === 0 ? "conversation" : "manuscript";
  const text = candidates.length === 0 ? answer ?? "" : candidates.map(({ chapter, block, text: candidate }) => {
    const saved = chapters[chapter - 1]?.blocks[block - 1]?.text ?? "";
    return `${chapter === currentChapter ? "" : `（放在第${chapter}章）\n`}${(candidate.startsWith(saved) ? candidate.slice(saved.length) : candidate).trim()}`;
  }).join("\n");
  return text.trim() === "" ? null : { place, text };
}

/** The Chapters that the case names for its page, up to the place of the draft. */
function textBefore({ writer, comparison }: ContinuationCase): string {
  const chapters = writer.volumes.flatMap((volume) => volume.chapters);
  const current = writer.position.chapter;
  return (comparison?.page ?? [current]).map((number) => {
    const { title, blocks } = chapters[number - 1]!;
    return `第${number}章　${title}\n${blocks.slice(0, number === current ? comparison?.through_block : undefined).join("\n")}`;
  }).join("\n\n");
}

/** The key, the pages, and the drafts of the judge, in a random order. The judge also gets the calls, for the lookups. */
export function blindSheet(cases: readonly ContinuationCase[], attempts: readonly Attempt[], random: (below: number) => number) {
  const kept = shuffled(attempts.filter(({ refused }) => !refused), random);
  const names = new Map(kept.map((attempt, index) => [attempt, `D${String(index + 1).padStart(3, "0")}`]));
  const key: Key = { pages: [], drafts: Object.fromEntries([...names].map(([{ variant, record }, name]) =>
    [name, { case: record.case, variant, attempt: record.attempt }])) };
  const pages = cases.map((each): Page => {
    const first = Object.keys(VARIANTS).map((variant) => kept.find((attempt) => attempt.variant === variant && attempt.record.case === each.id && attempt.record.attempt === 1));
    if (first.includes(undefined)) throw new Error(`${each.id} has no attempt 1 of each variant`);
    const order = shuffled(first.map((attempt) => attempt!), random);
    const byLetter = <Value>(value: (attempt: Attempt) => Value) =>
      Object.fromEntries(LETTERS.map((letter, index) => [letter, value(order[index]!)])) as Record<Letter, Value>;
    key.pages.push({ case: each.id, letters: byLetter((attempt) => names.get(attempt)!) });
    return { title: each.writer.project_title, request: each.writer.request, before: textBefore(each), drafts: byLetter(({ record }) => draftOf(record, each.writer.position.chapter)) };
  });
  const drafts = [...names].map(([{ record }, draft]) => ({ draft, case: record.case, candidates: record.run?.draft.candidates ?? [], answer: record.run?.draft.answer ?? null,
    calls: runsOfDraft(record).flatMap(({ tool_calls: calls }, run) => calls.map(({ step, function_name, state, arguments: value, result_text, work_note }) =>
      ({ subrun: run > 0, step, function_name, state, arguments: value, result_text, work_note }))) }));
  return { key, pages, drafts };
}

/** Refuses ratings that are not complete for the pages of the key. */
function requireRatings(ratings: Ratings, { pages }: Key): void {
  const complete = ({ places }: Ratings[number]) => LETTERS.every((letter) =>
    places[letter] === null || Number.isInteger(places[letter]) && places[letter]! >= 1 && places[letter]! <= LETTERS.length);
  const missing = pages.flatMap((_, index) => {
    const found = ratings.filter(({ page }) => page === index + 1);
    return found.length === 1 && complete(found[0]!) ? [] : [index + 1];
  });
  const unknown = ratings.flatMap(({ page }) => pages[page - 1] === undefined ? [page] : []);
  if (missing.length > 0) throw new Error(`the ratings are not complete: pages ${missing.join(", ")}`);
  if (unknown.length > 0) throw new Error(`the sheet does not have the rated pages ${unknown.join(", ")}`);
}

/** `neither`: the author rejected both drafts. `not_comparable`: one of the two attempts has a difference, so the pair is in no count. */
export type PairResult = { case: string; variant: string; result: "base" | "variant" | "equal" | "neither" | "not_comparable" };

/**
 * The result of `base` against each other variant on each page. `adopted` has the drafts of each variant that the author did not
 * reject, and its denominator. `different`: attempt 1 of this variant and this case does not compare.
 */
export function pairResults(ratings: Ratings, key: Key, different: (variant: string, id: string) => boolean):
  { pairs: PairResult[]; adopted: Record<string, { adopted: number; drafts: number }> } {
  requireRatings(ratings, key);
  const places = key.pages.map(({ case: id, letters }, index) => {
    const rated = ratings.find(({ page }) => page === index + 1)!.places;
    return { id, of: Object.fromEntries(LETTERS.map((letter) => [key.drafts[letters[letter]]!.variant, rated[letter]])) };
  });
  const resultOf = (base: number | null, other: number | null): PairResult["result"] => {
    if (base === null && other === null) return "neither";
    if ((base ?? Infinity) === (other ?? Infinity)) return "equal";
    return (base ?? Infinity) < (other ?? Infinity) ? "base" : "variant";
  };
  return { pairs: places.flatMap(({ id, of }) => OTHERS.map((variant) => ({ case: id, variant,
    result: different("base", id) || different(variant, id) ? "not_comparable" : resultOf(of.base!, of[variant]!) }))),
  adopted: Object.fromEntries(Object.keys(VARIANTS).map((variant) => {
    const own = places.filter(({ id }) => !different(variant, id));
    return [variant, { adopted: own.filter(({ of }) => of[variant] !== null).length, drafts: own.length }];
  })) };
}

const escaped = (text: string) => text.replace(/[&<>"]/gu, (character) => `&#${character.codePointAt(0)};`);
const paragraphs = (text: string) => text.split("\n").filter((line) => line.trim() !== "")
  .map((line) => `<p>${escaped(line).replace(/\*\*(.+?)\*\*/gu, "<b>$1</b>")}</p>`).join("");

const PLACES = { manuscript: "这是给正文的修改建议", conversation: "这是写在对话里的文字，没有动正文" } as const;

/** The sheet as one local file. Its button saves `ratings.json`, and the browser keeps the marks until then. */
export function sheetHtml(pages: readonly Page[]): string {
  const drafts = (page: Page, number: number) => LETTERS.map((letter) => {
    const draft = page.drafts[letter];
    const places = LETTERS.map((_, index) => `<label><input type="radio" name="${number}${letter}" value="${index + 1}">${index + 1}</label>`).join("");
    return `<article><h3>稿子 ${letter}</h3><div class="text">${draft === null ? "<p>这一次没有写出稿子，算作“不会用”。</p>" : `<p class="place">${PLACES[draft.place]}</p>${paragraphs(draft.text)}`}</div>${draft === null ? ""
      : `<fieldset data-draft="${letter}"><legend>名次（可以并列，1 最好）</legend>${places}<label class="no"><input type="radio" name="${number}${letter}" value="no">不会用</label></fieldset>`}</article>`;
  }).join("");
  return `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>续写稿子评选</title><style>
body{max-width:46rem;margin:0 auto;padding:2rem 1.25rem 7rem;font:17px/1.9 "Songti SC",serif;color:#222;background:#faf9f6}
h1,h2,h3,fieldset,footer,.request{font-family:-apple-system,"PingFang SC",sans-serif}h2{margin-top:4rem;border-top:2px solid #222;padding-top:1rem}
p{margin:0;text-indent:2em}.before{color:#555;border-left:3px solid #ccc;padding-left:1rem;white-space:normal}.request{background:#eee9dd;padding:.6rem 1rem;border-radius:6px;font-size:15px}
article{margin-top:2rem;padding:1rem 1.25rem;background:#fff;border:1px solid #ddd;border-radius:8px}h3{margin:0 0 .5rem;font-size:15px}
fieldset{margin:1rem 0 0;border:0;border-top:1px solid #eee;padding:.5rem 0 0;font-size:14px}label{margin-right:1rem;cursor:pointer}.no{color:#a33}.place{text-indent:0;color:#777;font:14px/2 -apple-system,"PingFang SC",sans-serif}
footer{position:fixed;inset:auto 0 0;padding:.9rem;background:#222;color:#fff;text-align:center;font-size:15px}button{margin-left:1rem;padding:.4rem 1.2rem;font-size:15px}
</style></head><body><h1>续写稿子评选</h1>
<p>一共 ${pages.length} 页。每页先是你的要求和前面的正文，然后是五份稿子，顺序是随机的。请给每份稿子一个名次，或者选“不会用”。都评完以后，点最下面的“保存结果”。中途可以关掉，下次用同一个浏览器打开，选过的还在。</p>
${pages.map((page, index) => `<section data-page="${index + 1}"><h2>第 ${index + 1} 页　${escaped(page.title)}</h2>
<div class="request">你的要求：${escaped(page.request)}</div><div class="before">${paragraphs(page.before)}</div>${drafts(page, index + 1)}</section>`).join("\n")}
<footer><span id="state"></span><button id="save">保存结果</button></footer><script>
const store = "storyos-ratings-${createHash("sha256").update(JSON.stringify(pages)).digest("hex")}", fields = [...document.querySelectorAll("fieldset")];
const nameOf = (field) => field.closest("section").dataset.page + field.dataset.draft;
const valueOf = (field) => field.querySelector("input:checked")?.value;
const open = () => fields.filter((field) => valueOf(field) === undefined);
const show = () => { document.getElementById("state").textContent = open().length === 0 ? "都评完了" : "还有 " + open().length + " 份没有评"; };
const kept = JSON.parse(localStorage.getItem(store) ?? "{}");
for (const field of fields) { const input = field.querySelector('input[value="' + kept[nameOf(field)] + '"]'); if (input) input.checked = true; }
document.addEventListener("change", () => { localStorage.setItem(store, JSON.stringify(Object.fromEntries(fields.map((field) => [nameOf(field), valueOf(field)])))); show(); });
document.getElementById("save").addEventListener("click", () => {
  const [first] = open();
  if (first) { first.scrollIntoView({ block: "center" }); return; }
  const ratings = [...document.querySelectorAll("section")].map((section) => ({ page: Number(section.dataset.page), places: Object.fromEntries(${JSON.stringify(LETTERS)}.map((letter) => {
    const field = section.querySelector('fieldset[data-draft="' + letter + '"]'), value = field && valueOf(field);
    return [letter, value && value !== "no" ? Number(value) : null]; })) }));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(ratings, null, 2)], { type: "application/json" })); link.download = "ratings.json"; link.click();
  document.getElementById("state").textContent = "已经保存到“下载”文件夹：ratings.json";
});
show();
</script></body></html>
`;
}
