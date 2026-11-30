import type { Page } from "playwright";

import { createProject, createProjectChallenge }
  from "../../../../generated/typescript/storyos-public-release-1/client.mjs";
import { RELEASE_1_PROTOCOL_PROFILE } from "../../../../generated/typescript/storyos-public-release-1/release-profile.mjs";
import { SECURITY_POLICY_REVISION, uuidV7 } from "../../src/client-identity.ts";

/**
 * Creates a Project with no Volume through the Server and returns its identity. The home form also creates the first
 * Volume and Chapter (ADR 0108, section 3), so a journey that makes its own Volumes and Chapters uses this.
 */
export async function createEmptyProject(options: { baseUrl: string; fetchImpl: typeof fetch }, title: string):
  Promise<string> {
  const idempotencyKey = uuidV7();
  const input = { title, client_contract_revision: RELEASE_1_PROTOCOL_PROFILE.release_identity.web_client_contract_revision,
    security_policy_revision: SECURITY_POLICY_REVISION, correlation_id: uuidV7() };
  const schema = "storyos.command.create-project.request.v1";
  const challenge = await createProjectChallenge({ ...options,
    request: { command_schema: schema, create_project_input: input, idempotency_key: idempotencyKey } });
  const created = await createProject({ ...options, idempotencyKey, antiForgery: challenge.nonce,
    request: { command_schema: schema, prospective_project_id: challenge.prospective_project_id,
      create_project_input: input } });
  return created.project_scope.project_id;
}

/** Creates an empty Project with the session of the ready home page `page`, opens its page, and returns its identity. */
export async function openEmptyProjectPage(page: Page, origin: string, title: string): Promise<string> {
  await page.locator('#app[data-boot-state="protected-ready"]').waitFor();
  const session = (await page.context().cookies(`${origin}/`)).find((cookie) => cookie.name === "storyos_session");
  if (session === undefined) throw new Error("the home page has no session");
  const fetchImpl: typeof fetch = (request, init) => {
    const headers = new Headers(init?.headers);
    headers.set("origin", origin);
    headers.set("cookie", `storyos_session=${session.value}`);
    return fetch(request, { ...init, headers });
  };
  const projectId = await createEmptyProject({ baseUrl: origin, fetchImpl }, title);
  await page.goto(`${origin}/projects/${projectId}`);
  await page.locator('#app[data-boot-state="empty-project-ready"]').waitFor();
  return projectId;
}
