import { test } from "node:test";
import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import Fastify from "fastify";
import { inviteList, teamAccess, tunnelArgs } from "../server/team-access";
import {
  anthropic,
  deviceCode,
  deviceUrl,
  login,
} from "../server/team-provider";
import { Tester, portal } from "../server/team-portal";
import { testerEnv, runCodex } from "../server/codex";

const email = "tester@example.test";
test("The tunnel requires explicit, unique emails and a separate restriction per tester", () => {
  for (const bad of [
    [],
    ["*@example.test"],
    [email, email.toUpperCase()],
    ["-option@example.test"],
    ["other"],
    ["a,b@example.test"],
  ])
    assert.equal(inviteList.safeParse(bad).success, false);
  assert.deepEqual(
    tunnelArgs("http://127.0.0.1:3000", [
      email.toUpperCase(),
      "b@example.test",
    ]).slice(-4),
    ["--allowed-mail", email, "--allowed-mail", "b@example.test"],
  );
});
test("Only local owners can share, and a failed tunnel does not leave invitations", async () => {
  const app = Fastify();
  app.addHook("onRequest", async (req) => {
    req.actor = { id: String(req.headers.actor), name: "", email };
  });
  teamAccess(app, async () => {
    throw Error("secret");
  });
  try {
    for (const [actor, host, status] of [
      ["tester", "127.0.0.1", 403],
      ["owner", "test.trycloudflare.com", 403],
      ["owner", "127.0.0.1", 503],
    ] as const) {
      const res = await app.inject({
        method: "POST",
        url: "/api/settings/team/start",
        headers: { host, actor },
        payload: { emails: [email] },
      });
      assert.equal(res.statusCode, status);
      assert.doesNotMatch(res.body, /secret/);
    }
    const state = (
      await app.inject({
        url: "/api/settings/team",
        headers: { host: "127.0.0.1", actor: "owner" },
      })
    ).json();
    assert.equal(state.state, "off");
    assert.deepEqual(state.invitations, []);
  } finally {
    await app.close();
  }
});
test("Origin, one-use invites, session revocation and inaccessible owner routes", async () => {
  const host = "sample.trycloudflare.com",
    origin = "https://" + host;
  const { app, list } = await portal([email], () => origin);
  try {
    const payload = { email, code: list()[0].code };
    const post = (
      url: string,
      body: object,
      headers: Record<string, string> = {},
    ) =>
      app.inject({
        method: "POST",
        url: "/api/" + url,
        headers: { host, origin, ...headers },
        payload: body,
      });
    assert.equal(
      (await post("join", payload, { origin: "https://example.test" }))
        .statusCode,
      403,
    );
    assert.equal(
      (await post("join", payload, { host: "localhost" })).statusCode,
      403,
    );
    assert.equal(
      (await post("join", { ...payload, email: "other@example.test" }))
        .statusCode,
      401,
    );
    const response = await post("join", payload);
    assert.equal(response.statusCode, 200);
    assert.ok(response.cookies[0].secure && response.cookies[0].httpOnly);
    assert.equal(list()[0].code, undefined);
    assert.equal((await post("join", payload)).statusCode, 401);
    const headers = {
      cookie: response.headers["set-cookie"]!.toString().split(";")[0],
    };
    assert.equal((await post("auth/local", {}, headers)).statusCode, 404);
    assert.equal(
      (await post("settings/team/start", {}, headers)).statusCode,
      404,
    );
    assert.equal(
      (await post("chat", { agent: "analysis", message: "hello" }, headers))
        .statusCode,
      404,
    );
    assert.equal((await post("logout", {}, headers)).statusCode, 200);
    assert.equal(
      (await post("connect", { provider: "codex" }, headers)).statusCode,
      401,
    );
  } finally {
    await app.close();
  }
});
test("The CLI reads only the isolated login and shows only a code for the official URL", async () => {
  assert.equal(deviceCode("https://other.test\nABCD-12345\n"), undefined);
  assert.equal(
    deviceCode(deviceUrl + "\n\u001b[1mABCD-12345\u001b[0m\n"),
    "ABCD-12345",
  );
  const home = await mkdtemp(resolve(".local/team-test-"));
  try {
    assert.equal(testerEnv(home).OPENAI_API_KEY, undefined);
    const command = resolve(home, "fake.cjs");
    await writeFile(
      command,
      `#!/usr/bin/env node
const fs=require("node:fs");
if(process.env.HOME!==__dirname || process.env.CODEX_HOME!==__dirname || !process.argv.includes('cli_auth_credentials_store="file"'))process.exit(1);
if(process.argv.includes("--device-auth")){
 console.log("https://auth.openai.com/codex/device");console.log("ABCD-12345");
 fs.writeFileSync("auth.json","test");
}else if(process.argv.includes("exec")&&process.argv.includes("read-only")&&process.argv.includes("--ephemeral")){
 console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:"ok"}}))
}else process.exit(2)`,
      { mode: 0o700 },
    );
    let code = "";
    const signal = AbortSignal.timeout(5000);
    await login(
      home,
      signal,
      (value) => {
        code = value;
      },
      command,
    );
    assert.equal(code, "ABCD-12345");
    assert.equal(
      (await runCodex("hi", signal, command, [], undefined, home)).text,
      "ok",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
});
test("Claude validates the tester key without a paid prompt and rejects incomplete messages", async () => {
  const signal = AbortSignal.timeout(2000);
  const request: typeof fetch = async (url, options) => {
    assert.equal(new Headers(options?.headers).get("x-api-key"), "test");
    assert.equal(options?.redirect, "error");
    if (options?.method === "GET") {
      assert.equal(options.body, undefined);
      assert.equal(
        url,
        "https://api.anthropic.com/v1/models/claude-sonnet-4-6",
      );
      return Response.json({ id: "claude-sonnet-4-6" });
    }
    assert.equal(url, "https://api.anthropic.com/v1/messages");
    return Response.json({
      stop_reason: "end_turn",
      content: [
        { type: "text", text: "answer" },
        { type: "thinking", text: "private" },
      ],
    });
  };
  await anthropic("test", signal, undefined, request);
  assert.equal(await anthropic("test", signal, "prompt", request), "answer");
  await assert.rejects(
    anthropic("test", signal, "hello", async () =>
      Response.json({ stop_reason: "max_tokens", content: [] }),
    ),
  );
  await assert.rejects(
    anthropic(
      "test",
      signal,
      undefined,
      async () => new Response("private", { status: 401 }),
    ),
    /Claude unavailable/,
  );
});
test("Failures are redacted and a disconnect cancels outstanding turns without fallback", async () => {
  let aborted = false,
    cleaned = 0;
  const tester = new Tester(email, (c) => ({
    async connect() {
      if (c.provider === "claude") throw Error(c.key);
    },
    async answer(_prompt, signal) {
      return new Promise((resolve) =>
        signal.addEventListener("abort", () => {
          aborted = true;
          resolve("late");
        }),
      );
    },
    async dispose() {
      cleaned++;
    },
  }));
  tester.connect({ provider: "claude", key: "sensitive" });
  await setImmediate();
  assert.doesNotMatch(JSON.stringify(tester.view()), /sensitive/);
  assert.equal(tester.view().connected, false);
  tester.connect({ provider: "codex" });
  await setImmediate();
  assert.equal(tester.view().connected, true);
  const signal = new AbortController().signal;
  const answer = assert.rejects(tester.answer("hi", signal, []));
  await assert.rejects(tester.answer("again", signal, []), /current request/);
  await tester.disconnect();
  await answer;
  assert.equal(aborted, true);
  assert.equal(cleaned, 2);
  assert.equal(tester.view().connected, false);
});

test("Abandoned Codex cleanup preserves live and unrelated directories", async () => {
  const { cleanAbandonedLogins } = await import("../server/team-provider");
  const { mkdir, readdir } = await import("node:fs/promises");
  const base = await mkdtemp(resolve(".local/team-stale-"));
  try {
    const live = "api-" + process.pid;
    for (const name of [live, "api-2147483646", "unrelated"])
      await mkdir(resolve(base, name));
    await cleanAbandonedLogins(base);
    assert.deepEqual((await readdir(base)).sort(), [live, "unrelated"]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test("A Quick Tunnel becomes usable only after the Cloudflare email challenge redirect", async () => {
  const { verifyEmailGate } = await import("../server/team-access");
  const url = "https://fixture.trycloudflare.com",
    signal = AbortSignal.timeout(1000);
  await verifyEmailGate(url, signal, async (_, init) => {
    assert.equal(init?.redirect, "manual");
    return Response.redirect(
      "https://login.trycloudflare.com/authorize?state=example",
      302,
    );
  });
  for (const response of [
    new Response("public"),
    Response.redirect("https://other.test/authorize"),
    Response.redirect(url + "/wrong"),
  ])
    await assert.rejects(
      verifyEmailGate(url, signal, async () => response),
      /No email challenge/,
    );
});

import {
  teamApi,
  EmailVerificationRequired,
  MissingSession,
} from "../src/team-api";

test("Team requests keep same-origin credentials and referrers and never follow an email verification redirect", async () => {
  let calls = 0;
  const send: typeof fetch = async (path, opts) => {
    calls++;
    assert.equal(path, "/api/join");
    assert.equal(opts?.credentials, "same-origin");
    assert.equal(opts?.referrer, "/");
    assert.equal(opts?.referrerPolicy, "same-origin");
    assert.equal(opts?.redirect, "manual");
    assert.equal(opts?.method, "POST");
    return Response.redirect("https://login.trycloudflare.com/authorize", 302);
  };
  await assert.rejects(
    teamApi("join", { code: "test-only" }, send),
    EmailVerificationRequired,
  );
  assert.equal(calls, 1);
});
test("Cloudflare text errors and HTML are separate from rejected invitations or missing sessions", async () => {
  for (const response of [
    new Response("Unauthorized\n", { status: 401 }),
    new Response("Forbidden", { status: 403 }),
    new Response("<html>Sign in</html>", {
      headers: { "content-type": "text/html" },
    }),
    { type: "opaqueredirect", status: 0, headers: new Headers() } as Response,
  ]) {
    await assert.rejects(
      teamApi("session", undefined, async () => response),
      EmailVerificationRequired,
    );
  }
  await assert.rejects(
    teamApi("join", {}, async () =>
      Response.json({ error: "Invalid or used invitation." }, { status: 401 }),
    ),
    /^Error: Invalid or used invitation\.$/,
  );
  await assert.rejects(
    teamApi("session", undefined, async () =>
      Response.json(
        { error: "Join with a fresh invitation." },
        { status: 401 },
      ),
    ),
    MissingSession,
  );
  for (const response of [
    new Response("private proxy body", { status: 502 }),
    new Response("not json", {
      headers: { "content-type": "application/json" },
    }),
  ]) {
    await assert.rejects(
      teamApi("session", undefined, async () => response),
      /^Error: The workspace did not return a valid response/,
    );
  }
  assert.deepEqual(
    await teamApi("session", undefined, async () =>
      Response.json({ connected: true }),
    ),
    { connected: true },
  );
});
