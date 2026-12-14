import { relative } from "node:path";

import type { Reporter, TestModule, TestProject } from "vitest/node";

import type { TestProgressRequest } from "./browser-command-contract";

// A line names a waiting step and does not stop the run, so this time is far below the lane limit of 900 s.
const QUIET_SECONDS = 120;

type TestRecord = Readonly<{ file: string; id: string; name: string; ended: boolean }>;
// The Vitest config and the reporter load this module apart, so the record is on `globalThis`.
const LAST_TEST = Symbol.for("storyos.last-test");

/** Records the start or the end of a test. The browser command of the setup file calls it before the step goes on. */
export function recordTestProgress(file: string, { step, id, name }: TestProgressRequest) {
  const last = Reflect.get(globalThis, LAST_TEST) as TestRecord | undefined;
  if (step === "start") Reflect.set(globalThis, LAST_TEST, { file, id, name, ended: false } satisfies TestRecord);
  else if (last?.id === id) Reflect.set(globalThis, LAST_TEST, { ...last, ended: true } satisfies TestRecord);
}

/** Names the step that a browser Vitest run waits for when no test starts or ends for QUIET_SECONDS (#2253). */
export default class RunningReporter implements Reporter {
  private root = "";
  private requested: string | undefined;
  private endedFile: string | undefined;
  private timer: NodeJS.Timeout | undefined;

  onBrowserInit(project: TestProject) {
    this.root = project.config.root;
    project.browser?.vite.httpServer?.on("request", (request: { url?: string }) => {
      const frame = new URLSearchParams(request.url?.split("?")[1]).get("iframeId");
      if (frame === null) return;
      this.requested = frame;
      this.write(`frame ${relative(this.root, frame)}`);
      this.wait();
    });
  }

  onTestModuleEnd(module: TestModule) {
    this.endedFile = module.moduleId;
    this.wait();
  }

  onTestCaseReady() {
    this.wait();
  }

  onTestCaseResult() {
    this.wait();
  }

  onTestRunEnd() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private step() {
    const name = (file: string) => relative(this.root, file);
    const test = Reflect.get(globalThis, LAST_TEST) as TestRecord | undefined;
    if (test !== undefined && test.file === this.requested && test.file !== this.endedFile) {
      return `${name(test.file)} runs ${test.ended ? "no test" : test.name}`;
    }
    if (this.requested !== undefined && this.requested !== this.endedFile) {
      return `the browser requested the frame of ${name(this.requested)}, and no test of the file started`;
    }
    return this.endedFile === undefined ? "no file started"
      : `the tests of ${name(this.endedFile)} ended, and the run or the cleanup of its frame does not end`;
  }

  private wait() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.write(`no test started or ended in ${QUIET_SECONDS} s: ${this.step()}`);
      this.wait();
    }, QUIET_SECONDS * 1000);
    this.timer.unref();
  }

  private write(text: string) {
    process.stdout.write(`running-reporter: ${text}\n`);
  }
}
