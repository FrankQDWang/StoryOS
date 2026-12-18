import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client";

it("keeps the stored text and the card after the Server refuses a letter in a paragraph with a candidate that the "
  + "page did not read, keeps the letter in local recovery, and stores a letter after 拒绝", async () => {
  await expect(verifyProductionHost({ scenario: "candidate_conflict" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 360_000);
