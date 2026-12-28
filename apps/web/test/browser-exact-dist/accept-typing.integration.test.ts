import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client";

it("keeps a letter that the author types before the answer of 接受, and two presses of ⌘Z take both back, also after a reload",
  async () => {
    await expect(verifyProductionHost({ scenario: "accept_typing" }))
      .resolves.toEqual({ kind: "production_host_verified" });
  }, 180_000);
