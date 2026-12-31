import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { AppearanceSection } from "../../src/appearance-section.tsx";
import { chooseColours } from "../../src/colours.ts";
import { updateSystemColours } from "../support/browser-command-client.ts";

// The section 外观 and the colours of the page (docs/design/ui-standards.md, "Settings card"). A test tells which of the
// two sets shows, and it reads no colour value. production-build.test.ts tests the first frame.

/** A document gets the values of the page. */
async function addBaseStyles(to: Document) {
  const styles = Object.assign(to.createElement("link"), { rel: "stylesheet", href: "/src/ui-base.css" });
  const loaded = new Promise((resolve, reject) => { styles.onload = resolve; styles.onerror = reject; });
  to.head.append(styles);
  await loaded;
}

/** The set of the colours that a page shows now. */
function shown(page: Document = document): "light" | "dark" {
  const probe = page.createElement("i");
  probe.style.color = "light-dark(white, black)";
  page.body.append(probe);
  const { color } = getComputedStyle(probe);
  probe.remove();
  return color === "rgb(0, 0, 0)" ? "dark" : "light";
}

/** Loads a page in another tab of this browser (an iframe), with its own colours.ts. */
async function openTab({ refusesStorage = false } = {}) {
  const frame = document.createElement("iframe");
  onTestFinished(() => { frame.remove(); });
  document.documentElement.append(frame);
  const tab = frame.contentWindow! as Window & typeof globalThis;
  if (refusesStorage) {
    Object.defineProperty(tab, "localStorage", { get: () => { throw new DOMException("refused", "SecurityError"); } });
  }
  await addBaseStyles(tab.document);
  const script = Object.assign(tab.document.createElement("script"), { type: "module", src: "/src/colours.ts" });
  const ran = new Promise((resolve, reject) => { script.onload = resolve; script.onerror = reject; });
  tab.document.head.append(script);
  await ran;
  return tab;
}

const choice = (label: string) => [...document.querySelectorAll<HTMLButtonElement>("[data-colours-choice]")]
  .find((button) => button.textContent === label)!;
const pressed = () => [...document.querySelectorAll('[data-colours-choice][aria-pressed="true"]')]
  .map((button) => button.textContent);

beforeAll(() => addBaseStyles(document));

beforeEach(async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => { root.unmount(); host.remove(); });
  root.render(createElement(AppearanceSection));
  await expect.poll(pressed).toEqual(["跟随系统"]);
});

afterEach(async () => {
  vi.restoreAllMocks();
  chooseColours("system");
  await updateSystemColours({ colours: "light" });
});

it("shows the colours of the system with no choice, and changes with the system with no reload", async () => {
  const before = shown();
  await updateSystemColours({ colours: "dark" });
  expect([before, shown(), pressed()]).toEqual(["light", "dark", ["跟随系统"]]);
});

it.each([
  { label: "深色", colours: "dark", system: "light" },
  { label: "浅色", colours: "light", system: "dark" },
] as const)("shows $label at the press, in each other tab, and after a page load", async ({ label, colours, system }) => {
  await updateSystemColours({ colours: system });
  const other = await openTab();
  expect([shown(), shown(other.document)]).toEqual([system, system]);
  choice(label).click();
  expect(shown()).toBe(colours);
  await expect.poll(() => [shown(other.document), pressed()]).toEqual([colours, [label]]);
  expect(shown((await openTab()).document)).toBe(colours);

  choice("跟随系统").click();
  expect(shown()).toBe(system);
  await expect.poll(() => [shown(other.document), pressed()]).toEqual([system, ["跟随系统"]]);
  expect(shown((await openTab()).document)).toBe(system);
});

it("shows the choice of another tab, also in the section, and the system after another tab clears the storage", async () => {
  const other = await openTab();
  other.localStorage.setItem("colours", "dark");
  await expect.poll(() => [shown(), pressed()]).toEqual(["dark", ["深色"]]);
  other.localStorage.clear();
  await expect.poll(() => [shown(), pressed()]).toEqual(["light", ["跟随系统"]]);
});

it("shows the colours of the system for a damaged value", async () => {
  localStorage.setItem("colours", "sepia");
  await updateSystemColours({ colours: "dark" });
  expect(shown((await openTab()).document)).toBe("dark");
  await updateSystemColours({ colours: "light" });
  expect(shown((await openTab()).document)).toBe("light");
});

it("keeps a choice until the reload when the browser refuses its storage", async () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new DOMException("refused", "SecurityError"); });
  choice("深色").click();
  expect(shown()).toBe("dark");
  await expect.poll(pressed).toEqual(["深色"]);
  expect(shown((await openTab({ refusesStorage: true })).document)).toBe("light");
});
