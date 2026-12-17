/**
 * Whether the author can send: the send button shows, is enabled, submits its form, and no modal card or `inert` keeps
 * a press from it. A send button that shows in another state is an error, so that a test reads it as neither answer.
 */
export function authorCanSend(root: ParentNode = document): boolean {
  const button = root.querySelector<HTMLButtonElement>("button.send-button");
  if (button === null) return false;
  const modal = document.querySelector("dialog:modal");
  const faults = [button.disabled ? "disabled" : "",
    button.getAttribute("aria-disabled") === "true" ? "aria-disabled" : "",
    button.type !== "submit" || button.form === null ? "no form to submit" : "",
    button.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? "" : "not visible",
    button.closest("[inert]") === null ? "" : "inert",
    modal === null || modal.contains(button) ? "" : "behind a modal card"].filter((fault) => fault !== "");
  if (faults.length > 0) throw new Error(`The send button shows, but the author cannot send: ${faults.join(", ")}.`);
  return true;
}
