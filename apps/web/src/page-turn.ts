/** The longest time that a long check keeps the page before it gives the page a turn. */
const PART_MS = 10;

/**
 * Gives a function that a long check calls between two items. After each part, the page can draw and take input. The
 * turn is a message and not a timer, because a hidden page runs a timer only one time a second.
 */
export function pageTurns(): () => Promise<void> {
  let start = performance.now();
  return async () => {
    if (performance.now() - start < PART_MS) return;
    const { port1, port2 } = new MessageChannel();
    await new Promise((resolve) => {
      port1.onmessage = resolve;
      port2.postMessage(undefined);
    });
    port1.close();
    start = performance.now();
  };
}
