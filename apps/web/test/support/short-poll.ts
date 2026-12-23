import { vi } from "vitest";

// Vitest waits 50 ms between two tries of `expect.poll`, and most states of the page come in a few milliseconds (#2580).
// Import this only in a file that passes with late tasks of the React scheduler: a test that waits for one state and
// reads another one can pass only because of the longer wait.
vi.setConfig({ expect: { poll: { interval: 10 } } });
