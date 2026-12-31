import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client.ts";

it("shows the colours of the author in the first frame of a page load, before a Project opens", async () => {
  await expect(verifyProductionHost({ scenario: "first_frame" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 60_000);
