import type { Reporter, TestCase, TestModule } from "vitest/node";

// The longest browser-source test takes approximately 40 s, and a test that does not end fails at its time limit.
const QUIET_SECONDS = 120;

/**
 * Names each test file at its start. When no test starts or ends for QUIET_SECONDS, it names each file and test that
 * still run (#2253). Thus the log of a run that does not end names the file and the test that stopped it.
 */
export default class RunningReporter implements Reporter {
  private readonly modules = new Set<TestModule>();
  private readonly tests = new Set<TestCase>();
  private timer: NodeJS.Timeout | undefined;

  onTestModuleStart(module: TestModule) {
    this.modules.add(module);
    this.write(`start ${module.relativeModuleId}`);
    this.wait();
  }

  onTestModuleEnd(module: TestModule) {
    this.modules.delete(module);
    this.wait();
  }

  onTestCaseReady(test: TestCase) {
    this.tests.add(test);
    this.wait();
  }

  onTestCaseResult(test: TestCase) {
    this.tests.delete(test);
    this.wait();
  }

  onTestRunEnd() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  private wait() {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      const running = [...this.modules].map((module) => {
        const tests = [...this.tests].filter((test) => test.module === module).map((test) => test.fullName);
        return `${module.relativeModuleId} > ${tests.length === 0 ? "no test" : tests.join(" | ")}`;
      });
      this.write(`no test started or ended in ${QUIET_SECONDS} s. Running: ${running.join("; ") || "no file"}`);
      this.wait();
    }, QUIET_SECONDS * 1000);
    this.timer.unref();
  }

  private write(text: string) {
    process.stdout.write(`running-reporter: ${text}\n`);
  }
}
