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
  await query(
    "DELETE FROM regression_events WHERE run_id IN (SELECT id FROM regression_runs WHERE user_id=ANY($1))",
    [ids],
  );
  await query(
    "DELETE FROM regression_attempts WHERE run_id IN (SELECT id FROM regression_runs WHERE user_id=ANY($1))",
    [ids],
  );
  await query(
    "DELETE FROM mobile_events WHERE job_id IN (SELECT id FROM mobile_jobs WHERE user_id=ANY($1))",
    [ids],
  );
  for (const table of [
    "mobile_jobs",
    "mobile_configs",
    "regression_runs",
    "regression_configs",
    "automation_jobs",
    "automation_repositories",
    "browser_executions",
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

test("execution reports and evidence are private; review and case versions are enforced", async () => {
  const [c] = await query("SELECT * FROM cases WHERE user_id=$1 LIMIT 1", [id]);
  const execution = randomUUID();
  const plan = {
    steps: [
      {
        step: 1,
        expected: c.steps[0].expected,
        dependsOn: [],
        actions: [],
        assertions: [
          { type: "visible", locator: { by: "text", value: "Visible" } },
        ],
        blockedReason: "",
      },
    ],
  };
  await query(
    "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,request_key,state,plan) VALUES($1,$2,'FL',$3,$4,'https://example.test/','QA','test-build',$5,'ready',$6)",
    [
      execution,
      id,
      c.id,
      JSON.stringify(c),
      randomUUID(),
      JSON.stringify(plan),
    ],
  );
  for (const suffix of ["", "/report", "/evidence/step-1.png"])
    assert.equal(
      (
        await app.inject({
          url: "/api/executions/" + execution + suffix,
          headers: { cookie: "session=" + sid2 },
        })
      ).statusCode,
      404,
    );
  assert.equal(
    (
      await app.inject({
        url: "/api/executions/" + execution + "/report",
        headers,
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (
      await app.inject({
        url: "/api/executions/" + execution + "/evidence/step-1.png",
        headers,
      })
    ).statusCode,
    404,
  );
  const start = (body: any) =>
    app.inject({
      method: "POST",
      url: "/api/executions/" + execution + "/start",
      headers,
      payload: body,
    });
  assert.equal((await start({ plan, reviewed: false })).statusCode, 400);
  const changed = structuredClone(plan);
  changed.steps[0].expected = "Weakened expectation";
  assert.equal(
    (await start({ plan: changed, reviewed: true })).statusCode,
    400,
  );
  await query("UPDATE cases SET functional_hash='changed' WHERE id=$1", [c.id]);
  assert.equal((await start({ plan, reviewed: true })).statusCode, 409);
  await query("UPDATE cases SET functional_hash=$2 WHERE id=$1", [
    c.id,
    c.functional_hash,
  ]);
  assert.equal((await start({ plan, reviewed: true })).statusCode, 200);
  assert.equal((await start({ plan, reviewed: true })).statusCode, 409);
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/executions/" + execution + "/cancel",
        headers,
        payload: {},
      })
    ).json().cancelled,
    true,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/FL/browser-session/open",
        headers,
        payload: { target: "https://example.test/" },
      })
    ).statusCode,
    403,
  );
});

test("an interrupted browser worker preserves observed failures and never retries", async () => {
  const { executionTick } = await import("../server/execution-worker");
  const [c] = await query("SELECT * FROM cases WHERE user_id=$1 LIMIT 1", [id]);
  const execution = randomUUID();
  await query(
    "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,request_key,state,results,updated_at) VALUES($1,$2,'FL',$3,$4,'https://example.test/','QA','test-build',$5,'running',$6,now()-interval '1 minute')",
    [
      execution,
      id,
      c.id,
      JSON.stringify(c),
      randomUUID(),
      JSON.stringify([{ step: 1, status: "Failed" }]),
    ],
  );
  await executionTick();
  const [r] = await query("SELECT * FROM browser_executions WHERE id=$1", [
    execution,
  ]);
  assert.equal(r.state, "interrupted");
  assert.equal(r.verdict, "Failed");
});

