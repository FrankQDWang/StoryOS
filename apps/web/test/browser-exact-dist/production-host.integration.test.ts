import { expect, it } from "vitest";

import { verifyProductionHost } from "../support/browser-command-client";

it("opens, edits, and reloads through the real production host, and a second page edits only after 在这里编辑", async () => {
  await expect(verifyProductionHost({ scenario: "open_edit_reload_two_pages" }))
    .resolves.toEqual({ kind: "production_host_verified" });
});

it("keeps unsent text over a new load for the open of its Chapter, after a second browser changed the Chapter and selected another one", async () => {
  await expect(verifyProductionHost({ scenario: "chapter_switch_load" }))
    .resolves.toEqual({ kind: "production_host_verified" });
});

it("settles a save whose response did not come back before the page closed at a new load, opens the Chapter that "
  + "a second browser set current, and saves the next input on the applied Revision", async () => {
  await expect(verifyProductionHost({ scenario: "chapter_switch_load_outcome" }))
    .resolves.toEqual({ kind: "production_host_verified" });
});

it("recovers one prose request through the production Web, Server, database, and Worker", async () => {
  await expect(verifyProductionHost({ scenario: "prose_request" }))
    .resolves.toEqual({ kind: "production_host_verified" });
});

it("replaces only the first owner part of a crossing edit through response loss, reload and Server restart", async () => {
  await expect(verifyProductionHost({ scenario: "first_owner_edit" })).resolves.toEqual({ kind: "production_host_verified" });
});

it("accepts a Proposal on an earlier base through reload and an explicit retry", async () => {
  await expect(verifyProductionHost({ scenario: "conflicted_proposal" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 240_000);

it("revises real cross-Chapter locations through the composer and central editor", async () => {
  await expect(verifyProductionHost({ scenario: "multi_proposal" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 120_000);


it("removes a paragraph by Acceptance, brings it back by Author Undo, and catches up a second browser", async () => {
  await expect(verifyProductionHost({ scenario: "removal_proposal" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 120_000);

it("uses the approved composer and controls the retained Run through the production host", async () => {
  await expect(verifyProductionHost({ scenario: "composer_controls" }))
    .resolves.toEqual({ kind: "production_host_verified" });
}, 120_000);
