import { chromium } from "playwright";
import {
  headlessTarget,
  prepareTarget,
  flowDev,
} from "../server/headless-target";
import { test } from "node:test";
import assert from "node:assert/strict";
import { covered, liveSteps, parseDecision } from "../server/live-browser";
import { executionCommand } from "../execution-command";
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
  assert.throws(
    () =>
      headlessTarget("FL", {
        QA_STUDIO_FL_WEB_TARGET:
          process.env.APP_ORIGIN || "http://127.0.0.1:4310",
      }),
    /invalid/,
  );
  assert.equal(headlessTarget("FL", {}), "https://intra-hub-dev.web.app/");
  assert.throws(() => headlessTarget("JM3", {}), /no web target/);
  await assert.rejects(
    queueChatExecution("owner", "FL", "FL-1", {
      message: "Execute the tests",
      requestKey: crypto.randomUUID(),
      target: "https://example.test",
    }),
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

test("headless QA sign-in is restricted to Flow Dev and reads version from the application", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const page = await browser.newPage();
    await page.route("**/*", (r) =>
      r.fulfill({
        contentType: "text/html",
        body: `<meta name="app-version" content="v1.2.3"><label>Email<input type=email></label><input type=password><button onclick="if(document.querySelector('input').value==='qa@example.test' && document.querySelector('[type=password]').value==='fixture')document.body.innerHTML='<nav>Tasks</nav>'">Sign in with password</button>`,
      }),
    );
    let calls = 0;
    const load = async () => {
      calls++;
      return {
        INTRA_BASE_URL: flowDev,
        QA_A_LOGIN: "qa@example.test",
        QA_A_PASSWORD: "fixture",
      };
    };
    const signal = new AbortController().signal;
    await page.goto("https://example.test/");
    await assert.rejects(
      prepareTarget(page, "FL", flowDev, signal, load),
      /Unexpected origin/,
    );
    assert.equal(calls, 0);
    await page.goto(flowDev);
    assert.equal(
      await prepareTarget(page, "FL", flowDev, signal, load),
      "v1.2.3",
    );
    assert.equal(calls, 1);
    assert.equal(await page.locator("nav").innerText(), "Tasks");
  } finally {
    await browser.close();
  }
});
