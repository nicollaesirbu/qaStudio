import { jobAllowed } from "./team-link";
import { db, query } from "./db";
import { finalMobileState, preparationId, safeMessage } from "./mobile-domain";
import { runMobileBridge, verifyMobileRepository } from "./mobile-engine";
const controllers = new Set<AbortController>();
export const stopMobile = () => {
  for (const controller of controllers) controller.abort();
};
export async function recoverMobileJobs() {
  return query(
    "UPDATE mobile_jobs SET state='interrupted',reason='Worker heartbeat expired. No operation was replayed. Review the preparation checkpoint and framework leases before resuming.',next_monitor_at=NULL,updated_at=now() WHERE state IN ('running','cancelling') AND updated_at<now()-interval '30 seconds' RETURNING id",
  );
}
export async function monitorMobileJobs() {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const { rows } = await c.query(
      "SELECT * FROM mobile_jobs WHERE state='running' AND next_monitor_at<=now() FOR UPDATE SKIP LOCKED",
    );
    for (const row of rows) {
      await c.query(
        "INSERT INTO mobile_events(job_id,kind,body) VALUES($1,'monitor',$2)",
        [
          row.id,
          {
            state: row.report?.state || row.state,
            platforms: row.report?.platforms || null,
            workerResponsive:
              Date.now() - new Date(row.updated_at).getTime() < 30000,
          },
        ],
      );
      await c.query(
        "UPDATE mobile_jobs SET last_monitor_at=now(),next_monitor_at=now()+interval '5 minutes' WHERE id=$1",
        [row.id],
      );
    }
    await c.query("COMMIT");
    return rows.length;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export async function mobileTick(
  lane: "build" | "check" = "build",
  dependencies = { run: runMobileBridge, verify: verifyMobileRepository },
) {
  const c = await db.connect();
  let job: any;
  const build = lane === "build";
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock($1)", [
      build ? 431005 : 431006,
    ]);
    if (
      (
        await c.query(
          "SELECT 1 FROM mobile_jobs WHERE state IN ('running','cancelling') AND (action IN ('prepare','resume'))=$1 LIMIT 1",
          [build],
        )
      ).rowCount
    ) {
      await c.query("COMMIT");
      return false;
    }
    job = (
      await c.query(
        "SELECT * FROM mobile_jobs WHERE state='queued' AND (action IN ('prepare','resume'))=$1 ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT 1",
        [build],
      )
    ).rows[0];
    if (job)
      await c.query(
        "UPDATE mobile_jobs SET state='running',updated_at=now(),next_monitor_at=now()+interval '5 minutes' WHERE id=$1",
        [job.id],
      );
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
  if (!job) return false;
  const controller = new AbortController();
  controllers.add(controller);
  const allowed = async () =>
    (await jobAllowed(job, "mobile")) &&
    !!(
      await query(
        "SELECT 1 FROM users u JOIN memberships m ON m.user_id=u.id JOIN mobile_jobs j ON j.user_id=u.id WHERE u.active AND u.id=$1 AND m.project=$2 AND m.role='lead' AND j.id=$3 AND j.state='running'",
        [job.user_id, job.project, job.id],
      )
    ).length;
  let heartbeatBusy = false;
  const pulse = setInterval(async () => {
    if (heartbeatBusy) return;
    heartbeatBusy = true;
    try {
      if (!(await allowed())) controller.abort();
      else
        await query("UPDATE mobile_jobs SET updated_at=now() WHERE id=$1", [
          job.id,
        ]);
    } catch {
      controller.abort();
    } finally {
      heartbeatBusy = false;
    }
  }, 1000);
  const event = (kind: string, body: any) =>
    query("INSERT INTO mobile_events(job_id,kind,body) VALUES($1,$2,$3)", [
      job.id,
      kind,
      JSON.stringify(body),
    ]);
  try {
    if (!(await allowed()))
      throw Error("Mobile operation cancelled or lead access revoked.");
    await dependencies.verify(job.config);
    if (!(await allowed()))
      throw Error("Mobile operation cancelled or lead access revoked.");
    const outcome = await dependencies.run(
      {
        config: job.config,
        action: job.action,
        branch: job.branch,
        ...(job.preparation_id ? { preparationId: job.preparation_id } : {}),
      },
      controller.signal,
      async (e) => {
        if (e.type === "identity") {
          await query("UPDATE mobile_jobs SET preparation_id=$2 WHERE id=$1", [
            job.id,
            preparationId.parse(e.data.id),
          ]);
          await event("preparation_created", {
            id: e.data.id,
            branch: job.branch,
          });
        } else if (e.type === "snapshot" || e.type === "result") {
          await query("UPDATE mobile_jobs SET report=$2 WHERE id=$1", [
            job.id,
            JSON.stringify(e.data),
          ]);
          const ready = ["android", "ios"].filter(
            (p) => e.data.platforms?.[p]?.state === "ready",
          );
          const previous = job.ready || [];
          for (const platform of ready.filter((p) => !previous.includes(p)))
            await event("platform_ready", {
              platform,
              artifact: e.data.platforms[platform].artifact,
            });
          job.ready = ready;
        } else if (e.type === "error")
          await query("UPDATE mobile_jobs SET reason=$2 WHERE id=$1", [
            job.id,
            safeMessage(e.data.reason),
          ]);
      },
      async (pid) => {
        await query("UPDATE mobile_jobs SET bridge_pid=$2 WHERE id=$1", [
          job.id,
          pid,
        ]);
      },
    );
    if (controller.signal.aborted || !(await allowed()))
      throw Error("Mobile operation cancelled or lead access revoked.");
    const state = finalMobileState(
      job.action,
      outcome.result,
      outcome.exitCode,
    );
    await query(
      "UPDATE mobile_jobs SET state=$2,bridge_pid=NULL,next_monitor_at=NULL,updated_at=now() WHERE id=$1 AND state='running'",
      [job.id, state],
    );
    await event("finished", {
      state,
      exitCode: outcome.exitCode,
      deviceTestsExecuted: false,
    });
  } catch (e) {
    const [current] = await query("SELECT state FROM mobile_jobs WHERE id=$1", [
      job.id,
    ]);
    const cancelled =
      controller.signal.aborted || current?.state === "cancelling";
    await query(
      "UPDATE mobile_jobs SET state=$2,reason=$3,bridge_pid=NULL,next_monitor_at=NULL,updated_at=now() WHERE id=$1",
      [job.id, cancelled ? "cancelled" : "blocked", safeMessage(e)],
    );
    await event(cancelled ? "cancelled" : "blocked", {
      deviceTestsExecuted: false,
    });
  } finally {
    clearInterval(pulse);
    controllers.delete(controller);
  }
  return true;
}
if (process.argv[1]?.endsWith("mobile-service.ts")) {
  const active = { build: false, check: false, monitoring: false };
  const ticks = (["build", "check"] as const).map((lane) =>
    setInterval(async () => {
      if (active[lane]) return;
      active[lane] = true;
      try {
        await recoverMobileJobs();
        await mobileTick(lane);
      } catch {
        console.error(
          "Mobile service operation failed; inspect persisted status.",
        );
      } finally {
        active[lane] = false;
      }
    }, 1000),
  );
  const monitor = setInterval(async () => {
    if (active.monitoring) return;
    active.monitoring = true;
    try {
      await monitorMobileJobs();
    } catch {
      console.error("Mobile monitoring failed.");
    } finally {
      active.monitoring = false;
    }
  }, 15000);
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => {
      ticks.forEach(clearInterval);
      clearInterval(monitor);
      stopMobile();
      const wait = setInterval(async () => {
        if (!Object.values(active).some(Boolean)) {
          clearInterval(wait);
          await db.end();
          process.exit(0);
        }
      }, 100);
    });
  console.log("QA Studio mobile preparation service started");
}
