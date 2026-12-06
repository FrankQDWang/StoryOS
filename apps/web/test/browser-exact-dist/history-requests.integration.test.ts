import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client.ts";

it("sends the same requests for each core step of the author in a new Project and in a used Project", async () => {
  await expect(verifyProductionHost({ scenario: "history_requests" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 300_000);