test("automation endpoints enforce owner access and never expose another job", async () => {
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/FL/automations",
        headers,
        payload: {
          executionId: randomUUID(),
          category: "forms",
          requestKey: randomUUID(),
        },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/FL/automation-repository",
        headers,
        payload: { localPath: "/tmp/not-authorized" },
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (await app.inject({ url: "/api/automations/" + randomUUID(), headers }))
      .statusCode,
    404,
  );
});

test("regression start, configuration and results require QA lead permission", async () => {
  for (const route of ["regressions", "regression-config"])
    assert.equal(
      (await app.inject({ url: "/api/projects/FL/" + route, headers }))
        .statusCode,
      403,
    );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/FL/regressions",
        headers,
        payload: {},
      })
    ).statusCode,
    403,
  );
});
test("five-minute monitoring records due checks once and recovery never replays a run", async () => {
  const { monitorRegressions, recoverRegressions } =
    await import("../server/regression-service");
  const run = randomUUID();
  await query(
    "INSERT INTO regression_runs(id,user_id,project,request_key,config,request,state,next_monitor_at) VALUES($1,$2,'FL',$3,'{}','{}','running',now()-interval '1 second')",
    [run, id, randomUUID()],
  );
  assert.equal(await monitorRegressions(), 1);
  assert.equal(await monitorRegressions(), 0);
  const [check] = await query(
    "SELECT extract(epoch from(next_monitor_at-last_monitor_at))::int AS seconds FROM regression_runs WHERE id=$1",
    [run],
  );
  assert.equal(check.seconds, 300);
  const events = await query(
    "SELECT * FROM regression_events WHERE run_id=$1 AND kind='monitor'",
    [run],
  );
  assert.equal(events.length, 1);
  assert.equal(events[0].body.workerResponsive, true);
  await query(
    "UPDATE regression_runs SET updated_at=now()-interval '1 minute' WHERE id=$1",
    [run],
  );
  await recoverRegressions();
  const [recovered] = await query("SELECT * FROM regression_runs WHERE id=$1", [
    run,
  ]);
  assert.equal(recovered.state, "interrupted");
  assert.equal(recovered.verdict, "Blocked");
  assert.equal(recovered.analysis_state, "not_run");
  assert.equal(recovered.next_monitor_at, null);
});

test("regression reports retain a blocked runner verdict and remain owner scoped", async () => {
  const run = randomUUID();
  const item = {
    id: "case",
    title: "Case",
    file: "tests/case.spec.ts",
    line: 1,
  };
  await query("UPDATE memberships SET role='lead' WHERE user_id=ANY($1)", [
    [id, other],
  ]);
  try {
    await query(
      "INSERT INTO regression_runs(id,user_id,project,request_key,config,request,state,inventory,verdict) VALUES($1,$2,'FL',$3,'{}','{}','blocked',$4,'Blocked')",
      [run, id, randomUUID(), JSON.stringify([item])],
    );
    await query(
      "INSERT INTO regression_attempts(id,run_id,ordinal,kind,state,results) VALUES($1,$2,1,'initial','blocked',$3)",
      [
        randomUUID(),
        run,
        JSON.stringify([{ ...item, status: "Passed", duration: 1 }]),
      ],
    );
    const response = await app.inject({
      url: "/api/regressions/" + run + "/report",
      headers,
    });
    assert.equal(response.statusCode, 200);
    assert.equal(response.json().results.verdict, "Blocked");
    assert.equal(response.json().results.summary.passed, 1);
    assert.equal(
      (
        await app.inject({
          url: "/api/regressions/" + run + "/report",
          headers: { ...headers, cookie: "session=" + sid2 },
        })
      ).statusCode,
      404,
    );
  } finally {
    await query("UPDATE memberships SET role='tester' WHERE user_id=ANY($1)", [
      [id, other],
    ]);
  }
});

