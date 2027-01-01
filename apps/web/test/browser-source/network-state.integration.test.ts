import { expect, it } from "vitest";
import { loseNetwork } from "../support/browser-command-client.ts";

// Issue 2762: the state of a real network made tests fail that do not read it. The start file of the browser tests gives
// each page a network that is there.
it("keeps a real loss of the network from the page, and gives it the event of a test", async () => {
  // A frame that the test makes has no start file, so its window tells that the loss was real.
  const frame = document.body.appendChild(document.createElement("iframe"));
  const [real, seen]: [string[], string[]] = [[], []];
  for (const type of ["online", "offline"]) frame.contentWindow!.addEventListener(type, () => { real.push(type); });
  const listen = (event: Event) => { seen.push(`${event.type} ${navigator.onLine}`); };
  addEventListener("online", listen);
  addEventListener("offline", listen);
  try {
    await loseNetwork();
    await expect.poll(() => real).toEqual(["offline", "online"]);
    const loss = [...seen];
    dispatchEvent(new Event("online"));

    expect({ loss, seen, network: navigator.onLine }).toEqual({ loss: [], seen: ["online true"], network: true });
  } finally {
    removeEventListener("online", listen);
    removeEventListener("offline", listen);
    frame.remove();
  }
});
