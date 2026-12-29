let last = 0;
/**
 * The place of an act among the acts of the author on this page: a step of the text, or an entry of the queue. A later act
 * has a larger number, so ⌘Z knows which one is the latest, also before an answer of the Server.
 */
export const nextPlace = (): number => { last += 1; return last; };
