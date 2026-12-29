import { onTestFinished } from "vitest";

/** The end of the next animation frame. */
export const frameEnd = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** Records each value of `look` that the page draws, with no repeat, until the returned function gives them, or the test ends. */
export function drawnValues<Value>(look: () => Value): () => Value[] {
  const values: Value[] = [];
  let records = true;
  const { port1, port2 } = new MessageChannel();
  // The message comes after the draw of the frame.
  port1.onmessage = () => {
    if (!records) return;
    const value = look();
    if (JSON.stringify(value) !== JSON.stringify(values.at(-1))) values.push(value);
  };
  const frame = () => {
    if (!records) return;
    port2.postMessage(undefined);
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
  const ends = () => { records = false; };
  onTestFinished(ends);
  return () => {
    ends();
    return values;
  };
}

/** The end of the animation frame `count` frames later. */
export async function frames(count: number) {
  for (let at = 0; at < count; at++) await frameEnd();
}
