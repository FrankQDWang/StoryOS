import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client";

it("reaches the letter of the Chapter from before a letter in a candidate and its undo, also after a reload",
  async () => {
    await expect(verifyProductionHost({ scenario: "candidate_undo" }))
      .resolves.toEqual({ kind: "production_host_verified" });
  }, 180_000);
