import type { KeyboardEvent } from "react";

/** True when the key is part of an input-method composition. Safari gives the key that ends one the key code 229. */
export const composing = (event: KeyboardEvent<Element>) =>
  event.nativeEvent.isComposing || event.keyCode === 229;

/**
 * True when the key is part of a composition, so a field gives Esc and Enter to the composition. Enter of a
 * composition does not submit the form of the field.
 */
export function keepsComposition(event: KeyboardEvent<Element>): boolean {
  if (!composing(event)) return false;
  if (event.key === "Enter") event.preventDefault();
  return true;
}
