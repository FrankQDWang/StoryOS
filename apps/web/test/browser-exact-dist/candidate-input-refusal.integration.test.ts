import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client";

it("refuses a letter in a paragraph with an open candidate while the save of another paragraph waits, and stores a "
  + "letter after 拒绝", async () => {
  await expect(verifyProductionHost({ scenario: "candidate_input" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 180_000);
