import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { test } from "node:test";
import { initialGrants } from "../team-policy";
import {
  permitted,
  policy,
  requestPermission,
  isMember,
} from "../server/team-policy";
import { allowedRoute } from "../server/team-workspace";
import { personalCall } from "../server/team-link";
import { Tester } from "../server/team-portal";
import {
  personalFlow,
  readPersonalIssue,
  FlowReadError,
} from "../server/personal-flow";
import { resolve } from "node:path";

test("Project policy separates lead role, browser execution, automation and mobile access", () => {
  const grants = initialGrants();
  assert.equal(policy.safeParse(grants).success, true);
  assert.equal(permitted(grants.FL, "write"), true);
  assert.equal(permitted(grants.FL, "execute"), false);
  assert.equal(permitted({ role: "viewer", permissions: [] }, "write"), false);
  assert.equal(permitted({ role: "none", permissions: [] }), false);
  for (const [role, permissions] of [
    ["viewer", ["execute"]],
    ["tester", ["mobile"]],
    ["tester", ["regress"]],
    ["lead", ["mobile"]],
    ["owner", []],
    ["lead", ["execute", "execute"]],
  ]) {
    assert.equal(
      policy.safeParse({ ...grants, FL: { role, permissions } }).success,
      false,
    );
  }
  assert.ok(
    policy.safeParse({
      ...grants,
      JM3: { role: "lead", permissions: ["mobile"] },
    }).success,
  );
  for (const [url, method, needed] of [
    ["/api/projects/:project/stories/:story/browser-runs", "POST", "execute"],
    ["/api/executions/:id/start", "POST", "execute"],
    ["/api/projects/:project/automation-repository", "POST", "automate"],
    ["/api/automations/:id/commit", "POST", "automate"],
    ["/api/native-runs/:id/rerun", "POST", "mobile"],
    ["/api/projects/:project/mobile-config", "GET", "mobile"],
    ["/api/regressions/:id/analyze", "POST", "regress"],
    ["/api/projects/:project/cases/:id/clarification", "PATCH", "write"],
  ])
    assert.equal(requestPermission(url, method), needed);
});
test("Team actions can only select workspace operations, with no owner identity, machine configuration or arbitrary paths", async () => {
  for (const path of [
    "/settings/team",
    "/settings/ai",
    "/auth/local",
    "/logout",
    "/projects/FL/browser-session/open",
    "/projects/FL/../settings/team",
    "/projects/FL/messages?agent=analysis%26owner",
    "//host/path",
    "/projects/FL/mobile-config",
    "/automations/abc/push",
    "/runs/abc/events",
    "/projects/JM3/stories/..%2Fsettings/cases.csv",
  ])
    assert.equal(allowedRoute(path, "POST"), false, path);
  for (const path of [
    "/projects/FL/messages?storyId=FL-321&agent=analysis",
    "/projects/JM3/stories/JM3-2/cases.csv",
    "/executions/abc/run-report/xlsx",
  ])
    assert.ok(allowedRoute(path, "GET"));
  assert.equal(isMember("owner"), false);
  await assert.rejects(personalCall("owner", { kind: "status" }));
});
test("A project request cannot switch a signed-in provider or use it after disconnection", async () => {
  let calls = 0;
  const tester = new Tester("someone@example.test", () => ({
    async connect() {},
    async answer(prompt, signal, images) {
      calls++;
      assert.deepEqual(images, ["example.png"]);
      return "answer";
    },
    async dispose() {},
  }));
  const signal = new AbortController().signal;
  await assert.rejects(tester.answer("prompt", signal, []));
  tester.connect({ provider: "claude", key: "fixture" });
  await Promise.resolve();
  await assert.rejects(tester.answer("prompt", signal, [], "codex"));
  const response = await tester.answer(
    "prompt",
    signal,
    ["example.png"],
    "claude",
  );
  assert.equal(response.text, "answer");
  await tester.disconnect();
  await assert.rejects(tester.answer("prompt", signal, [], "claude"));
  assert.equal(calls, 1);
});
test("Isolated Flow CLI checks the invited email and pinned uid before every read", async () => {
  const old = process.env.FLOW_EXECUTABLE;
  process.env.FLOW_EXECUTABLE = resolve("tests/e2e/fixtures/team-flow.cjs");
  try {
    const account = {
      email: "first@example.test",
      uid: "fixture-first",
      token: "fixture-first-account",
    };
    const args = ["issue", "show", "FL-321"];
    assert.equal((await personalFlow(account, args)).key, "FL-321");
    for (const update of [
      { uid: "other" },
      { email: "other@example.test" },
      { token: "" },
      { token: "invalid-fixture" },
    ])
      await assert.rejects(
        personalFlow({ ...account, ...update }, args),
        /Could not verify personal Flow/,
      );
  } finally {
    if (old) process.env.FLOW_EXECUTABLE = old;
    else delete process.env.FLOW_EXECUTABLE;
  }
});

