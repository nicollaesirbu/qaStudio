import { jobAllowed } from "./team-link";
import {
  queueNativeAnalysis,
  nativeAnalysisTick,
  recoverNativeAnalyses,
  stopNativeAnalysis,
} from "./native-analysis";
import { randomUUID } from "node:crypto";
import { db, query } from "./db";
import { runMobileBridge, verifyMobileRepository } from "./mobile-engine";
import { importNativeEvidence } from "./native-evidence";
import { failedFixtureSelection, nativeAggregate } from "./native-domain";
import { safeMessage } from "./mobile-domain";
const controllers = new Set<AbortController>();
export const stopNative = () => {
  for (const c of controllers) c.abort();
};
export async function recoverNativeRuns() {
  const rows = await query(
    "UPDATE native_runs SET state='interrupted',reason='Worker heartbeat expired. No execution was replayed. Review device state and framework leases before a new run.',next_monitor_at=NULL,updated_at=now() WHERE state IN ('running','cancelling') AND updated_at<now()-interval '30 seconds' RETURNING id",
  );
  for (const r of rows)
    await query(
      "UPDATE native_attempts SET state='interrupted',finished_at=now() WHERE run_id=$1 AND state='running'",
      [r.id],
    );
  return rows;
}
export async function monitorNativeRuns() {
  const rows = await query(
    "UPDATE native_runs SET last_monitor_at=now(),next_monitor_at=now()+interval '5 minutes' WHERE state='running' AND next_monitor_at<=now() RETURNING *",
  );
  for (const r of rows)
    await query(
      "INSERT INTO native_events(run_id,kind,body) VALUES($1,'monitor',$2)",
      [
        r.id,
        {
          platform: r.platform,
          state: r.state,
          summary: r.summary,
          workerResponsive:
            Date.now() - new Date(r.updated_at).getTime() < 30000,
        },
      ],
    );
  return rows.length;
}
export async function nativeTick(
  platform: "Android" | "IOS",
  deps = {
    run: runMobileBridge,
    verify: verifyMobileRepository,
    importEvidence: importNativeEvidence,
  },
) {
  const c = await db.connect();
  let run: any, attempt: any;
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock($1)", [
      platform === "Android" ? 431007 : 431008,
    ]);
    if (
      (
        await c.query(
          "SELECT 1 FROM native_runs WHERE platform=$1 AND state IN ('running','cancelling') LIMIT 1",
          [platform],
        )
      ).rowCount
    ) {
      await c.query("COMMIT");
      return false;
    }
    run = (
      await c.query(
        "SELECT * FROM native_runs WHERE platform=$1 AND state='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1",
        [platform],
      )
    ).rows[0];
    if (run) {
      attempt = (
        await c.query(
          "SELECT * FROM native_attempts WHERE run_id=$1 AND state='queued' ORDER BY ordinal LIMIT 1 FOR UPDATE",
          [run.id],
        )
      ).rows[0];
      if (!attempt) throw Error("Queued native attempt missing.");
      await c.query(
        "UPDATE native_runs SET state='running',updated_at=now(),next_monitor_at=now()+interval '5 minutes' WHERE id=$1",
        [run.id],
      );
      await c.query(
        "UPDATE native_attempts SET state='running',started_at=now() WHERE id=$1",
        [attempt.id],
      );
    }
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
  if (!run) return false;
  const controller = new AbortController();
  controllers.add(controller);
  const allowed = async () =>
    (await jobAllowed(run, "mobile")) &&
    !!(
      await query(
        "SELECT 1 FROM users u JOIN memberships m ON m.user_id=u.id JOIN native_runs r ON r.user_id=u.id WHERE u.active AND u.id=$1 AND m.project=$2 AND m.role='lead' AND r.id=$3 AND r.state='running'",
        [run.user_id, run.project, run.id],
      )
    ).length;
  let pulsing = false,
    bridgeError = "",
    report: any;
  const pulse = setInterval(async () => {
    if (pulsing) return;
    pulsing = true;
    try {
      if (!(await allowed())) controller.abort();
      else
        await query("UPDATE native_runs SET updated_at=now() WHERE id=$1", [
          run.id,
        ]);
    } catch {
      controller.abort();
    } finally {
      pulsing = false;
    }
  }, 1000);
  try {
    if (!(await allowed()))
      throw Error("Native run cancelled or access revoked.");
    await deps.verify(run.config);
    if (!(await allowed()))
      throw Error("Native run cancelled or access revoked.");
    const bridgeOutcome = await deps.run(
      {
        config: run.config,
        action: "execute",
        branch: "",
        preparationId: run.preparation_id,
        execution: {
          attemptId: attempt.id,
          platform,
          deviceId: run.request.deviceId,
          candidateSha: run.candidate_sha,
          buildToken: run.build.buildToken,
          fixtures: attempt.selection.fixtures || [],
          expected: attempt.selection.expected || [],
        },
      },
      controller.signal,
      async (e) => {
        if (e.type === "result") {
          report = e.data;
          const { directory, evidence: raw, ...publicReport } = report;
          // Persist observed results before copying media; disk/import failure must not erase a failure.
          await query(
            "UPDATE native_attempts SET results=$2,report=$3 WHERE id=$1",
            [
              attempt.id,
              JSON.stringify(report.results || []),
              JSON.stringify(publicReport),
            ],
          );
          const evidence = await deps.importEvidence(
            run.id,
            attempt.id,
            report.directory,
            report.evidence || [],
          );
          await query("UPDATE native_attempts SET evidence=$2 WHERE id=$1", [
            attempt.id,
            JSON.stringify(evidence),
          ]);
        }
        if (e.type === "error") bridgeError = safeMessage(e.data.reason);
      },
      async (pid) => {
        await query("UPDATE native_runs SET bridge_pid=$2 WHERE id=$1", [
          run.id,
          pid,
        ]);
      },
    );
    if (controller.signal.aborted || !(await allowed()))
      throw Error("Native run cancelled or access revoked.");
    if (bridgeOutcome.exitCode !== 0)
      throw Error(
        bridgeError || "Native bridge exited before a clean completion.",
      );
    if (!report || bridgeError || report.problems?.length)
      throw Error(
        bridgeError ||
          report?.problems?.join(" ") ||
          "Native runner produced no validated report.",
      );
    await query(
      "UPDATE native_attempts SET state='completed',finished_at=now() WHERE id=$1",
      [attempt.id],
    );
    const attempts = await query(
      "SELECT * FROM native_attempts WHERE run_id=$1 ORDER BY ordinal",
      [run.id],
    );
    const aggregate = nativeAggregate(attempts);
    const automatic =
      attempt.kind !== "manual" &&
      attempts.filter((a) => a.kind === "automatic").length <
        run.request.reruns &&
      aggregate.summary.failed > 0;
    let selection: any;
    if (automatic) selection = failedFixtureSelection(attempts);
    const tx = await db.connect();
    try {
      await tx.query("BEGIN");
      const current = (
        await tx.query("SELECT state FROM native_runs WHERE id=$1 FOR UPDATE", [
          run.id,
        ])
      ).rows[0];
      if (current.state !== "running")
        throw Error("Native run interrupted before finalization.");
      if (automatic)
        await tx.query(
          "INSERT INTO native_attempts(id,run_id,ordinal,kind,selection) VALUES($1,$2,$3,'automatic',$4)",
          [randomUUID(), run.id, attempts.length + 1, selection],
        );
      await tx.query(
        "UPDATE native_runs SET state=$2,summary=$3,verdict=$4,bridge_pid=NULL,next_monitor_at=NULL,updated_at=now() WHERE id=$1",
        [
          run.id,
          automatic ? "queued" : "completed",
          aggregate.summary,
          aggregate.verdict,
        ],
      );
      await tx.query(
        "INSERT INTO native_events(run_id,kind,body) VALUES($1,'attempt_finished',$2)",
        [
          run.id,
          {
            attempt: attempt.ordinal,
            summary: aggregate.summary,
            automaticRerun: automatic,
          },
        ],
      );
      if (!automatic)
        await queueNativeAnalysis(
          tx,
          {
            ...run,
            state: "completed",
            summary: aggregate.summary,
            verdict: aggregate.verdict,
            reason: null,
          },
          attempts,
          "automatic",
        );
      await tx.query("COMMIT");
    } catch (e) {
      await tx.query("ROLLBACK");
      throw e;
    } finally {
      tx.release();
    }
  } catch (e) {
    const [current] = await query("SELECT state FROM native_runs WHERE id=$1", [
      run.id,
    ]);
    const state =
      controller.signal.aborted || current?.state === "cancelling"
        ? "cancelled"
        : current?.state === "interrupted"
          ? "interrupted"
          : "blocked";
    await query(
      "UPDATE native_attempts SET state=$2,finished_at=now() WHERE id=$1",
      [attempt.id, state],
    );
    const attempts = await query(
      "SELECT results FROM native_attempts WHERE run_id=$1 ORDER BY ordinal",
      [run.id],
    );
    const aggregate = nativeAggregate(attempts);
    await query(
      "UPDATE native_runs SET state=$2,reason=$3,summary=$4,verdict=$5,bridge_pid=NULL,next_monitor_at=NULL,updated_at=now() WHERE id=$1",
      [
        run.id,
        state,
        safeMessage(e),
        aggregate.summary,
        aggregate.summary.failed ? "Failed" : "Blocked",
      ],
    );
    if (state === "blocked") {
      const tx = await db.connect();
      try {
        await tx.query("BEGIN");
        const current = (
          await tx.query("SELECT * FROM native_runs WHERE id=$1 FOR UPDATE", [
            run.id,
          ])
        ).rows[0];
        const all = (
          await tx.query(
            "SELECT * FROM native_attempts WHERE run_id=$1 ORDER BY ordinal",
            [run.id],
          )
        ).rows;
        await queueNativeAnalysis(tx, current, all, "automatic");
        await tx.query("COMMIT");
      } catch {
        await tx.query("ROLLBACK");
      } finally {
        tx.release();
      }
    }
  } finally {
    clearInterval(pulse);
    controllers.delete(controller);
  }
  return true;
}
if (process.argv[1]?.endsWith("native-service.ts")) {
  const active = {
    Android: false,
    IOS: false,
    monitor: false,
    analysis: false,
  };
  const timers = (["Android", "IOS"] as const).map((p) =>
    setInterval(async () => {
      if (active[p]) return;
      active[p] = true;
      try {
        await recoverNativeRuns();
        await nativeTick(p);
      } catch {
        console.error(
          "Native execution service failed; inspect persisted status.",
        );
      } finally {
        active[p] = false;
      }
    }, 1000),
  );
  const analysis = setInterval(async () => {
    if (active.analysis) return;
    active.analysis = true;
    try {
      await recoverNativeAnalyses();
      await nativeAnalysisTick();
    } catch {
      console.error(
        "Native analysis service failed; inspect persisted status.",
      );
    } finally {
      active.analysis = false;
    }
  }, 1000);
  const monitor = setInterval(async () => {
    if (active.monitor) return;
    active.monitor = true;
    try {
      await monitorNativeRuns();
    } catch {
      console.error("Native monitoring failed.");
    } finally {
      active.monitor = false;
    }
  }, 15000);
  for (const signal of ["SIGTERM", "SIGINT"])
    process.on(signal, () => {
      timers.forEach(clearInterval);
      clearInterval(monitor);
      clearInterval(analysis);
      stopNativeAnalysis();
      stopNative();
      const wait = setInterval(async () => {
        if (!Object.values(active).some(Boolean)) {
          clearInterval(wait);
          await db.end();
          process.exit(0);
        }
      }, 100);
    });
  console.log("QA Studio native regression service started");
}
