import { test } from "node:test";
import assert from "node:assert/strict";
import { covered, liveSteps, parseDecision } from "../server/live-browser";
import { executionCommand } from "../src/BrowserChat";
import { queueChatExecution } from "../server/chat-execution";
const source = { action: "Fill name", data: "John", expected: "John is shown" };
const locator = { by: "label", value: "Name" };
const parse = (value: unknown) =>
  parseDecision(JSON.stringify(value), source, "https://example.test/");
test("only explicit chat commands offer execution, questions and negations stay advisory", () => {
  for (const text of [
    "Execute the tests",
    "Run all tests",
    "/run",
    "Rulează testele",
    "Executa testele!",
  ])
    assert.ok(executionCommand(text));
  for (const text of [
    "Could we run tests?",
    "Don't execute the tests",
    "Explain /run",
    "Run tests except payments",
  ])
    assert.ok(!executionCommand(text));
});
test("live turns bind source order, exact expectation, action types, input and origin", () => {
  const plan = liveSteps([source, source]);
  assert.deepEqual(
    plan.steps.map((s) => s.dependsOn),
    [[], [1]],
  );
  const valid = { action: { type: "fill", locator, value: "John" } };
  assert.deepEqual(parse(valid), valid);
  const assertions = [{ type: "value", locator, value: "John" }];
  assert.deepEqual(parse({ expected: source.expected, assertions }), {
    expected: source.expected,
    assertions,
  });
  for (const invalid of [
    { verdict: "Passed" },
    { expected: "changed", assertions },
    { expected: source.expected, assertions: [] },
    { action: { type: "fill", locator, value: "not in test" } },
    { action: { type: "goto", path: "https://elsewhere.test" } },
    { action: { type: "evaluate", value: "script" } },
    { action: { type: "click", locator: { by: "css", value: "*" } } },
  ])
    assert.throws(() => parse(invalid));
});
test("browser execution denies other users and the Studio origin before launching", async () => {
  await assert.rejects(
    queueChatExecution("guest", "FL", "FL-1", {}),
    /local owner/,
  );
  await assert.rejects(
    queueChatExecution("owner", "FL", "FL-1", {
      target: process.env.APP_ORIGIN || "http://127.0.0.1:4310",
      environment: "Dev",
      build: "1",
      requestKey: crypto.randomUUID(),
      cases: [{ id: crypto.randomUUID(), revision: 1 }],
    }),
    /QA Studio/,
  );
});

test("coverage review fails closed and cannot assign a verdict", () => {
  assert.ok(covered('{"covered":true}'));
  for (const text of [
    '{"covered":false}',
    '{"covered":true,"verdict":"Passed"}',
    "{}",
  ])
    assert.ok(!covered(text));
});
