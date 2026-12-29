/** The end of the next animation frame. */
export const frameEnd = () => new Promise((resolve) => requestAnimationFrame(resolve));

/** The end of the animation frame `count` frames later. */
export async function frames(count: number) {
  for (let at = 0; at < count; at++) await frameEnd();
}
