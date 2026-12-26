import { readFileSync, readdirSync } from "node:fs";
import { expect, it } from "vitest";

// Issue 2669: the page sends each command as one request (ADR 0165).
it("names no Command Challenge request in a source file of the page", () => {
  const source = new URL("../../src/", import.meta.url);
  const files = readdirSync(source, { recursive: true, encoding: "utf8" }).filter((name) => /\.tsx?$/.test(name));
  expect(files.length).toBeGreaterThan(50);
  expect(files.filter((name) => /anti-forgery-challenges|create\w*Challenge\b/.test(
    readFileSync(new URL(name, source), "utf8")))).toEqual([]);
});
