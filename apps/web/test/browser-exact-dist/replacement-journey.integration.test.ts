import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client.ts";

it("replaces the names that the assistant suggests, and keeps the choice of the author after ⌘Z and a reload", async () => {
  await expect(verifyProductionHost({ scenario: "replacement_journey" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 240_000);
