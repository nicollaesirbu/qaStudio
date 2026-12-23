import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, rm, symlink, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { buildApp } from "../server/app";
import { db, query } from "../server/db";
import {
  nativeAggregate,
  failedFixtureSelection,
  nativeFilter,
  nativeStart,
  validateNativeReport,
  type NativeCase,
} from "../server/native-domain";
import {
  confinedFile,
  importNativeEvidence,
  nativeEvidenceRoot,
} from "../server/native-evidence";
import { pinnedInvocation } from "../server/native-bridge";
import { readNativeReport } from "../server/native-report";
import {
  nativeTick,
  monitorNativeRuns,
  recoverNativeRuns,
} from "../server/native-service";
import { mobileConfig } from "../server/mobile-domain";
const root = resolve(".local/native-test-" + randomUUID()),
  project = "NATIVE-" + randomUUID(),
  sid = randomUUID(),
  other = "native-" + randomUUID(),
  sid2 = randomUUID();
const config = mobileConfig.parse({ localPath: root }),
  fixture = "JM3Autotests.Tests.E2E.Regression.TutorialTests";
const row = (
  name: string,
  status: NativeCase["status"] = "Passed",
): NativeCase => ({
  id: name,
  fullName: fixture + "." + name,
  fixture,
  status,
  message: status === "Failed" ? "Expected tutorial reward" : "",
  duration: "00:00:01",
});
const app = await buildApp();
const headers = { origin: process.env.APP_ORIGIN!, cookie: "session=" + sid };
const request = (url: string, payload?: any, h = headers) =>
  app.inject({
    url,
    method: payload === undefined ? "GET" : "POST",
    headers: h,
    payload,
  });
