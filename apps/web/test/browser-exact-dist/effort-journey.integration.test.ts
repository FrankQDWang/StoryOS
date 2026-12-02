import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client.ts";

it("shows the default effort, sends it, sends the effort that the author selects, and keeps the choice at a reload",
  async () => {
    await expect(verifyProductionHost({ scenario: "effort_journey" }))
      .resolves.toEqual({ kind: "production_host_verified" });
  }, 240_000);
