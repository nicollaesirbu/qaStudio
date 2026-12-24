import { jobAllowed } from "./team-link";
import { runConfigured } from "./ai-settings";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import type { PoolClient } from "pg";
import { db, query } from "./db";
import { codexStatus, runCodex } from "./codex";
import {
  analysisDirectory,
  buildNativeAnalysisInput,
  hasNativeFailures,
  nativeAnalysisPrompt,
  validateNativeAnalysis,
} from "./native-analysis-input";
export const analysisTerminal = [
  "completed",
  "blocked",
  "cancelled",
  "interrupted",
];
export async function queueNativeAnalysis(
  c: PoolClient,
  run: any,
  attempts: any[],
  trigger: "automatic" | "manual",
  requestKey?: string,
) {
  if (!analysisTerminal.includes(run.state) || !hasNativeFailures(attempts))
    return null;
  const revision = attempts.at(-1).ordinal,
    key = requestKey || attempts.at(-1).id;
  const previous = (
    await c.query(
      "SELECT * FROM native_analyses WHERE run_id=$1 AND (request_key=$2 OR state IN ('queued','running')) ORDER BY (request_key=$2) DESC,created_at DESC LIMIT 1",
      [run.id, key],
    )
  ).rows[0];
  if (previous) return previous;
  const source = {
    run: {
      id: run.id,
      user_id: run.user_id,
      project: run.project,
      platform: run.platform,
      state: run.state,
      verdict: run.verdict,
      reason: run.reason,
      candidate_sha: run.candidate_sha,
      build: run.build,
    },
    attempts: attempts.map((a) => ({
      id: a.id,
      ordinal: a.ordinal,
      state: a.state,
      results: a.results,
      report: { problems: a.report?.problems || [] },
      evidence: a.evidence,
    })),
  };
  return (
    await c.query(
      "INSERT INTO native_analyses(id,run_id,request_key,trigger,revision,source) VALUES($1,$2,$3,$4,$5,$6) RETURNING *",
      [randomUUID(), run.id, key, trigger, revision, source],
    )
  ).rows[0];
}
const controllers = new Set<AbortController>();
export const stopNativeAnalysis = () => {
  for (const c of controllers) c.abort();
};
export async function recoverNativeAnalyses() {
  return query(
    "UPDATE native_analyses SET state='interrupted',reason='Analysis worker heartbeat expired. No AI request was replayed; retry explicitly.',finished_at=now(),updated_at=now() WHERE state='running' AND updated_at<now()-interval '30 seconds' RETURNING id",
  );
}
export async function nativeAnalysisTick(deps?: {
  status: typeof codexStatus;
  run: typeof runCodex;
}) {
  const c = await db.connect();
  let job: any;
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(431009)");
    if (
      (
        await c.query(
          "SELECT 1 FROM native_analyses WHERE state='running' LIMIT 1",
        )
      ).rowCount
    ) {
      await c.query("COMMIT");
      return false;
    }
    job = (
      await c.query(
        "SELECT * FROM native_analyses WHERE state='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1",
      )
    ).rows[0];
    if (job)
      await c.query(
        "UPDATE native_analyses SET state='running',updated_at=now() WHERE id=$1",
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
  let pulseBusy = false;
  const allowed = async () =>
    (await jobAllowed(
      { ...job.source.run, created_at: job.created_at },
      "mobile",
    )) &&
    !!(
      await query(
        "SELECT 1 FROM native_analyses a JOIN native_runs r ON r.id=a.run_id JOIN users u ON u.id=r.user_id JOIN memberships m ON m.user_id=u.id AND m.project=r.project WHERE a.id=$1 AND a.state='running' AND u.active AND u.id=$3 AND m.role='lead' AND r.state=ANY($2) AND a.revision=(SELECT max(ordinal) FROM native_attempts WHERE run_id=r.id)",
        [job.id, analysisTerminal, job.source.run.user_id],
      )
    ).length;
  const pulse = setInterval(async () => {
    if (pulseBusy) return;
    pulseBusy = true;
    try {
      if (!(await allowed())) controller.abort();
      else
        await query(
          "UPDATE native_analyses SET updated_at=now() WHERE id=$1 AND state='running'",
          [job.id],
        );
    } catch {
      controller.abort();
    } finally {
      pulseBusy = false;
    }
  }, 1000);
  const finish = async (state: string, reason: string | null) =>
    query(
      "UPDATE native_analyses SET state=$2,reason=$3,finished_at=now(),updated_at=now() WHERE id=$1 AND state='running'",
      [job.id, state, reason],
    );
  try {
    if (!(await allowed()))
      throw Error("Analysis no longer authorized or current.");
    const status = await (deps?.status ?? codexStatus)(job.source.run.user_id);
    if (!(await allowed()))
      throw Error("Analysis no longer authorized or current.");
    if (!status.available) {
      await finish(
        "unavailable",
        "The selected AI provider is unavailable. No fallback or automatic retry was made.",
      );
      return true;
    }
    const { input, imagePaths } = await buildNativeAnalysisInput(
      job.source,
      job.id,
    );
    if ("provider" in status)
      input.provider =
        status.provider === "claude"
          ? "Claude API (personal)"
          : "Codex (personal)";
    await query(
      "UPDATE native_analyses SET input=$2 WHERE id=$1 AND state='running'",
      [job.id, JSON.stringify(input)],
    );
    if (!input.tests.length)
      throw Error(
        "No supported affected test observations fit the analysis budget.",
      );
    if (!(await allowed()))
      throw Error("Analysis no longer authorized or current.");
    const answer = deps
      ? await deps.run(
          nativeAnalysisPrompt(input),
          controller.signal,
          undefined,
          imagePaths,
        )
      : await runConfigured(
          job.source.run.user_id,
          nativeAnalysisPrompt(input),
          controller.signal,
          "failure",
          imagePaths,
        );
    await query("UPDATE native_analyses SET ai_configuration=$2 WHERE id=$1", [
      job.id,
      answer.configuration ?? null,
    ]);
    const result = validateNativeAnalysis(answer.text, input);
    if (controller.signal.aborted || !(await allowed()))
      throw Error("Analysis cancelled, access revoked or execution changed.");
    // The run lock serializes final publication with a newly requested rerun.
    const tx = await db.connect();
    try {
      await tx.query("BEGIN");
      await tx.query("SELECT id FROM native_runs WHERE id=$1 FOR UPDATE", [
        job.run_id,
      ]);
      if (!(await allowed()))
        throw Error("Execution changed before analysis completed.");
      const saved = await tx.query(
        "UPDATE native_analyses SET state='completed',result=$2,usage=$3,finished_at=now(),updated_at=now() WHERE id=$1 AND state='running' RETURNING id",
        [job.id, result, answer.usage],
      );
      if (saved.rowCount)
        await tx.query(
          "INSERT INTO native_events(run_id,kind,body) VALUES($1,'analysis_completed',$2)",
          [
            job.run_id,
            {
              analysisId: job.id,
              revision: job.revision,
              trigger: job.trigger,
            },
          ],
        );
      await tx.query("COMMIT");
    } catch (e) {
      await tx.query("ROLLBACK");
      throw e;
    } finally {
      tx.release();
    }
  } catch {
    // Raw provider output, stderr and parse details are never persisted as a public error.
    await finish(
      controller.signal.aborted ? "interrupted" : "failed",
      "Analysis did not complete or validate. Test outcomes are unchanged. Check Codex access, evidence availability and execution revision before retrying.",
    );
  } finally {
    clearInterval(pulse);
    controllers.delete(controller);
    await rm(analysisDirectory(job.id), { recursive: true, force: true }).catch(
      () => {},
    );
  }
  return true;
}
