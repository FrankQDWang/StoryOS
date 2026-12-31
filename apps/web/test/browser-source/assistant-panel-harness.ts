import { act } from "react";
import { createRoot, type Root } from "react-dom/client";

import { OWNER, PROJECT } from "./scenario.ts";

/** The Run Timeline of `uses`: one Tool Use item for each, with a call ID from its index. */
export function toolUseTimeline(uses: readonly object[]) {
  return uses.map((tool_use, index) => ({ kind: "tool_use",
    tool_call_id: `018f0000-0000-7001-8000-0000000c${index.toString(16).padStart(4, "0")}`, tool_use }));
}

interface PanelHost {
  readonly host: HTMLDivElement;
  /** The current root on `host`. `reload` replaces it. */
  readonly root: Root;
  /** Unmounts the root and puts a new root on the host, as a page reload does. The session storage stays. */
  reload(): Promise<void>;
  /** Unmounts the root, removes the host, clears the session storage, and puts the earlier act flag back. */
  close(): Promise<void>;
}

// The page reads the body of a command before it takes the answer (`stoppedFetch`), and the client reads the text of each
// answer. The browser needs its own time for the two.
let bodyReads = 0;
const counted = <T>(read: (this: Response) => Promise<T>) => async function (this: Response) {
  bodyReads += 1;
  try {
    return await read.call(this);
  } finally {
    bodyReads -= 1;
  }
};
Response.prototype.arrayBuffer = counted(Response.prototype.arrayBuffer);
Response.prototype.text = counted(Response.prototype.text);

/**
 * Runs the steps of the page until only held answers and timers are left: 40 tasks with no open read of a body. A message
 * is a task also when the test fakes `setTimeout`.
 */
export async function settle(): Promise<void> {
  for (let quiet = 0; quiet < 40; quiet = bodyReads === 0 ? quiet + 1 : 0) {
    await act(() => new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(undefined);
    }));
  }
}

/** Stores `request` as the prose request of the test Project, as the panel does after a send. */
export function seedProseRequest(request: object): void {
  sessionStorage.setItem(`prose_request:${OWNER}:${PROJECT}`, JSON.stringify(request));
}

/** Runs `body` with the React act flag, then clears the session storage and puts the earlier flag back. */
export async function inActEnvironment(body: () => Promise<void>): Promise<void> {
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  try {
    await body();
  } finally {
    sessionStorage.clear();
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct });
  }
}

/** Adds a new host to the page with a root on it, and sets the React act flag. */
export function openPanelHost(): PanelHost {
  const host = document.createElement("div");
  document.body.append(host);
  const previousAct = Reflect.get(globalThis, "IS_REACT_ACT_ENVIRONMENT");
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  let root = createRoot(host);
  return {
    host,
    get root() { return root; },
    async reload() {
      await act(async () => root.unmount());
      root = createRoot(host);
    },
    async close() {
      await act(async () => root.unmount());
      host.remove();
      sessionStorage.clear();
      Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: previousAct });
    },
  };
}