let prep: string;
const evidenceRuns = new Set<string>();
before(async () => {
  await mkdir(root, { recursive: true });
  await query("INSERT INTO memberships VALUES('owner',$1,'lead')", [project]);
  await query(
    "INSERT INTO users(id,email,name) VALUES($1,$2,'Native fixture')",
    [other, other + "@example.test"],
  );
  await query("INSERT INTO memberships VALUES($1,$2,'tester')", [
    other,
    project,
  ]);
  await query(
    "INSERT INTO sessions VALUES($1,'owner',now()+interval '1 hour'),($2,$3,now()+interval '1 hour')",
    [sid, sid2, other],
  );
  prep = randomUUID();
  await query(
    "INSERT INTO mobile_jobs(id,user_id,project,request_key,config,request,action,branch,state,preparation_id,report) VALUES($1,'owner',$2,$3,$4,'{}','prepare','fixture','ready','fixture-preparation',$5)",
    [
      prep,
      project,
      randomUUID(),
      config,
      {
        candidateSha: "a".repeat(40),
        runtimeSettings: { ok: true },
        platforms: {
          android: {
            state: "ready",
            publicationVerified: true,
            artifact: { buildToken: "fixture-build", version: "fixture" },
          },
        },
      },
    ],
  );
});
after(async () => {
  await query("DELETE FROM native_runs WHERE project=$1", [project]);
  await query("DELETE FROM mobile_jobs WHERE project=$1", [project]);
  await query("DELETE FROM memberships WHERE project=$1", [project]);
  await query("DELETE FROM sessions WHERE token=ANY($1)", [[sid, sid2]]);
  await query("DELETE FROM users WHERE id=$1", [other]);
  await rm(root, { recursive: true, force: true });
  for (const id of evidenceRuns)
    await rm(resolve(nativeEvidenceRoot(), id), {
      recursive: true,
      force: true,
    });
  await app.close();
  await db.end();
});
function input(reruns = 0) {
  return {
    preparationJobId: prep,
    platform: "Android",
    deviceId: "fixture-device",
    reruns,
    reviewed: true,
    acceptReset: true,
    requestKey: randomUUID(),
  };
}
async function start(reruns = 0) {
  const r = await request(
    `/api/projects/${project}/native-runs`,
    input(reruns),
  );
  assert.equal(r.statusCode, 201, r.body);
  const id = r.json().id;
  evidenceRuns.add(id);
  return id;
}
const dependencies = (results: NativeCase[], problems: string[] = []) => ({
  verify: async () => config,
  importEvidence: importNativeEvidence,
  run: async (req: any, signal: AbortSignal, event: any) => {
    assert.equal(req.action, "execute");
    assert.equal(req.execution.deviceId, "fixture-device");
    assert.equal(signal.aborted, false);
    const directory = resolve(root, req.execution.attemptId);
    await mkdir(directory, { recursive: true });
    await writeFile(
      resolve(directory, "failure.log"),
      "Synthetic reviewed test evidence",
    );
    await event({
      type: "result",
      data: {
        directory,
        results,
        problems,
        exitCode: results.some((r) => r.status === "Failed") ? 1 : 0,
        evidence: [
          {
            path: resolve(directory, "failure.log"),
            testName: results[0]?.fullName,
          },
        ],
        runName: "qastudio-" + req.execution.attemptId,
      },
    });
    return { exitCode: 0, result: {} };
  },
});
test("native launch requires review, reset acceptance and explicit bounded device identity", () => {
  assert.throws(() => nativeStart.parse({ ...input(), reviewed: false }));
  assert.throws(() => nativeStart.parse({ ...input(), acceptReset: false }));
  assert.throws(() =>
    nativeStart.parse({ ...input(), deviceId: "$(command)" }),
  );
  assert.throws(() => nativeStart.parse({ ...input(), reruns: 6 }));
});
test("reruns select full failed fixtures and preserve outcomes/history", () => {
  const attempts = [{ results: [row("Setup"), row("Target", "Failed")] }];
  assert.deepEqual(failedFixtureSelection(attempts).expected, [
    row("Setup").fullName,
    row("Target").fullName,
  ]);
  assert.match(nativeFilter([fixture]), /TestCategory=Regression/);
  assert.throws(() => nativeFilter(["x)|TestCategory=Unit"]));
  const recovered = nativeAggregate([
    ...attempts,
    { results: [row("Setup"), row("Target")] },
  ]);
  assert.equal(recovered.verdict, "Passed with reruns");
  assert.equal(recovered.summary.recovered, 1);
  assert.equal(recovered.rows[1].history.length, 2);
  assert.equal(
    nativeAggregate([...attempts, { results: [row("Target", "Skipped")] }])
      .summary.failed,
    1,
  );
  assert.equal(
    nativeAggregate([{ results: [row("A", "Skipped")] }]).verdict,
    "Blocked",
  );
  assert.equal(
    nativeAggregate([
      ...attempts,
      { results: [row("Setup", "Failed"), row("Target")] },
    ]).summary.failed,
    1,
  );
});
test("report reconciliation rejects missing identities, runner mismatch and non-test exits", () => {
  const rows = [row("A")],
    summary = {
      runName: "attempt",
      platform: "Android",
      mode: "FreshRun",
      trxCreated: true,
      exitCode: 0,
      testExitCode: 0,
    };
  assert.deepEqual(
    validateNativeReport(
      summary,
      rows,
      [rows[0].fullName],
      0,
      "attempt",
      "Android",
    ),
    [],
  );
  assert.ok(
    validateNativeReport(summary, rows, [], 0, "attempt", "Android").length,
  );
  assert.ok(
    validateNativeReport(
      summary,
      rows,
      [rows[0].fullName],
      0,
      "another",
      "Android",
    ).length,
  );
  assert.ok(
    validateNativeReport(
      { ...summary, exitCode: 1 },
      rows,
      [rows[0].fullName],
      1,
      "attempt",
      "Android",
    ).length,
  );
});
test("prepared invocation preserves runner options and pins build before device launch", () => {
  let calls = 0;
  const launch = {
    regressionInvocation: () => {
      calls++;
      return {
        command: "node",
        args: [
          "runner",
          "--run-name",
          "old",
          "--filter",
          "TestCategory=Regression",
          "--mode",
          "FreshRun",
        ],
        env: { VSTestNoBuild: "true" },
        settingsPath: "settings",
      };
    },
  };
  const payload = {
    attemptId: randomUUID(),
    platform: "Android" as const,
    deviceId: "serial",
    candidateSha: "a".repeat(40),
    buildToken: "build",
    fixtures: [fixture],
    expected: [],
  };
  const fn = pinnedInvocation(launch, payload, "unique");
  assert.throws(() => fn({}, { candidateSha: "b".repeat(40) }, {}, {}));
  assert.equal(calls, 0);
  const invocation = fn(
    {},
    {
      candidateSha: payload.candidateSha,
      artifacts: { android: { buildToken: "build" } },
    },
    {},
    {},
  );
  assert.equal(invocation.env.JM3_AUTOMATION_ANDROID_DEVICE_ID, "serial");
  assert.equal(invocation.env.VSTestNoBuild, "true");
  assert.ok(invocation.args.includes("FreshRun"));
  assert.ok(invocation.args.includes("unique"));
});
test("evidence rejects traversal, symlinks and private files; copies survive source deletion", async () => {
  const base = resolve(root, "evidence");
  await mkdir(base);
  const run = randomUUID(),
    attempt = randomUUID();
  evidenceRuns.add(run);
  await writeFile(resolve(base, "step.log"), "proof");
  await writeFile(resolve(base, "appsettings.json"), "secret");
  await symlink(resolve(base, "step.log"), resolve(base, "link.log"));
  await assert.rejects(confinedFile(base, resolve(root, "outside")));
  await assert.rejects(confinedFile(base, resolve(base, "link.log")));
  const imported = await importNativeEvidence(
    run,
    attempt,
    base,
    ["step.log", "link.log", "appsettings.json"].map((p) => ({
      path: resolve(base, p),
    })),
  );
  assert.equal(imported.files.length, 1);
  assert.equal(imported.warnings.length, 2);
  await rm(resolve(base, "step.log"));
  assert.equal(
    await readFile(
      resolve(nativeEvidenceRoot(), run, attempt, imported.files[0].name),
      "utf8",
    ),
    "proof",
  );
});
test("native API enforces lead/owner, readiness, origin and request idempotency", async () => {
  const url = `/api/projects/${project}/native-runs`,
    payload = input();
  assert.equal(
    (await request(url, payload, { ...headers, cookie: "session=" + sid2 }))
      .statusCode,
    403,
  );
  assert.equal(
    (await request(url, { ...payload, platform: "IOS" })).statusCode,
    409,
  );
  assert.equal(
    (
      await request(url, payload, {
        ...headers,
        origin: "http://untrusted.test",
      })
    ).statusCode,
    403,
  );
  const created = await request(url, payload);
  assert.equal(created.statusCode, 201);
  const id = created.json().id;
  assert.equal((await request(url, payload)).json().id, id);
  assert.equal(
    (await request(url, { ...payload, deviceId: "another" })).statusCode,
    409,
  );
  assert.equal(
    (
      await request(`/api/native-runs/${id}`, undefined, {
        ...headers,
        cookie: "session=" + sid2,
      })
    ).statusCode,
    404,
  );
  await request(`/api/native-runs/${id}/cancel`, {});
  assert.equal(
    (await request(`/api/native-runs/${id}`)).json().state,
    "cancelled",
  );
});
test("worker imports evidence, retries failed fixture once, retains original failure and serves owned downloads", async () => {
  const id = await start(1);
  await nativeTick(
    "Android",
    dependencies([row("Setup"), row("Target", "Failed")]),
  );
  let d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.state, "queued");
  assert.equal(d.attempts.length, 2);
  assert.deepEqual(d.attempts[1].selection.fixtures, [fixture]);
  assert.equal(d.attempts[1].selection.expected.length, 2);
  await nativeTick("Android", dependencies([row("Setup"), row("Target")]));
  d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.state, "completed");
  assert.equal(d.verdict, "Passed with reruns");
  assert.equal(
    d.rows.find((r: any) => r.fullName.endsWith("Target")).history[0].status,
    "Failed",
  );
  const a = d.attempts[0],
    f = a.evidence.files[0],
    url = `/api/native-runs/${id}/evidence/${a.id}/${f.id}`;
  assert.equal((await request(url)).body, "Synthetic reviewed test evidence");
  assert.equal(
    (await request(url, undefined, { ...headers, cookie: "session=" + sid2 }))
      .statusCode,
    404,
  );
  assert.equal(
    (await request(`/api/native-runs/${id}/evidence/${a.id}/${randomUUID()}`))
      .statusCode,
    404,
  );
  assert.equal(
    (
      await request(`/api/native-runs/${id}/rerun`, {
        reviewed: true,
        acceptReset: true,
      })
    ).statusCode,
    409,
  );
});
test("manual reruns require renewed approval and do not restart automatic budget", async () => {
  const id = await start();
  await nativeTick(
    "Android",
    dependencies([row("Setup"), row("Target", "Failed")]),
  );
  assert.equal(
    (
      await request(`/api/native-runs/${id}/rerun`, {
        reviewed: true,
        acceptReset: false,
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await request(`/api/native-runs/${id}/rerun`, {
        reviewed: true,
        acceptReset: true,
      })
    ).statusCode,
    200,
  );
  assert.equal(
    (
      await request(`/api/native-runs/${id}/rerun`, {
        reviewed: true,
        acceptReset: true,
      })
    ).statusCode,
    409,
  );
  await nativeTick(
    "Android",
    dependencies([row("Setup"), row("Target", "Failed")]),
  );
  const d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.state, "completed");
  assert.equal(d.verdict, "Failed");
  assert.equal(d.attempts.length, 2);
  assert.equal(d.attempts[1].kind, "manual");
});
test("incomplete rerun remains blocked and cannot erase earlier failed evidence", async () => {
  const id = await start(1);
  await nativeTick("Android", dependencies([row("Target", "Failed")]));
  await nativeTick(
    "Android",
    dependencies([row("Target", "Skipped")], ["Incomplete run"]),
  );
  const d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.state, "blocked");
  assert.equal(d.verdict, "Failed");
  assert.equal(d.summary.failed, 1);
  assert.equal(d.attempts[0].evidence.files.length, 1);
  assert.equal(
    (
      await request(`/api/native-runs/${id}/rerun`, {
        reviewed: true,
        acceptReset: true,
      })
    ).statusCode,
    409,
  );
});
test("monitor persists 300 second schedule and stale workers are interrupted without replay", async () => {
  const id = await start();
  await query(
    "UPDATE native_runs SET state='running',next_monitor_at=now()-interval '1 second' WHERE id=$1",
    [id],
  );
  assert.equal(await monitorNativeRuns(), 1);
  assert.equal(
    (
      await query(
        "SELECT extract(epoch from(next_monitor_at-last_monitor_at))::int AS seconds FROM native_runs WHERE id=$1",
        [id],
      )
    )[0].seconds,
    300,
  );
  await query(
    "UPDATE native_runs SET updated_at=now()-interval '1 minute' WHERE id=$1",
    [id],
  );
  assert.ok((await recoverNativeRuns()).some((r) => r.id === id));
  assert.equal(
    (await request(`/api/native-runs/${id}`)).json().state,
    "interrupted",
  );
});
test("worker rechecks permissions before launching devices", async () => {
  const id = await start();
  await query(
    "UPDATE memberships SET role='tester' WHERE user_id='owner' AND project=$1",
    [project],
  );
  let called = false;
  try {
    await nativeTick("Android", {
      ...dependencies([]),
      run: async () => {
        called = true;
        return { exitCode: 0, result: {} };
      },
    });
    assert.equal(called, false);
    assert.equal(
      (await query("SELECT state FROM native_runs WHERE id=$1", [id]))[0].state,
      "blocked",
    );
  } finally {
    await query(
      "UPDATE memberships SET role='lead' WHERE user_id='owner' AND project=$1",
      [project],
    );
  }
});
test("report importer reconciles discovery and collects only referenced attachments", async () => {
  const directory = resolve(root, "report");
  await mkdir(resolve(directory, "allure-results"), { recursive: true });
  await writeFile(
    resolve(directory, "execution-summary.json"),
    JSON.stringify({
      runName: "sample",
      platform: "Android",
      mode: "FreshRun",
      exitCode: 0,
      testExitCode: 0,
      trxCreated: true,
    }),
  );
  await writeFile(resolve(directory, "results.trx"), "<fixture/>");
  await writeFile(
    resolve(directory, "requested-tests.txt"),
    row("Setup").fullName,
  );
  await writeFile(
    resolve(directory, "allure-results", "one-result.json"),
    JSON.stringify({
      fullName: row("Setup").fullName,
      attachments: [{ source: "shot.png" }],
    }),
  );
  const node = {
    getAttribute: (k: string) => (k === "className" ? fixture : ""),
    getElementsByTagName: () => [],
  };
  const parser = () => ({
    records: new Map([
      [
        "x",
        {
          id: "x",
          fullName: row("Setup").fullName,
          outcome: "Passed",
          definition: { getElementsByTagName: () => [node] },
          result: node,
        },
      ],
    ]),
  });
  const report = await readNativeReport(
    directory,
    "sample",
    "Android",
    0,
    parser,
  );
  assert.deepEqual(report.problems, []);
  assert.equal(report.results[0].status, "Passed");
  assert.ok(report.evidence.some((e) => e.path.endsWith("shot.png")));
  await rm(resolve(directory, "execution-summary.json"));
  const partial = await readNativeReport(
    directory,
    "sample",
    "Android",
    0,
    parser,
  );
  assert.equal(partial.results.length, 1);
  assert.ok(partial.problems.some((p) => p.includes("summary")));
  const mismatch = await readNativeReport(
    directory,
    "sample",
    "Android",
    0,
    parser,
    [row("Target").fullName],
  );
  assert.ok(mismatch.problems.length);
});

