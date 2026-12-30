import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client";

it("keeps a letter that the author types before the answer of 接受, and two presses of ⌘Z take both back, also after a reload",
  async () => {
    await expect(verifyProductionHost({ scenario: "accept_typing" }))
      .resolves.toEqual({ kind: "production_host_verified" });
  }, 180_000);

it("shows 接受 on a card of the Chapter that the author clicked, and sends it after the open of the Chapter, also after a reload",
  async () => {
    await expect(verifyProductionHost({ scenario: "accept_before_open" }))
      .resolves.toEqual({ kind: "production_host_verified" });
  }, 180_000);
