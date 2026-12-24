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
import { personalFlow } from "../server/personal-flow";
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