test("evidence copy failure preserves already observed Failed results", async () => {
  const id = await start();
  await nativeTick("Android", {
    ...dependencies([row("Target", "Failed")]),
    importEvidence: async () => {
      throw Error("Synthetic disk failure");
    },
  });
  const d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.state, "blocked");
  assert.equal(d.verdict, "Failed");
  assert.equal(d.attempts[0].results[0].status, "Failed");
});
test("cancellation during execution preserves imported results without scheduling reruns", async () => {
  const id = await start(2),
    base = dependencies([row("Target", "Failed")]);
  await nativeTick("Android", {
    ...base,
    run: async (...args: any[]) => {
      await request(`/api/native-runs/${id}/cancel`, {});
      return base.run(args[0], args[1], args[2]);
    },
  });
  const d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.state, "cancelled");
  assert.equal(d.verdict, "Failed");
  assert.equal(d.attempts.length, 1);
});
test("platform lanes run independently and never claim a second same-platform job", async () => {
  const id = await start();
  await query(
    "UPDATE mobile_jobs SET report=jsonb_set(report,'{platforms,ios}',report->'platforms'->'android'||'{\"signingVerified\":true}'::jsonb) WHERE id=$1",
    [prep],
  );
  const response = await request(`/api/projects/${project}/native-runs`, {
    ...input(),
    platform: "IOS",
  });
  assert.equal(response.statusCode, 201, response.body);
  evidenceRuns.add(response.json().id);
  let entered!: () => void, release!: () => void;
  const ready = new Promise<void>((r) => (entered = r)),
    wait = new Promise<void>((r) => (release = r));
  const base = dependencies([row("Setup")]);
  const running = nativeTick("Android", {
    ...base,
    run: async (...args: any[]) => {
      entered();
      await wait;
      return base.run(args[0], args[1], args[2]);
    },
  });
  await ready;
  try {
    assert.equal(await nativeTick("Android", base), false);
    assert.equal(await nativeTick("IOS", base), true);
    assert.equal(
      (await request(`/api/native-runs/${response.json().id}`)).json().state,
      "completed",
    );
  } finally {
    release();
    await running;
  }
  assert.equal(
    (await request(`/api/native-runs/${id}`)).json().state,
    "completed",
  );
});
test("native bridge child process selects its unique report and does not bypass invocation pins", async () => {
  const { runMobileBridge } = await import("../server/mobile-engine");
  const repository = resolve(root, "bridge-repo"),
    automation = resolve(repository, "JM3Autotests"),
    scripts = resolve(automation, "scripts");
  await mkdir(resolve(scripts, "regression-preparation"), { recursive: true });
  await mkdir(resolve(scripts, "jm3-runner"), { recursive: true });
  await writeFile(
    resolve(scripts, "regression-preparation/state.mjs"),
    `export const preparationLayout=root=>({automationRoot:root});`,
  );
  await writeFile(
    resolve(scripts, "regression-preparation/local-settings.mjs"),
    `export const loadPreparationEnvironment=(layout,env)=>env;`,
  );
  await writeFile(
    resolve(scripts, "regression-preparation/launch.mjs"),
    `
 import {mkdir,writeFile} from 'node:fs/promises';import {resolve} from 'node:path';import assert from 'node:assert/strict';
 export function regressionInvocation(){return {command:process.execPath,args:['runner','--run-name','default','--filter','TestCategory=Regression','--mode','FreshRun'],env:{VSTestNoBuild:'true'}};}
 export async function runPreparedRegression(layout,options,hooks){
 assert.deepEqual(Object.keys(hooks),['regressionInvocation']);assert.equal(options.recordVideoOnFailure,true);assert.equal(options.openReport,false);
 const invocation=hooks.regressionInvocation(layout,{candidateSha:'${"a".repeat(40)}',artifacts:{android:{buildToken:'fixture-build'}}},options,options.environment);
 assert.equal(invocation.env.JM3_AUTOMATION_ANDROID_DEVICE_ID,'fixture-device');const name=invocation.args[invocation.args.indexOf('--run-name')+1];
 const dir=resolve(layout.automationRoot,'TestResults/Regression','20261223-120000__'+name);await mkdir(dir,{recursive:true});
 await writeFile(resolve(dir,'execution-summary.json'),JSON.stringify({runName:name,platform:'Android',mode:'FreshRun',exitCode:1,testExitCode:1,trxCreated:true}));
 await writeFile(resolve(dir,'results.trx'),'synthetic adapter fixture');await writeFile(resolve(dir,'requested-tests.txt'),'${fixture}.Target');return {code:1};
 }
 `,
  );
  await writeFile(
    resolve(scripts, "jm3-runner/trx.mjs"),
    `export function readTrx(){const result={getAttribute:()=>'',getElementsByTagName:()=>[]};return {records:new Map([['id',{id:'id',fullName:'${fixture}.Target',outcome:'Failed',definition:{getElementsByTagName:()=>[{getAttribute:()=> '${fixture}'}]},result}]])};}`,
  );
  const events: any[] = [];
  const cfg = mobileConfig.parse({ localPath: repository });
  const execution = {
    attemptId: randomUUID(),
    platform: "Android",
    deviceId: "fixture-device",
    candidateSha: "a".repeat(40),
    buildToken: "fixture-build",
    fixtures: [],
    expected: [],
  };
  const result = await runMobileBridge(
    {
      config: cfg,
      action: "execute",
      branch: "",
      preparationId: "fixture",
      execution,
    },
    new AbortController().signal,
    async (e) => {
      events.push(e);
    },
    async () => {},
  );
  assert.equal(result.exitCode, 0);
  assert.equal(result.result.exitCode, 1);
  assert.equal(result.result.results[0].status, "Failed");
  assert.deepEqual(result.result.problems, []);
  assert.ok(result.result.directory.includes(execution.attemptId));
  const rejected = await runMobileBridge(
    {
      config: cfg,
      action: "execute",
      branch: "",
      preparationId: "fixture",
      execution: {
        ...execution,
        attemptId: randomUUID(),
        buildToken: "changed",
      },
    },
    new AbortController().signal,
    async (e) => {
      events.push(e);
    },
    async () => {},
  );
  assert.equal(rejected.exitCode, 1);
  assert.equal(rejected.result, undefined);
  assert.match(events.at(-1).data.reason, /Prepared build changed/);
});

