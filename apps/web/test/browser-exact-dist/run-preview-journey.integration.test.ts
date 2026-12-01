import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client.ts";

it("shows the text that the model writes while the Run works, and the results after it settles", async () => {
  await expect(verifyProductionHost({ scenario: "run_preview_journey" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 240_000);
