import type {
  Reporter,
  FullConfig,
  Suite,
  TestCase,
  TestResult,
  FullResult,
  TestError,
} from "@playwright/test/reporter";
import { dirname, relative } from "node:path";
let root = process.cwd();
const send = (data: unknown) =>
  process.stdout.write(
    JSON.stringify({ protocol: "qa-regression-v1", ...(data as object) }) +
      "\n",
  );
function identity(test: TestCase) {
  return {
    id: test.id,
    title: test.titlePath().filter(Boolean).join(" / "),
    file: relative(root, test.location.file).replaceAll("\\", "/"),
    line: test.location.line,
  };
}
export default class RegressionReporter implements Reporter {
  printsToStdio() {
    return true;
  }
  onBegin(config: FullConfig, suite: Suite) {
    root = dirname(config.configFile || root + "/playwright.config.ts");
    send({ type: "begin", tests: suite.allTests().map(identity) });
  }
  onTestEnd(test: TestCase, result: TestResult) {
    send({
      type: "test",
      result: {
        ...identity(test),
        status:
          result.status === "passed"
            ? "Passed"
            : ["failed", "timedOut"].includes(result.status)
              ? "Failed"
              : "Blocked",
        duration: result.duration,
        error: result.errors
          .map((e) => e.message || "Test error")
          .join("\n")
          .slice(0, 4000),
      },
    });
  }
  onError(error: TestError) {
    send({
      type: "error",
      message: (error.message || "Runner error").slice(0, 4000),
    });
  }
  onEnd(result: FullResult) {
    send({ type: "end", status: result.status });
  }
}
