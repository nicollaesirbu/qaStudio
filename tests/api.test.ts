import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { buildApp } from "../server/app";
import { query, db } from "../server/db";
import { tick } from "../server/worker";
const id = "test-" + randomUUID(),
  other = id + "-other",
  sid = randomUUID(),
  sid2 = randomUUID();
const app = await buildApp(),
  origin = process.env.APP_ORIGIN!;
const headers = { origin, cookie: "session=" + sid };
before(async () => {
  for (const user of [id, other]) {
    await query("INSERT INTO users(id,email,name) VALUES($1,$2,'Test user')", [
      user,
      user + "@example.test",
    ]);
    await query("INSERT INTO memberships VALUES($1,'FL','tester')", [user]);
  }
  await query(
    "INSERT INTO sessions VALUES($1,$2,now()+interval '1 hour'),($3,$4,now()+interval '1 hour')",
    [sid, id, sid2, other],
  );
});
after(async () => {
  const ids = [id, other];
  await query(
    "DELETE FROM events WHERE run_id IN (SELECT id FROM runs WHERE user_id=ANY($1))",
    [ids],
  );
  for (const table of [
    "runs",
    "messages",
    "audit",
    "memberships",
    "sessions",
    "sources",
    "cases",
  ])
    await query("DELETE FROM " + table + " WHERE user_id=ANY($1)", [ids]);
  await query("DELETE FROM users WHERE id=ANY($1)", [ids]);
  await app.close();
  await db.end();
});
test("authentication and request origin are required", async () => {
  assert.equal((await app.inject({ url: "/api/me" })).statusCode, 401);
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/FL/runs",
        headers: { cookie: headers.cookie },
        payload: {},
      })
    ).statusCode,
    403,
  );
});
test("tester cannot run regression or access another project", async () => {
  const payload = {
    agent: "regression",
    message: "Run tests",
    requestKey: randomUUID(),
  };
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/FL/runs",
        headers,
        payload,
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/projects/JM3/messages?agent=analysis",
        headers,
      })
    ).statusCode,
    403,
  );
});
test("requests are idempotent and private, worker reports actual connection block", async () => {
  const payload = {
    agent: "analysis",
    message: "Analyze rewards",
    requestKey: randomUUID(),
  };
  const request = () =>
    app.inject({
      method: "POST",
      url: "/api/projects/FL/runs",
      headers,
      payload,
    });
  const [first, second] = await Promise.all([request(), request()]);
  assert.deepEqual([first.statusCode, second.statusCode].sort(), [200, 201]);
  assert.equal(first.json().id, second.json().id);
  const run = first.json();
  assert.equal(
    (
      await app.inject({
        url: "/api/runs/" + run.id,
        headers: { cookie: "session=" + sid2 },
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/FL/runs",
        headers,
        payload: { ...payload, message: "Different" },
      })
    ).statusCode,
    409,
  );
  await tick();
  const final = await app.inject({ url: "/api/runs/" + run.id, headers });
  assert.equal(final.json().state, "blocked");
  assert.match(final.json().reason, /AI access/);
  const events = await app.inject({
    url: "/api/runs/" + run.id + "/events",
    headers,
  });
  assert.match(events.body, /blocked/);
  assert.equal(
    (
      await query("SELECT * FROM messages WHERE user_id=$1 AND role=$2", [
        id,
        "user",
      ])
    ).length,
    1,
  );
});
test("worker checks revocation again before processing", async () => {
  const r = await app.inject({
    method: "POST",
    url: "/api/projects/FL/runs",
    headers,
    payload: {
      agent: "executor",
      message: "Execute",
      requestKey: randomUUID(),
    },
  });
  await query("DELETE FROM memberships WHERE user_id=$1", [id]);
  await tick();
  const [run] = await query("SELECT * FROM runs WHERE id=$1", [r.json().id]);
  assert.match(run.reason, /revoked/);
  await query("INSERT INTO memberships VALUES($1,'FL','tester')", [id]);
});
test("case drafts require imported source and optimistic revision", async () => {
  await query(
    "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-TEST','FL',$1,'Story','body','v1')",
    [id],
  );
  const body = {
    sourceId: "FL-TEST",
    title: "Case",
    steps: [{ action: "Open", data: "Account", expected: "Visible" }],
  };
  const r = await app.inject({
    method: "POST",
    url: "/api/projects/FL/cases",
    headers,
    payload: body,
  });
  assert.equal(r.statusCode, 201);
  const c = r.json();
  const edit = { ...body, title: "Editorial title", revision: 1 };
  const update = await app.inject({
    method: "PATCH",
    url: "/api/cases/" + c.id,
    headers,
    payload: edit,
  });
  assert.equal(update.statusCode, 200);
  assert.equal(update.json().functional_hash, c.functional_hash);
  assert.equal(
    (
      await app.inject({
        method: "PATCH",
        url: "/api/cases/" + c.id,
        headers,
        payload: edit,
      })
    ).statusCode,
    409,
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/projects/FL/cases",
        headers: { cookie: "session=" + sid2 },
      })
    ).json().length,
    0,
  );
});

test("cancellation is owner-scoped and idempotent", async () => {
  const r = await app.inject({
    method: "POST",
    url: "/api/projects/FL/runs",
    headers,
    payload: {
      agent: "analysis",
      message: "Cancel me",
      requestKey: randomUUID(),
    },
  });
  const url = "/api/runs/" + r.json().id + "/cancel";
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url,
        headers: { origin, cookie: "session=" + sid2 },
        payload: {},
      })
    ).statusCode,
    404,
  );
  assert.equal(
    (await app.inject({ method: "POST", url, headers, payload: {} })).json()
      .cancelled,
    true,
  );
  assert.equal(
    (await app.inject({ method: "POST", url, headers, payload: {} })).json()
      .cancelled,
    false,
  );
});
test("manual provider selection never silently falls back", async () => {
  const r = await app.inject({
    method: "POST",
    url: "/api/projects/FL/runs",
    headers,
    payload: {
      agent: "analysis",
      provider: "claude",
      message: "Provider check",
      requestKey: randomUUID(),
    },
  });
  await tick();
  const [row] = await query("SELECT * FROM runs WHERE id=$1", [r.json().id]);
  assert.equal(row.state, "blocked");
  assert.match(row.reason, /No fallback/);
});
test("an abandoned run is interrupted without retry", async () => {
  const { recover } = await import("../server/worker");
  const r = await app.inject({
    method: "POST",
    url: "/api/projects/FL/runs",
    headers,
    payload: {
      agent: "analysis",
      message: "Recovery check",
      requestKey: randomUUID(),
    },
  });
  await query(
    "UPDATE runs SET state='running',updated_at=now()-interval '1 minute' WHERE id=$1",
    [r.json().id],
  );
  await recover();
  const [row] = await query("SELECT state FROM runs WHERE id=$1", [
    r.json().id,
  ]);
  assert.equal(row.state, "interrupted");
});
