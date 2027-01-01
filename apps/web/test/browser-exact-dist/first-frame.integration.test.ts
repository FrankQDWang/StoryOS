import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client.ts";

it("shows the choices of the author in the first frame of a page load, the drop until the page is there, and a font of the Server after its choice", async () => {
  await expect(verifyProductionHost({ scenario: "first_frame" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 60_000);