test("a nonzero bridge exit cannot certify a passing report", async () => {
  const id = await start(),
    base = dependencies([row("Setup")]);
  await nativeTick("Android", {
    ...base,
    run: async (...args: any[]) => {
      await base.run(args[0], args[1], args[2]);
      return { exitCode: 1, result: {} };
    },
  });
  const d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.state, "blocked");
  assert.equal(d.verdict, "Blocked");
  assert.equal(d.summary.passed, 1);
});
test("Android can start with verified runtime settings while iOS WDA is blocked", async () => {
  await query(
    "UPDATE mobile_jobs SET report=jsonb_set(report,'{runtimeSettings}', $2::jsonb) WHERE id=$1",
    [
      prep,
      JSON.stringify({
        ok: false,
        platforms: { android: { ok: true }, ios: { ok: false } },
      }),
    ],
  );
  try {
    const id = await start();
    assert.equal(
      (
        await request(`/api/projects/${project}/native-runs`, {
          ...input(),
          platform: "IOS",
        })
      ).statusCode,
      409,
    );
    await request(`/api/native-runs/${id}/cancel`, {});
  } finally {
    await query(
      "UPDATE mobile_jobs SET report=jsonb_set(report,'{runtimeSettings}', '{\"ok\":true}'::jsonb) WHERE id=$1",
      [prep],
    );
  }
});

