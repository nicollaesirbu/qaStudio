import { test, after, before } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import {
  mobileConfig,
  mobileRequest,
  preparationView,
  finalMobileState,
} from "../server/mobile-domain";
import { mobileEnvironment } from "../server/mobile-process";
import { registeredApps, checkAltTester } from "../server/mobile-devices";
import { runMobileBridge } from "../server/mobile-engine";
import {
  mobileTick,
  monitorMobileJobs,
  recoverMobileJobs,
} from "../server/mobile-service";
import { db, query } from "../server/db";
const root = resolve(".local/mobile-test-" + randomUUID());
const config = mobileConfig.parse({ localPath: root });
const project = "MOBILE-TEST-" + randomUUID();
before(async () => {
  await mkdir(resolve(root, "JM3Autotests"), { recursive: true });
  await query(
    "INSERT INTO memberships(user_id,project,role) VALUES('owner',$1,'lead')",
    [project],
  );
});
after(async () => {
  await query(
    "DELETE FROM mobile_events WHERE job_id IN (SELECT id FROM mobile_jobs WHERE project=$1)",
    [project],
  );
  await query("DELETE FROM mobile_jobs WHERE project=$1", [project]);
  await query("DELETE FROM memberships WHERE user_id='owner' AND project=$1", [
    project,
  ]);
  await rm(root, { recursive: true, force: true });
  await db.end();
});
test("mobile preparation requires explicit review and rejects command-like configuration", () => {
  assert.throws(() =>
    mobileRequest.parse({ action: "prepare", requestKey: randomUUID() }),
  );
  assert.throws(() =>
    mobileConfig.parse({ localPath: root, remote: "origin; touch nope" }),
  );
  assert.throws(() =>
    mobileConfig.parse({ localPath: root, iosHost: "$(hostname)" }),
  );
  assert.equal(
    mobileRequest.parse({ action: "devices", requestKey: randomUUID() })
      .reviewed,
    false,
  );
});
test("mobile environment excludes application/provider secrets and forces Remote content", () => {
  const env = mobileEnvironment({
    DATABASE_URL: "private",
    OPENAI_API_KEY: "private",
    NODE_OPTIONS: "--require malicious",
    JM3_AUTOMATION_CONTENT_MODE: "Baked",
    JM3_AUTOMATION_IOS_ALTTESTER_SERVER_HOST: "192.0.2.10",
  });
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.NODE_OPTIONS, undefined);
  assert.equal(env.JM3_AUTOMATION_CONTENT_MODE, "Remote");
  assert.equal(env.JM3_AUTOMATION_IOS_ALTTESTER_SERVER_HOST, "192.0.2.10");
});
const artifact = {
  path: "/fixture.apk",
  contentMode: "Remote",
  buildToken: randomUUID(),
  version: "1.2.3",
  versionCode: 3,
};
test("mobile readiness preserves independent releases and refuses unsigned or Legacy artifacts", () => {
  const view = preparationView({
    id: "prep-one",
    status: "failed",
    failure: "secret=hidden",
    platforms: { android: { status: "ready" }, ios: { status: "failed" } },
    artifacts: {
      android: artifact,
      ios: { ...artifact, path: "/fixture.app" },
    },
    gates: [],
  });
  assert.equal(view.platforms.android.state, "ready");
  assert.equal(view.platforms.android.publicationVerified, true);
  assert.equal(view.platforms.ios.signingVerified, false);
  assert(!JSON.stringify(view).includes("hidden"));
  assert.equal(
    preparationView({
      id: "prep-two",
      status: "ready",
      artifacts: { android: { ...artifact, contentMode: "Baked" } },
    }).platforms.android.publicationVerified,
    false,
  );
  assert.equal(finalMobileState("prepare", { state: "ready" }, 1), "blocked");
  assert.equal(finalMobileState("devices", { ok: false }, 0), "blocked");
});
test("AltTester checks use exact registrations and clean only their own sequential read-only sessions", async () => {
  const calls: string[][] = [];
  const sessions: string[] = [];
  const cfg = { ...config, androidAppId: "android-app", iosAppId: "ios-app" };
  const run = async (_p: string, args: string[]) => {
    calls.push(args);
    if (args[0] === "apps")
      return {
        exitCode: 0,
        stderr: "",
        stdout: JSON.stringify({
          success: true,
          apps: [
            { app_id: "android-app", platform: "Android" },
            { app_id: "ios-app", platform: "iOS" },
          ],
        }),
      };
    if (args[0] === "connect")
      sessions.push(args[args.indexOf("--session") + 1]);
    return {
      exitCode: 0,
      stderr: "",
      stdout: JSON.stringify({ success: true, scene: "Menu" }),
    };
  };
  const result = await checkAltTester(cfg, root, {}, run);
  assert.equal(result.ok, true);
  assert.equal(new Set(sessions).size, 2);
  assert.deepEqual(
    calls.map((c) => c[0]),
    [
      "apps",
      "connect",
      "scene",
      "disconnect",
      "connect",
      "scene",
      "disconnect",
    ],
  );
  for (const call of calls.filter((c) => c[0] === "disconnect"))
    assert(sessions.includes(call[call.indexOf("--session") + 1]));
  assert(!calls.flat().includes("--all"));
  assert(!calls.flat().includes("--load"));
  assert.throws(() =>
    registeredApps({ success: true, apps: [{ name: "missing-id" }] }),
  );
});
test("failed AltTester cleanup cannot be reported as a verified connection", async () => {
  const run = async (_p: string, args: string[]) => ({
    exitCode: 0,
    stderr: "",
    stdout: JSON.stringify(
      args[0] === "apps"
        ? { success: true, apps: [{ id: "android", platform: "Android" }] }
        : { success: args[0] !== "disconnect" },
    ),
  });
  const result = await checkAltTester(
    { ...config, androidAppId: "android" },
    root,
    {},
    run,
  );
  assert.equal(result.probes.android.ok, false);
  assert.equal(result.probes.android.cleanedUp, false);
  assert.equal(result.ok, false);
});
test("native bridge streams durable identity and platform releases; raw stdout is not a report", async () => {
  const bridge = resolve(root, "fixture-bridge.mjs");
  await writeFile(
    bridge,
    `import {writeSync} from 'node:fs'; for await(const _ of process.stdin){}; console.log('raw-private-log'); for(const [type,data] of [['identity',{id:'prep-test'}],['snapshot',{platforms:{android:{state:'ready'},ios:{state:'building'}}}],['result',{state:'ready'}]]) writeSync(3,JSON.stringify({protocol:'qa-jm3-v1',type,data})+'\\n');`,
  );
  const events: any[] = [];
  let pid = 0;
  const result = await runMobileBridge(
    { config, action: "prepare", branch: "candidate" },
    new AbortController().signal,
    async (e) => {
      events.push(e);
    },
    async (p) => {
      pid = p;
    },
    bridge,
  );
  assert(pid > 0);
  assert.equal(result.exitCode, 0);
  assert.equal(result.result.state, "ready");
  assert.deepEqual(
    events.map((e) => e.type),
    ["identity", "snapshot", "result"],
  );
  assert(!JSON.stringify(events).includes("raw-private"));
});
test("native bridge cancellation waits for cooperative cleanup and never returns ready", async () => {
  const bridge = resolve(root, "cancellable-bridge.mjs");
  await writeFile(
    bridge,
    `import {writeSync} from 'node:fs'; process.on('SIGTERM',()=>process.exit(2));for await(const _ of process.stdin){};writeSync(3,JSON.stringify({protocol:'qa-jm3-v1',type:'identity',data:{id:'prep-cancel'}})+'\\n');setInterval(()=>{},1000);`,
  );
  const abort = new AbortController();
  await assert.rejects(
    runMobileBridge(
      { config, action: "prepare", branch: "candidate" },
      abort.signal,
      async () => {
        abort.abort();
      },
      async () => {},
      bridge,
    ),
    /cancelled/,
  );
});
test("mobile worker preserves a ready peer and checkpoint when the other build fails, and resumes the same preparation", async () => {
  const id = randomUUID();
  await query(
    "INSERT INTO mobile_jobs(id,user_id,project,request_key,config,request,action,branch) VALUES($1,'owner',$2,$3,$4,'{}','prepare','qa-studio/test')",
    [id, project, randomUUID(), JSON.stringify(config)],
  );
  let request: any;
  const dependencies = {
    verify: async (c: any) => c,
    run: async (r: any, _s: any, emit: any, pid: any) => {
      request = r;
      await pid(123);
      await emit({ type: "identity", data: { id: "prep-checkpoint" } });
      await emit({
        type: "snapshot",
        data: {
          state: "failed",
          platforms: {
            android: { state: "ready", artifact },
            ios: { state: "failed" },
          },
        },
      });
      await emit({ type: "error", data: { reason: "iOS signing failed" } });
      return { exitCode: 1, result: undefined };
    },
  };
  assert.equal(await mobileTick("build", dependencies), true);
  const [job] = await query("SELECT * FROM mobile_jobs WHERE id=$1", [id]);
  assert.equal(job.state, "blocked");
  assert.equal(job.preparation_id, "prep-checkpoint");
  assert.equal(job.report.platforms.android.state, "ready");
  assert.equal(
    (
      await query(
        "SELECT * FROM mobile_events WHERE job_id=$1 AND kind='platform_ready'",
        [id],
      )
    ).length,
    1,
  );
  await query(
    "UPDATE mobile_jobs SET state='queued',action='resume' WHERE id=$1",
    [id],
  );
  await mobileTick("build", dependencies);
  assert.equal(request.preparationId, "prep-checkpoint");
});
test("mobile monitoring is persisted at 300 seconds and stale work is interrupted without replay", async () => {
  const id = randomUUID();
  await query(
    "INSERT INTO mobile_jobs(id,user_id,project,request_key,config,request,action,branch,state,next_monitor_at) VALUES($1,'owner',$2,$3,'{}','{}','prepare','test','running',now()-interval '1 second')",
    [id, project, randomUUID()],
  );
  assert.equal(await monitorMobileJobs(), 1);
  assert.equal(await monitorMobileJobs(), 0);
  const [interval] = await query(
    "SELECT extract(epoch from(next_monitor_at-last_monitor_at))::int AS seconds FROM mobile_jobs WHERE id=$1",
    [id],
  );
  assert.equal(interval.seconds, 300);
  await query(
    "UPDATE mobile_jobs SET updated_at=now()-interval '1 minute' WHERE id=$1",
    [id],
  );
  await recoverMobileJobs();
  assert.equal(
    (await query("SELECT state FROM mobile_jobs WHERE id=$1", [id]))[0].state,
    "interrupted",
  );
});

test("mobile access is rechecked after repository verification before launching any build", async () => {
  const id = randomUUID();
  await query(
    "INSERT INTO mobile_jobs(id,user_id,project,request_key,config,request,action,branch) VALUES($1,'owner',$2,$3,$4,'{}','prepare','test-revocation')",
    [id, project, randomUUID(), JSON.stringify(config)],
  );
  let launched = false;
  try {
    await mobileTick("build", {
      verify: async (c: any) => {
        await query(
          "UPDATE memberships SET role='tester' WHERE user_id='owner' AND project=$1",
          [project],
        );
        return c;
      },
      run: async () => {
        launched = true;
        return { exitCode: 0, result: { state: "ready" } };
      },
    });
    assert.equal(launched, false);
    assert.equal(
      (await query("SELECT state FROM mobile_jobs WHERE id=$1", [id]))[0].state,
      "blocked",
    );
  } finally {
    await query(
      "UPDATE memberships SET role='lead' WHERE user_id='owner' AND project=$1",
      [project],
    );
  }
});
