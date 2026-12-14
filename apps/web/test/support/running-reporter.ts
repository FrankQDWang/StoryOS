import { relative } from "node:path";

import type { Reporter, TestCase, TestModule, TestProject } from "vitest/node";

// The longest browser-source test takes approximately 40 s, and a test that does not end fails at its time limit.
const QUIET_SECONDS = 120;

/**
 * Names the step that a browser Vitest run waits for when no test starts or ends for QUIET_SECONDS (#2253). The
 * orchestrator of Vitest runs one file in each frame and waits with no time limit for the load of the frame and for
 * the cleanup of the frame after the tests. No other event of a reporter shows these two steps, so the reporter also
 * names the file of each frame that the browser requests.
 */
export default class RunningReporter implements Reporter {
  private readonly running = new Map<TestModule, Set<TestCase>>();
  private requested: string | undefined;
  private started: string | undefined;
  private ended: string | undefined;
  private timer: NodeJS.Timeout | undefined;

  onBrowserInit(project: TestProject) {
    project.browser?.vite.httpServer?.on("request", (request: { url?: string }) => {
      const frame = new URLSearchParams(request.url?.split("?")[1]).get("iframeId");
      if (frame === null) return;
      this.requested = relative(project.config.root, frame);
      this.write(`frame ${this.requested}`);
      this.wait();
    });
  }

  onTestModuleStart(module: TestModule) {
    this.running.set(module, new Set());
    this.started = module.relativeModuleId;
    this.wait();
  }

  onTestModuleEnd(module: TestModule) {
    this.running.delete(module);
    this.ended = module.relativeModuleId;
    this.wait();
  }

  onTestCaseReady(test: TestCase) {
    this.running.get(test.module)?.add(test);
    this.wait();
  }

  onTestCaseResult(test: TestCase) {
    this.running.get(test.module)?.delete(test);
    this.wait();
  }

  onTestRunEnd() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** The step that the run waits for. */
  private step() {
    const [module, tests] = [...this.running][0] ?? [];
    if (module !== undefined) {
      const names = [...tests ?? []].map((test) => test.fullName);
      return `${module.relativeModuleId} runs ${names.length === 0 ? "no test" : names.join(" | ")}`;
    }
    if (this.requested !== undefined && this.requested !== this.started) {
      return `the browser requested the frame of ${this.requested}, and the file did not start`;
    }
    return this.ended === undefined ? "no file started" : `the cleanup of the frame of ${this.ended} does not end`;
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