async function resetAnalyses() {
  await query(
    "DELETE FROM native_analyses WHERE run_id IN (SELECT id FROM native_runs WHERE project=$1)",
    [project],
  );
  await query(
    "UPDATE native_runs SET state='cancelled' WHERE project=$1 AND state='queued'",
    [project],
  );
}
function aiAnswer(prompt: string) {
  const input = JSON.parse(
    prompt.slice(
      prompt.indexOf("JSON evidence:\n") + "JSON evidence:\n".length,
    ),
  );
  return {
    text: JSON.stringify({
      summary: "Synthetic AI assessment; verdict unchanged.",
      findings: input.tests.map((t: any) => ({
        fullName: t.fullName,
        classification: "insufficient_evidence",
        confidence: "low",
        observation: "Saved test assertion failed.",
        hypothesis: "Review requirements before confirming a product defect.",
        nextChecks: [
          "Compare original business assertion with observed reward.",
        ],
        references: [
          t.observations.find((o: any) => o.status === "Failed").reference,
          ...input.logs.slice(0, 1).map((l: any) => l.reference),
        ],
      })),
    }),
    usage: { input_tokens: 100, output_tokens: 50 },
  };
}
const aiDeps = {
  status: async () => ({ available: true, reason: "Synthetic provider" }),
  run: async (prompt: string) => aiAnswer(prompt),
};
test("AI queues only after all automatic reruns and includes recovered failures", async () => {
  const { nativeAnalysisTick } = await import("../server/native-analysis");
  await resetAnalyses();
  const id = await start(1);
  await nativeTick("Android", dependencies([row("Target", "Failed")]));
  assert.equal(
    (await query("SELECT id FROM native_analyses WHERE run_id=$1", [id]))
      .length,
    0,
  );
  assert.equal(
    (
      await request(`/api/native-runs/${id}/analyze`, {
        requestKey: randomUUID(),
      })
    ).statusCode,
    409,
  );
  await nativeTick("Android", dependencies([row("Target")]));
  let d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.analyses[0].state, "queued");
  assert.equal(d.analyses[0].revision, 2);
  await nativeAnalysisTick(aiDeps);
  d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.analyses[0].state, "completed");
  assert.equal(d.analyses[0].input.tests[0].recovered, true);
  assert.equal(d.verdict, "Passed with reruns");
  assert.equal(d.analyses[0].usage.output_tokens, 50);
});
test("manual analysis is authorized, idempotent and retains prior analysis history", async () => {
  const { nativeAnalysisTick } = await import("../server/native-analysis");
  await resetAnalyses();
  const id = await start();
  await nativeTick("Android", dependencies([row("Target", "Failed")]));
  await nativeAnalysisTick(aiDeps);
  const url = `/api/native-runs/${id}/analyze`,
    payload = { requestKey: randomUUID() };
  assert.equal(
    (await request(url, payload, { ...headers, cookie: "session=" + sid2 }))
      .statusCode,
    404,
  );
  const first = await request(url, payload);
  assert.equal(first.statusCode, 200);
  assert.equal((await request(url, payload)).json().id, first.json().id);
  assert.equal(
    (await request(url, { requestKey: randomUUID() })).json().id,
    first.json().id,
  );
  await nativeAnalysisTick(aiDeps);
  const d = (await request(`/api/native-runs/${id}/report`)).json();
  assert.equal(d.analyses.length, 2);
  assert.equal(d.analyses[0].trigger, "manual");
  assert.equal(d.analyses[0].state, "completed");
  assert.equal(d.verdict, "Failed");
  assert.equal(d.summary.failed, 1);
  await request(url, { requestKey: randomUUID() });
  assert.equal((await request(url, payload)).json().id, first.json().id);
});
test("unavailable Codex and malformed answers cannot change execution verdicts", async () => {
  const { nativeAnalysisTick } = await import("../server/native-analysis");
  await resetAnalyses();
  const id = await start();
  await nativeTick("Android", dependencies([row("Target", "Failed")]));
  let called = false;
  await nativeAnalysisTick({
    status: async () => ({ available: false, reason: "unavailable" }),
    run: async () => {
      called = true;
      return aiAnswer("");
    },
  });
  assert.equal(called, false);
  let d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.analyses[0].state, "unavailable");
  await request(`/api/native-runs/${id}/analyze`, { requestKey: randomUUID() });
  await nativeAnalysisTick({
    ...aiDeps,
    run: async () => ({ text: "not valid JSON SECRET", usage: null }),
  });
  d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.analyses[0].state, "failed");
  assert.ok(!JSON.stringify(d.analyses).includes("SECRET"));
  assert.equal(d.verdict, "Failed");
  assert.equal(d.state, "completed");
});
test("new reruns supersede AI work and prevent late publication", async () => {
  const { nativeAnalysisTick } = await import("../server/native-analysis");
  await resetAnalyses();
  const id = await start();
  await nativeTick("Android", dependencies([row("Target", "Failed")]));
  await nativeAnalysisTick({
    ...aiDeps,
    run: async (prompt: string) => {
      assert.equal(
        (
          await request(`/api/native-runs/${id}/rerun`, {
            reviewed: true,
            acceptReset: true,
          })
        ).statusCode,
        200,
      );
      return aiAnswer(prompt);
    },
  });
  const d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.state, "queued");
  assert.equal(d.analyses[0].state, "superseded");
  assert.equal(d.analyses[0].result, null);
  await request(`/api/native-runs/${id}/cancel`, {});
});
test("analysis cancellation, stale recovery and access revocation never alter native outcomes", async () => {
  const { nativeAnalysisTick, recoverNativeAnalyses } =
    await import("../server/native-analysis");
  await resetAnalyses();
  const id = await start();
  await nativeTick("Android", dependencies([row("Target", "Failed")]));
  const [job] = await query("SELECT * FROM native_analyses WHERE run_id=$1", [
    id,
  ]);
  await nativeAnalysisTick({
    ...aiDeps,
    run: async (prompt: string) => {
      await request(`/api/native-runs/${id}/analyses/${job.id}/cancel`, {});
      return aiAnswer(prompt);
    },
  });
  assert.equal(
    (await request(`/api/native-runs/${id}`)).json().analyses[0].state,
    "cancelled",
  );
  const next = (
    await request(`/api/native-runs/${id}/analyze`, {
      requestKey: randomUUID(),
    })
  ).json();
  await query(
    "UPDATE native_analyses SET state='running',updated_at=now()-interval '1 minute' WHERE id=$1",
    [next.id],
  );
  assert.equal((await recoverNativeAnalyses())[0].id, next.id);
  await request(`/api/native-runs/${id}/analyze`, { requestKey: randomUUID() });
  await query(
    "UPDATE memberships SET role='tester' WHERE user_id='owner' AND project=$1",
    [project],
  );
  let called = false;
  try {
    await nativeAnalysisTick({
      ...aiDeps,
      run: async (prompt: string) => {
        called = true;
        return aiAnswer(prompt);
      },
    });
    assert.equal(called, false);
  } finally {
    await query(
      "UPDATE memberships SET role='lead' WHERE user_id='owner' AND project=$1",
      [project],
    );
  }
  const d = (await request(`/api/native-runs/${id}`)).json();
  assert.equal(d.state, "completed");
  assert.equal(d.verdict, "Failed");
});
test("clean passing native runs do not spend AI allowance", async () => {
  await resetAnalyses();
  const id = await start();
  await nativeTick("Android", dependencies([row("Target")]));
  assert.equal(
    (await request(`/api/native-runs/${id}`)).json().analyses.length,
    0,
  );
  assert.equal(
    (
      await request(`/api/native-runs/${id}/analyze`, {
        requestKey: randomUUID(),
      })
    ).statusCode,
    409,
  );
});
