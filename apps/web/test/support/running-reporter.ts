import { relative } from "node:path";

import type { Reporter, TestCase, TestModule, TestProject } from "vitest/node";

// A line names a waiting step and does not stop the run, so this time is far below the lane limit of 900 s.
const QUIET_SECONDS = 120;

type StartedTest = Readonly<{ file: string; name: string }>;
// The Vitest config and the reporter load this module apart, so the record is on `globalThis`.
const STARTED_TEST = Symbol.for("storyos.started-test");

/** Records a test start. The browser command of the setup file calls it before each browser-source test runs. */
export function recordTestStart(file: string, name: string) {
  Reflect.set(globalThis, STARTED_TEST, { file, name } satisfies StartedTest);
}

/**
 * Names the step that a browser Vitest run waits for when no test starts or ends for QUIET_SECONDS (#2253): a test,
 * the load of the frame of a file, or the end of the run or the cleanup of the frame of a file. The Vitest
 * orchestrator waits for these frame steps with no time limit, and no reporter event shows them, so the reporter
 * watches the frame requests on the server of the browser project.
 */
export default class RunningReporter implements Reporter {
  private root = "";
  private requested: string | undefined;
  private endedFile: string | undefined;
  private endedTest: StartedTest | undefined;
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

  onTestCaseResult(test: TestCase) {
    const started = this.startedTest();
    if (started?.file === test.module.moduleId && started.name === test.fullName) this.endedTest = started;
    this.wait();
  }

  onTestRunEnd() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private startedTest() {
    return Reflect.get(globalThis, STARTED_TEST) as StartedTest | undefined;
  }

  private step() {
    const name = (file: string) => relative(this.root, file);
    const test = this.startedTest();
    if (test !== undefined && test.file !== this.endedFile) {
      return `${name(test.file)} runs ${test === this.endedTest ? "no test" : test.name}`;
    }
    if (this.requested !== undefined && this.requested !== this.endedFile && this.requested !== test?.file) {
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
