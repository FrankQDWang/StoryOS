/** The distance from the top of the view to the copy of the question. A steering input that comes in goes there. */
export const PIN_TOP = 10;
/** The height of the soft edge below the band of the copy. */
const EDGE = 4;

/**
 * The question at the top of the conversation (docs/design/ui-standards.md, "Writing assistant"): a copy of the newest
 * message of the author in the exchange at the top, after its bubble goes above the place of the copy. At that time the
 * copy covers only that bubble. The next message of the author in the exchange, with its labels, or the end of the
 * exchange, whichever comes first, pushes the copy up. The band takes a press, so no control under it gets one. A screen
 * reader reads each message in its bubble only. `placeQuestionPin` writes the copy.
 */
export function QuestionPin() {
  return <div className="assistant-question-pin" aria-hidden="true" data-question-pin="" hidden>
    <div><p><span /></p></div>
  </div>;
}

/** Places the copy in the conversation `view` for its place of scroll and its content now. A hidden copy has no text. */
export function placeQuestionPin(view: HTMLElement) {
  const pin = view.querySelector<HTMLElement>("[data-question-pin]");
  if (pin === null) return;
  const text = pin.querySelector("span")!;
  const band = pin.firstElementChild as HTMLElement;
  const top = view.getBoundingClientRect().top;
  const exchange = [...view.querySelectorAll(".assistant-exchange")].find((section) => {
    const box = section.getBoundingClientRect();
    return box.top < top && box.bottom > top;
  });
  const question = [...exchange?.querySelectorAll("[data-question]") ?? []]
    .filter((message) => message.getBoundingClientRect().top < top + PIN_TOP).at(-1);
  pin.hidden = question === undefined;
  const shown = question?.textContent ?? "";
  if (text.textContent !== shown) text.textContent = shown;
  if (exchange === undefined || question === undefined) return;
  const authors = [...exchange.querySelectorAll(".assistant-author")];
  const next = authors[authors.indexOf(question.closest(".assistant-author")!) + 1];
  const limit = (next ?? exchange).getBoundingClientRect()[next === undefined ? "bottom" : "top"];
  band.style.transform = `translateY(${Math.min(0, limit - top - band.offsetHeight - EDGE)}px)`;
}