test("mobile tooling is lead-only, owner-only for mutations, and reports remain private", async () => {
  assert.equal(
    (await app.inject({ url: "/api/projects/FL/mobile-config", headers }))
      .statusCode,
    403,
  );
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/FL/mobile-jobs",
        headers,
        payload: {
          action: "prepare",
          requestKey: randomUUID(),
          reviewed: true,
        },
      })
    ).statusCode,
    403,
  );
  await query("UPDATE memberships SET role='lead' WHERE user_id=ANY($1)", [
    [id, other],
  ]);
  try {
    assert.equal(
      (await app.inject({ url: "/api/projects/FL/mobile-config", headers }))
        .statusCode,
      200,
    );
    assert.equal(
      (
        await app.inject({
          method: "POST",
          url: "/api/projects/FL/mobile-jobs",
          headers,
          payload: { action: "devices", requestKey: randomUUID() },
        })
      ).statusCode,
      403,
    );
    const job = randomUUID();
    await query(
      "INSERT INTO mobile_jobs(id,user_id,project,request_key,config,request,action,branch,state) VALUES($1,$2,'FL',$3,'{}','{}','preflight','fixture','blocked')",
      [job, id, randomUUID()],
    );
    assert.equal(
      (
        await app.inject({
          url: "/api/mobile-jobs/" + job + "/report",
          headers,
        })
      ).statusCode,
      200,
    );
    assert.equal(
      (
        await app.inject({
          url: "/api/mobile-jobs/" + job + "/report",
          headers: { ...headers, cookie: "session=" + sid2 },
        })
      ).statusCode,
      404,
    );
  } finally {
    await query("UPDATE memberships SET role='tester' WHERE user_id=ANY($1)", [
      [id, other],
    ]);
  }
});

