import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client";

it("keeps each candidate when the paragraph menu and its keys act next to it", async () => {
  await expect(verifyProductionHost({ scenario: "paragraph_menu" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 180_000);
