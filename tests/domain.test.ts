import { test } from "node:test";
import assert from "node:assert/strict";
import {
  verdict,
  eligible,
  functionalHash,
  mayRun,
  runInput,
} from "../server/domain";
test("a failed step survives a passing or unexecuted later step", () => {
  assert.equal(
    verdict([{ status: "Passed" }, { status: "Failed" }, { status: "Passed" }]),
    "Failed",
  );
  assert.equal(
    verdict([{ status: "Failed" }, { status: "Not run" }]),
    "Failed",
  );
});
test("no steps or incomplete execution is blocked", () => {
  assert.equal(verdict([]), "Blocked");
  assert.equal(
    verdict([{ status: "Passed" }, { status: "Not run" }]),
    "Blocked",
  );
});
test("only an exact passing functional version is eligible", () => {
  const steps = [
    { action: "Claim", data: "50", expected: "Message and balance" },
  ];
  const h = functionalHash(steps);
  assert.ok(eligible(h, { functional_hash: h, verdict: "Passed" }));
  assert.ok(
    !eligible(functionalHash([{ ...steps[0], expected: "Balance" }]), {
      functional_hash: h,
      verdict: "Passed",
    }),
  );
  assert.ok(!eligible(h, { functional_hash: h, verdict: "Failed" }));
});
test("regression is lead only", () => {
  assert.equal(mayRun("tester", "regression"), false);
  assert.equal(mayRun("lead", "regression"), true);
});
test("invalid retry counts and provider names rejected", () => {
  assert.equal(
    runInput.safeParse({
      agent: "analysis",
      message: "test",
      provider: "fake",
      retries: 99,
    }).success,
    false,
  );
});
