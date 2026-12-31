import { expect, it } from "vitest";

import { parseProductionHostRequest, parseTrustedInputRequest } from "../support/browser-command-contract.ts";

it("refuses navigation and code inputs at the production command boundary", () => {
  for (const input of [null, {}, { scenario: "navigate" },
    { scenario: "open_edit_reload_two_pages", url: "https://example.invalid/" },
    { scenario: "open_edit_reload_two_pages", source: "document.body.remove()" }]) {
    expect(() => parseProductionHostRequest(input)).toThrow(TypeError);
  }
});

it("takes the right button only for `right: true`", () => {
  for (const request of [{ operation: "pointer_down", selector: "nav" }, { operation: "pointer_up" }]) {
    expect(parseTrustedInputRequest(request)).toEqual(request);
    expect(parseTrustedInputRequest({ ...request, right: true })).toEqual({ ...request, right: true });
    expect(() => parseTrustedInputRequest({ ...request, right: false })).toThrow(TypeError);
  }
});
