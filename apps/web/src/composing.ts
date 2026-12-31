import type { KeyboardEvent } from "react";

/** True when the key is part of an input-method composition. Safari gives the key that ends one the key code 229. */
export const composing = (event: KeyboardEvent<Element> | globalThis.KeyboardEvent) =>
  ("nativeEvent" in event ? event.nativeEvent : event).isComposing || event.keyCode === 229;

/**
 * Gives a key of a composition to the composition: Enter of a composition does not submit the form of the field. The
 * result is true for such a key, so that the field does nothing more with Esc and Enter.
 */
export function givesKeyToComposition(event: KeyboardEvent<Element>): boolean {
  if (!composing(event)) return false;
  if (event.key === "Enter") event.preventDefault();
  return true;
}
