import { useCallback, useEffect, useLayoutEffect, useRef, type RefObject } from "react";

/** The distance from the top of the view to the bubble of the pin. */
const PIN_TOP = 10;

/**
 * The question at the top of the conversation (docs/design/ui-standards.md, "Writing assistant"): the newest message of
 * the author in the exchange at the top, after its bubble goes above the place of the pin. The pin then covers only that
 * bubble, so no line of the answer goes under it at that time, and the end of the exchange pushes it up. A screen reader
 * reads the message in its bubble only. The pin writes its own part of the page at each scroll, each resize, and each
 * render of the panel.
 */
export function QuestionPin({ view }: { view: RefObject<HTMLElement | null> }) {
  const pin = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const conversation = view.current;
    const shown = pin.current;
    if (conversation === null || shown === null) return;
    const top = conversation.getBoundingClientRect().top;
    const exchange = [...conversation.querySelectorAll(".assistant-exchange")].find((section) => {
      const box = section.getBoundingClientRect();
      return box.top < top && box.bottom > top;
    });
    const question = [...exchange?.querySelectorAll("[data-question]") ?? []]
      .filter((message) => message.getBoundingClientRect().top < top + PIN_TOP).at(-1);
    shown.hidden = question === undefined;
    if (exchange === undefined || question === undefined) return;
    const bubble = shown.querySelector("p")!;
    // Only a changed text is written, because each change of the conversation can move the view to its end.
    if (bubble.textContent !== question.textContent) bubble.textContent = question.textContent;
    const band = shown.firstElementChild as HTMLElement;
    band.style.transform = `translateY(${Math.min(0, exchange.getBoundingClientRect().bottom - top - band.offsetHeight)}px)`;
  }, [view]);
  useLayoutEffect(place);
  useEffect(() => {
    const conversation = view.current;
    if (conversation === null) return;
    const resized = new ResizeObserver(place);
    conversation.addEventListener("scroll", place, { passive: true });
    resized.observe(conversation);
    return () => {
      resized.disconnect();
      conversation.removeEventListener("scroll", place);
    };
  }, [view, place]);
  return <div className="assistant-question-pin" ref={pin} aria-hidden="true" data-question-pin="">
    <div><p /></div>
  </div>;
}