test("story overview counts a case once and excludes outdated results and coverage", async () => {
  const caseId = randomUUID(),
    key = "FL-2801";
  await query(
    "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL',$2,'Record payments','Details','v1')",
    [key, id],
  );
  await query(
    "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,$2,'FL',$3,'New card','current','[]')",
    [caseId, id, key],
  );
  for (const [age, verdict] of [
    [5, "Failed"],
    [1, "Passed"],
  ]) {
    await query(
      `INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,request_key,created_at)
   VALUES($1,$2,'FL',$3,'{"functional_hash":"current"}','https://example.test','Dev','v2','completed',$4,$5,now()-$6*interval '1 minute')`,
      [randomUUID(), id, caseId, verdict, randomUUID(), age],
    );
  }
  const board = async (cookie = headers.cookie) => {
    const res = await app.inject({
      url: "/api/projects/FL/stories",
      headers: { cookie },
    });
    assert.equal(res.statusCode, 200);
    return res.json().find((r: any) => r.id === key);
  };
  assert.equal(await board("session=" + sid2), undefined);
  const stepsUrl = "/api/projects/FL/cases/" + caseId + "/steps";
  assert.deepEqual((await app.inject({ url: stepsUrl, headers })).json(), {
    revision: 1,
    steps: [],
  });
  assert.equal(
    (
      await app.inject({
        url: stepsUrl,
        headers: { cookie: "session=" + sid2 },
      })
    ).statusCode,
    404,
  );
  const job = async (sha: string | null, validation: string) =>
    query(
      `INSERT INTO automation_jobs(id,user_id,project,case_id,category,state,request_key,snapshot,commit_sha,validation)
 VALUES($1,$2,'FL',$3,'payments','committed',$4,'{"execution":{"snapshot":{"functional_hash":"current"}}}',$5,$6)`,
      [randomUUID(), id, caseId, randomUUID(), sha, { status: validation }],
    );
  await job(null, "Passed");
  await job("abc", "Failed");
  assert.equal((await board()).cases[0].automated, false);
  await job("def", "Passed");
  await job("ghi", "Passed");
  const row = await board();
  assert.equal(row.cases.length, 1);
  assert.equal(row.cases[0].verdict, "Passed");
  assert.equal(row.cases[0].automated, true);
  const mark = async (revision: number, value: boolean, token = sid) =>
    app.inject({
      method: "PATCH",
      url: "/api/projects/FL/cases/" + caseId + "/clarification",
      headers: { origin, cookie: "session=" + token },
      payload: { revision, needsClarification: value },
    });
  assert.equal((await mark(1, true, sid2)).statusCode, 409);
  assert.equal((await mark(2, true)).statusCode, 409);
  assert.equal((await mark(1, true)).statusCode, 200);
  assert.equal((await board()).cases[0].needsClarification, true);
  assert.equal((await mark(1, false)).statusCode, 200);
  await query("UPDATE cases SET functional_hash='changed' WHERE id=$1", [
    caseId,
  ]);
  const changed = (await board()).cases[0];
  assert.equal(changed.verdict, null);
  assert.equal(changed.automated, false);
  assert.equal(changed.needsClarification, false);
});
test("inline chat binds the source and isolates story, stage, owner and general chat", async () => {
  const storyId = "FL-2802",
    requestKey = randomUUID();
  await query(
    "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL',$2,'Second story','details','v1')",
    [storyId, id],
  );
  const send = (payload: object, token = sid) =>
    app.inject({
      method: "POST",
      url: "/api/projects/FL/runs",
      headers: { origin, cookie: "session=" + token },
      payload: {
        agent: "executor",
        message: "Check the story",
        storyId,
        requestKey,
        ...payload,
      },
    });
  assert.equal((await send({}, sid2)).statusCode, 404);
  assert.equal((await send({ sourceIds: ["FL-2801"] })).statusCode, 400);
  const sent = await send({});
  assert.equal(sent.statusCode, 201);
  const board = await app.inject({ url: "/api/projects/FL/stories", headers });
  const active = board.json().find((story: any) => story.id === storyId).active;
  assert.deepEqual(active, [
    { story_id: storyId, agent: "executor", state: "queued" },
  ]);
  assert.equal(
    (await send({ storyId: undefined, sourceIds: [storyId] })).statusCode,
    409,
  );
  await tick();
  const read = async (path: string, token = sid) => {
    const r = await app.inject({
      url: "/api/projects/FL/" + path,
      headers: { cookie: "session=" + token },
    });
    assert.equal(r.statusCode, 200);
    return r.json();
  };
  const [run] = await read("runs?storyId=" + storyId);
  assert.deepEqual(run.request.sourceIds, [storyId]);
  assert.equal(run.state, "blocked");
  assert.ok(!(await read("runs")).some((r: any) => r.id === run.id));
  const history = "messages?agent=executor&storyId=" + storyId;
  assert.deepEqual(
    (await read(history)).map((m: any) => m.role),
    ["user", "system"],
  );
  assert.deepEqual(await read(history, sid2), []);
  assert.deepEqual(
    await read("messages?agent=analysis&storyId=" + storyId),
    [],
  );
  assert.deepEqual(await read("messages?agent=executor&storyId=FL-2801"), []);
  assert.ok(
    !(await read("messages?agent=executor")).some(
      (m: any) => m.body === "Check the story",
    ),
  );
});

test("CSV export is private and format selection cannot publish Flow cases", async () => {
  const key = "FL-2901";
  await query(
    "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL',$2,'CSV source','content','v1')",
    [key, id],
  );
  const payload = {
    agent: "analysis",
    storyId: key,
    message: "Generate",
    requestKey: randomUUID(),
    analysisFormat: "flow",
  };
  const rejected = await app.inject({
    method: "POST",
    url: "/api/projects/FL/runs",
    headers,
    payload,
  });
  assert.equal(rejected.statusCode, 409);
  assert.match(rejected.body, /not available yet/);
  assert.equal(
    (
      await app.inject({
        method: "POST",
        url: "/api/projects/FL/runs",
        headers,
        payload: { ...payload, storyId: undefined, analysisFormat: "csv" },
      })
    ).statusCode,
    400,
  );
  const create = await app.inject({
    method: "POST",
    url: "/api/projects/FL/cases",
    headers,
    payload: {
      sourceId: key,
      title: "CSV case",
      steps: [{ action: "Open", data: "", expected: "Visible" }],
    },
  });
  assert.equal(create.statusCode, 201);
  const url = `/api/projects/FL/stories/${key}/cases.csv`;
  const exported = await app.inject({ url, headers });
  assert.equal(exported.statusCode, 200);
  assert.match(exported.headers["content-type"]!, /text\/csv/);
  assert.match(exported.body, /CSV case/);
  assert.match(exported.body, /Not run/);
  assert.equal(
    (
      await app.inject({
        url,
        headers: { ...headers, cookie: "session=" + sid2 },
      })
    ).statusCode,
    404,
  );
  assert.equal((await app.inject({ url })).statusCode, 401);
  assert.equal(
    (await app.inject({ url: url.replace("/FL/", "/JM3/"), headers }))
      .statusCode,
    403,
  );
});

