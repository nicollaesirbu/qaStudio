import { liveSteps } from "../server/live-browser";
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { validatePlan, targetURL } from "../server/execution-plan";
import { executePlan, evidenceRoot } from "../server/browser-executor";
let target: string;
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    `<h1>Executor fixture</h1><select aria-label="Country"><option>Choose</option><option value="ro">Romania</option></select><label>Name <input id="name"></label><button onclick="document.querySelector('#result').textContent='Hello '+document.querySelector('#name').value">Submit</button><p id="result" data-testid="result">Ready</p><input type="password" value="never-capture-this">`,
  );
});
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  target = "http://127.0.0.1:" + (server.address() as any).port + "/";
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
});
const loc = { by: "testId", value: "result" };
function step(
  n: number,
  expected: string,
  assertion: any,
  dependsOn: number[] = [],
  actions: any[] = [],
) {
  return {
    step: n,
    expected,
    dependsOn,
    actions,
    assertions: [assertion],
    blockedReason: "",
  };
}
test("plan preserves all source steps, expectations, dependencies and target boundary", () => {
  const s = step(1, "Ready", { type: "text", locator: loc, value: "Ready" });
  assert.equal(
    validatePlan({ steps: [s] }, [{ expected: "Ready" }], target).steps.length,
    1,
  );
  for (const changed of [
    { ...s, step: 2 },
    { ...s, expected: "Other" },
    { ...s, dependsOn: [1] },
    { ...s, assertions: [] },
    { ...s, actions: [{ type: "goto", path: "https://other.example" }] },
    { ...s, actions: [{ type: "evaluate", code: "process.exit()" }] },
  ])
    assert.throws(() =>
      validatePlan({ steps: [changed] }, [{ expected: "Ready" }], target),
    );
  assert.throws(() => targetURL("file:///etc/passwd"));
  assert.throws(() => targetURL("http://127.0.0.1:4310/"));
});
test("real browser executes ordered actions and stores screenshots plus DOM without input values", async () => {
  const id = randomUUID();
  try {
    const s = step(
      1,
      "Hello QA",
      { type: "text", locator: loc, value: "Hello QA" },
      [],
      [
        { type: "fill", locator: { by: "label", value: "Name" }, value: "QA" },
        {
          type: "click",
          locator: { by: "role", value: "button", name: "Submit" },
        },
      ],
    );
    const plan = validatePlan(
      { steps: [s] },
      [{ expected: s.expected }],
      target,
    );
    let saves = 0;
    const result = await executePlan({
      id,
      target,
      plan,
      signal: new AbortController().signal,
      onStep: async () => {
        saves++;
      },
    });
    assert.equal(result.verdict, "Passed");
    assert.equal(saves, 1);
    assert.equal(result.results[0].actions.length, 2);
    const evidence = await readFile(
      resolve(evidenceRoot(), id, "step-1.json"),
      "utf8",
    );
    assert(!evidence.includes("never-capture-this"));
    const png = await readFile(resolve(evidenceRoot(), id, "step-1.png"));
    assert.equal(png.subarray(1, 4).toString(), "PNG");
  } finally {
    await rm(resolve(evidenceRoot(), id), { recursive: true, force: true });
  }
});
test("failure survives independent passing steps and dependent steps become Blocked", async () => {
  const id = randomUUID();
  try {
    const steps = [
      step(1, "Wrong", { type: "text", locator: loc, value: "Wrong" }),
      step(2, "Ready", { type: "text", locator: loc, value: "Ready" }, [1]),
      step(3, "Ready", { type: "text", locator: loc, value: "Ready" }),
    ];
    const result = await executePlan({
      id,
      target,
      plan: validatePlan({ steps }, steps, target),
      signal: new AbortController().signal,
      onStep: async () => {},
    });
    assert.equal(result.verdict, "Failed");
    assert.deepEqual(
      result.results.map((r) => r.status),
      ["Failed", "Blocked", "Passed"],
    );
  } finally {
    await rm(resolve(evidenceRoot(), id), { recursive: true, force: true });
  }
});
test("cancellation cannot produce a passing execution", async () => {
  const id = randomUUID(),
    abort = new AbortController();
  abort.abort();
  try {
    const steps = [
      step(1, "Ready", { type: "text", locator: loc, value: "Ready" }),
    ];
    const r = await executePlan({
      id,
      target,
      plan: validatePlan({ steps }, steps, target),
      signal: abort.signal,
      onStep: async () => {},
    });
    assert.equal(r.verdict, "Blocked");
  } finally {
    await rm(resolve(evidenceRoot(), id), { recursive: true, force: true });
  }
});

test("saved authentication is isolated by owner, project and origin and expires", async () => {
  const { savedBrowserAuth } = await import("../server/browser-auth");
  const { functionalHash } = await import("../server/domain");
  const { mkdir, writeFile, utimes } = await import("node:fs/promises");
  const user = "test-" + randomUUID(),
    project = "test-project";
  const path = resolve(
    ".local/browser-auth",
    functionalHash([user, project, new URL(target).origin]) + ".json",
  );
  try {
    await mkdir(resolve(".local/browser-auth"), {
      recursive: true,
      mode: 0o700,
    });
    await writeFile(path, JSON.stringify({ cookies: [], origins: [] }), {
      mode: 0o600,
    });
    assert.equal(await savedBrowserAuth(user, project, target), path);
    assert.equal(
      await savedBrowserAuth(user, "other-project", target),
      undefined,
    );
    assert.equal(
      await savedBrowserAuth("another-user", project, target),
      undefined,
    );
    assert.equal(
      await savedBrowserAuth(user, project, "https://different.example/"),
      undefined,
    );
    const old = new Date(Date.now() - 13 * 60 * 60 * 1000);
    await utimes(path, old, old);
    assert.equal(await savedBrowserAuth(user, project, target), undefined);
  } finally {
    await rm(path, { force: true });
  }
});

test("chat uses visible option labels and saves replayable values only after coverage review", async () => {
  const id = randomUUID();
  const steps = [
    {
      action: "Select Romania",
      data: "Romania",
      expected: "Romania is selected",
    },
  ];
  const plan = liveSteps(steps);
  const locator = { by: "label", value: "Country" };
  const answers = [
    { action: { type: "select", locator, value: "Romania" } },
    { expected: steps[0].expected, assertions: [{ type: "visible", locator }] },
    { covered: false },
  ];
  const prompts: string[] = [];
  try {
    const result = await executePlan({
      id,
      target,
      signal: new AbortController().signal,
      plan,
      live: {
        snapshot: { title: "Select country", steps },
        ask: async (prompt) => {
          prompts.push(prompt);
          return JSON.stringify(answers.shift());
        },
      },
      onStep: async () => {},
    });
    assert.equal(result.verdict, "Blocked");
    assert.equal(prompts.length, 3);
    assert.match(prompts[0], /Romania/);
    assert.doesNotMatch(prompts.join(""), /"ro"|never-capture-this/);
    assert.deepEqual(plan.steps[0].actions, [
      { type: "select", locator, value: "ro" },
    ]);
    assert.equal(result.results[0].evidence.length, 2);
    assert.match(result.results[0].actual, /could not be verified/);
  } finally {
    await rm(resolve(evidenceRoot(), id), { recursive: true, force: true });
  }
});
