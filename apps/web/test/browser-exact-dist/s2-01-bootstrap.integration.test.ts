import { afterEach, expect, it } from "vitest";

import { updateClientSessionCookie } from "../support/browser-command-client.ts";
import { closeApplicationFrame, openApplicationFrame } from "../support/exact-dist-frame.ts";

async function waitForProtectedReady(frame: HTMLIFrameElement): Promise<Element> {
  await expect.poll(() =>
    frame.contentDocument?.querySelector("#app")?.getAttribute("data-boot-state")
  ).toBe("protected-ready");
  const root = frame.contentDocument?.querySelector("#app");
  if (root === null || root === undefined) {
    throw new Error("the exact-dist page did not reach protected-ready");
  }
  return root;
}

afterEach(async () => {
  await closeApplicationFrame();
  await updateClientSessionCookie({ action: "clear" });
  document.body.replaceChildren();
});

it("a new local browser session reaches protected-ready without AI", async () => {
  const frame = await openApplicationFrame("StoryOS exact-dist local bootstrap");
  const root = await waitForProtectedReady(frame);
  expect(root.getAttribute("data-boot-state")).toBe("protected-ready");
  expect(root.querySelector('[role="alert"]')).toBeNull();
  // The release page links the style sheet of the home page (#1993). Browser-source home-page tests its rules.
  expect([...root.ownerDocument.styleSheets].some((sheet) =>
    [...sheet.cssRules].some((rule) => (rule as CSSStyleRule).selectorText === ".home-page"))).toBe(true);
  expect(root.textContent).not.toContain("模型");
  expect(root.textContent).not.toContain("Agent");
  expect(root.textContent).not.toContain("Provider");
  expect(root.textContent).not.toContain("MCP");
});
