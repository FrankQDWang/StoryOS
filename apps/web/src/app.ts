import { bootProtectedWebClient, openControlledProject } from "./boot.ts";
import type {
  ControlledProjectState,
  ProjectBlockedState,
} from "./editor-types.ts";
import { pageLoadsAt } from "./project-edit-lock.ts";

// The writing workspace `/projects/{project_id}`, and `/projects/{project_id}/settings`: the workspace with its settings
// card.
const PROJECT_PATH =
  /^\/projects\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(\/settings)?\/?$/i;

interface LoadedStoryOSWebState {
  root: HTMLElement;
  state: ControlledProjectState;
  baseUrl: string;
  fetchImpl: typeof fetch;
  cryptoImpl: Crypto;
  settingsShown: boolean;
}

export async function loadStoryOSWebState({
  documentImpl = globalThis.document,
  locationImpl = globalThis.location,
  fetchImpl = globalThis.fetch,
  indexedDBImpl = globalThis.indexedDB,
  cryptoImpl = globalThis.crypto,
}: {
  documentImpl?: Document;
  locationImpl?: Pick<Location, "origin" | "pathname">;
  fetchImpl?: typeof fetch;
  indexedDBImpl?: IDBFactory;
  cryptoImpl?: Crypto;
} = {}): Promise<LoadedStoryOSWebState> {
  const root = documentImpl.querySelector<HTMLElement>("#app");
  if (!root) throw new TypeError("StoryOS Web cannot start because the required #app root is missing.");
  const baseUrl = documentImpl.documentElement.dataset.storyosServer ?? locationImpl.origin;
  const [, projectId, subPage] = locationImpl.pathname.match(PROJECT_PATH) ?? [];
  pageLoadsAt(projectId);
  const invalidUrlState: ProjectBlockedState = {
    kind: "project-blocked",
    code: "project_url_invalid",
    heading: "StoryOS 无法打开项目",
    message: "项目地址缺少有效的受控项目身份。",
  };
  const settingsShown = projectId !== undefined && subPage === "/settings";
  const state: ControlledProjectState = projectId !== undefined && (subPage === undefined || settingsShown)
    ? await openControlledProject({ baseUrl, projectId, fetchImpl, indexedDBImpl, cryptoImpl, panels: true })
    : locationImpl.pathname === "/"
      ? await bootProtectedWebClient({ baseUrl, fetchImpl })
      : invalidUrlState;
  return { root, state, baseUrl, fetchImpl, cryptoImpl, settingsShown };
}