test("clear context archives the entire selected chat only, blocking stale and active requests", async () => {
  const storyId = "FL-3901";
  const scope = { agent: "executor", storyId };
  const clear = (lastMessageId: string, overrides = {}, project = "FL") =>
    app.inject({
      method: "POST",
      url: "/api/projects/" + project + "/messages/clear",
      headers,
      payload: { ...scope, lastMessageId, ...overrides },
    });
  await query(
    "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL',$2,'Reset','details','v1')",
    [storyId, id],
  );
  await query(
    `INSERT INTO messages(user_id,project,agent,story_id,role,body)
    SELECT $1,'FL','executor',$2,'assistant','past' FROM generate_series(1,105)`,
    [id, storyId],
  );
  await query(
    `INSERT INTO messages(user_id,project,agent,story_id,role,body) VALUES
    ($1,'FL','executor',NULL,'user','keep'),
    ($1,'FL','analysis',$3,'user','keep'),
    ($1,'FL','executor','FL-3902','user','keep'),
    ($1,'JM3','executor',$3,'user','keep'),
    ($2,'FL','executor',$3,'user','keep')`,
    [id, other, storyId],
  );
  const sent = await app.inject({
    method: "POST",
    url: "/api/projects/FL/runs",
    headers,
    payload: { ...scope, message: "active", requestKey: randomUUID() },
  });
  assert.equal(sent.statusCode, 201);
  const read = async () =>
    (
      await app.inject({
        url: "/api/projects/FL/messages?agent=executor&storyId=" + storyId,
        headers,
      })
    ).json();
  const latest = (await read()).at(-1).id;
  assert.equal((await clear(latest)).statusCode, 409);
  assert.equal((await clear(latest, {}, "JM3")).statusCode, 403);
  assert.equal(
    (await clear(latest, { agent: "regression", storyId: undefined }))
      .statusCode,
    403,
  );
  await tick();
  assert.equal((await clear(latest)).statusCode, 409);
  const messages = await read();
  assert.equal(messages.length, 100);
  const execution = randomUUID();
  const caseId = randomUUID();
  await query(
    "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,$2,'FL',$3,'Case','v1','[]')",
    [caseId, id, storyId],
  );
  await query(
    `INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,request_key,state)
     VALUES($1,$2,'FL',$3,$4,'http://localhost','QA','fixture',$5,'running')`,
    [
      execution,
      id,
      caseId,
      { source_id: storyId, chatMessage: latest },
      randomUUID(),
    ],
  );
  assert.equal((await clear(messages.at(-1).id)).statusCode, 409);
  await query(
    "UPDATE browser_executions SET state='completed',verdict='Passed' WHERE id=$1",
    [execution],
  );
  assert.equal((await clear(messages.at(-1).id)).statusCode, 200);
  assert.deepEqual(await read(), []);
  assert.equal(
    (
      await query("SELECT verdict FROM browser_executions WHERE id=$1", [
        execution,
      ])
    )[0].verdict,
    "Passed",
  );
  const kept = await query(
    "SELECT id FROM messages WHERE user_id=ANY($1) AND body='keep' AND archived_at IS NULL",
    [[id, other]],
  );
  assert.equal(kept.length, 5);
  assert.equal(
    (await query("SELECT id FROM runs WHERE id=$1", [sent.json().id])).length,
    1,
  );
});