test("Personal imports use only the verified issue endpoint and preserve safe failure reasons", async () => {
  const old = process.env.FLOW_EXECUTABLE;
  process.env.FLOW_EXECUTABLE = resolve("tests/e2e/fixtures/team-flow.cjs");
  const account = {
    email: "first@example.test",
    uid: "fixture-first",
    token: "fixture-first-account",
  };
  const signal = new AbortController().signal;
  const issue = {
    key: "FL-25",
    projectKey: "FL",
    title: "Source",
    description: "Requirement",
    updatedAt: "revision",
  };
  try {
    let calls = 0;
    const read = (
      body: unknown,
      status = 200,
      identity: typeof account | undefined = account,
      key = issue.key,
    ) =>
      readPersonalIssue(identity, key, signal, async (url, opts) => {
        calls++;
        if (
          String(url) !== "https://intra-hub-dev.web.app/api/v1/issues/FL-25" ||
          opts?.method !== "GET" ||
          opts.redirect !== "error" ||
          opts.cache !== "no-store" ||
          new Headers(opts.headers).get("Authorization") !==
            "Bearer " + account.token
        )
          throw Error("Incorrect request");
        return Response.json(body, { status });
      });
    await assert.rejects(readPersonalIssue(undefined, "FL-25", signal), {
      code: "disconnected",
    });
    await assert.rejects(read(issue, 200, account, "FL-25/other"), {
      code: "key",
    });
    await assert.rejects(read(issue, 200, { ...account, uid: "new-user" }), {
      code: "identity",
    });
    assert.equal(calls, 0);
    for (const payload of [
      { ...issue, extra: "private" },
      { issue },
      { data: issue },
    ])
      assert.deepEqual(await read(payload), issue);
    assert.equal(calls, 3);
    for (const invalid of [
      { ...issue, key: "FL-26" },
      { ...issue, projectKey: "JM3" },
      { key: "FL-25" },
    ])
      await assert.rejects(read(invalid), { code: "invalid" });
    for (const [status, code] of [
      [401, "rejected"],
      [403, "forbidden"],
      [404, "missing"],
      [429, "unavailable"],
      [503, "unavailable"],
    ] as const)
      await assert.rejects(
        read({ error: "private" }, status),
        (err: unknown) =>
          err instanceof FlowReadError &&
          err.code === code &&
          !err.message.includes("private"),
      );
    assert.equal(FlowReadError.decode("private error").code, "unavailable");
    assert.equal(FlowReadError.decode("constructor").code, "unavailable");
  } finally {
    if (old) process.env.FLOW_EXECUTABLE = old;
    else delete process.env.FLOW_EXECUTABLE;
  }
});

test("Historical validation downloads accept one read-only selector on a specific automation job", () => {
  const job = randomUUID(),
    run = randomUUID();
  const root = "/automations/" + job + "/validation/";
  for (const phase of ["independent", "repeat-parallel"]) {
    const base = root + phase;
    for (const query of ["?run=" + run, "?legacy=true"]) {
      assert.ok(allowedRoute(base + query, "GET"));
      for (const method of ["PATCH", "POST"])
        assert.equal(allowedRoute(base + query, method), false);
    }
    for (const suffix of [
      "?run=abc",
      "?run=" + run + "&legacy=true",
      "?run=" + run + "&run=" + run,
      "?legacy=false",
      "?legacy=true#later",
      "?run=" + run + "%26agent=executor",
    ]) {
      assert.equal(allowedRoute(base + suffix, "GET"), false);
    }
  }
  for (const path of [
    root + "other?run=" + run,
    "/executions/" + job + "/validation/independent?run=" + run,
    "/projects/FL/messages?legacy=true",
    "/automations/abc/validation/independent?legacy=true",
    "/automations/" + job + "/commit?run=" + run,
  ])
    assert.equal(allowedRoute(path, "GET"), false);
});
