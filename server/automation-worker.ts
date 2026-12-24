import { jobAllowed } from "./team-link";
import { runConfigured } from "./ai-settings";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { query, db } from "./db";
import { codexStatus } from "./codex";
import { loadAutomationSource } from "./automation-routes";
import {
  canonical,
  digest,
  recommendationSchema,
  recommendationPrompt,
} from "./automation-contract";
import { generateCase, verifyReport } from "./automation-generator";
import {
  appRoot,
  automationRoot,
  createWorktree,
  writeFiles,
  worktreePath,
  verifyGenerated,
  verifyScaffold,
  command,
  commitGenerated,
  pushGenerated,
  git,
} from "./automation-git";
import { savedBrowserAuth } from "./browser-auth";
let controller: AbortController | undefined;
export const stopAutomation = () => controller?.abort();
export async function validateGenerated(job: any, signal: AbortSignal) {
  const path = worktreePath(job.id);
  await verifyScaffold(path);
  await verifyGenerated(path, job.files, signal);
  if (
    (await git(path, ["rev-parse", "HEAD"], signal)) !== job.base_commit ||
    (await git(path, ["branch", "--show-current"], signal)) !== job.branch
  )
    throw Error("Automation branch moved.");
  await command(
    process.execPath,
    [
      resolve(appRoot, "node_modules/typescript/bin/tsc"),
      "--noEmit",
      "--project",
      resolve(path, "tsconfig.json"),
    ],
    path,
    signal,
  );
  const artifacts = resolve(automationRoot(), "artifacts", job.id);
  await mkdir(artifacts, { recursive: true, mode: 0o700 });
  const state = await savedBrowserAuth(
    job.user_id,
    job.project,
    job.snapshot.execution.target,
  );
  const checks = [];
  for (const [label, workers, repetitions] of [
    ["independent", 1, 1],
    ["repeat-parallel", 2, 2],
  ] as const) {
    const reportPath = resolve(artifacts, label + ".json");
    let exited = true;
    try {
      await command(
        process.execPath,
        [
          resolve(appRoot, "node_modules/@playwright/test/cli.js"),
          "test",
          "--workers=" + workers,
          "--repeat-each=" + repetitions,
        ],
        path,
        signal,
        {
          QA_TARGET_URL: job.snapshot.execution.target,
          QA_SPEC: job.manifest.specPath.replace(/^tests\//, ""),
          QA_REPORT_FILE: reportPath,
          QA_OUTPUT_DIR: resolve(artifacts, label),
          ...(state ? { QA_AUTH_STATE: state } : {}),
          EXECUTOR_BROWSER_CHANNEL:
            process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
        },
      );
    } catch {
      exited = false;
    }
    let report;
    try {
      report = JSON.parse(await readFile(reportPath, "utf8"));
    } catch {
      throw Error("Validation produced no complete report.");
    }
    if (!exited)
      throw Error(
        "Generated tests failed or were interrupted. No commit was made.",
      );
    checks.push({ name: label, ...verifyReport(report, repetitions) });
  }
  await verifyGenerated(path, job.files, signal);
  return {
    status: "Passed",
    checks,
    filesHash: digest(canonical(job.files)),
    validatedAt: new Date().toISOString(),
  };
}
export async function automationTick() {
  const conn = await db.connect();
  let job: any;
  try {
    await conn.query("BEGIN");
    await conn.query("SELECT pg_advisory_xact_lock(431003)");
    await conn.query(
      "UPDATE automation_jobs SET state='interrupted',reason='Worker interrupted. Inspect the retained branch and any remote effects before resubmitting.',updated_at=now() WHERE state IN ('generating','validating','committing','pushing') AND updated_at<now()-interval '30 seconds'",
    );
    if (
      (
        await conn.query(
          "SELECT 1 FROM automation_jobs WHERE state IN ('generating','validating','committing','pushing') LIMIT 1",
        )
      ).rowCount
    ) {
      await conn.query("COMMIT");
      return false;
    }
    job = (
      await conn.query(
        "SELECT * FROM automation_jobs WHERE state IN ('queued','queued_validate','queued_commit','queued_push') ORDER BY updated_at FOR UPDATE SKIP LOCKED LIMIT 1",
      )
    ).rows[0];
    if (!job) {
      await conn.query("COMMIT");
      return false;
    }
    job.active = (
      {
        queued: "generating",
        queued_validate: "validating",
        queued_commit: "committing",
        queued_push: "pushing",
      } as any
    )[job.state];
    await conn.query(
      "UPDATE automation_jobs SET state=$2,updated_at=now() WHERE id=$1",
      [job.id, job.active],
    );
    await conn.query("COMMIT");
  } catch (e) {
    await conn.query("ROLLBACK");
    throw e;
  } finally {
    conn.release();
  }
  const abort = new AbortController();
  controller = abort;
  const allowed = async () =>
    (await jobAllowed(job, "automate")) &&
    !!(
      await query(
        "SELECT 1 FROM users u JOIN memberships m ON m.user_id=u.id WHERE u.active AND u.id=$1 AND m.project=$2",
        [job.user_id, job.project],
      )
    ).length;
  const heartbeat = setInterval(async () => {
    try {
      const [r] = await query("SELECT state FROM automation_jobs WHERE id=$1", [
        job.id,
      ]);
      if (r.state !== job.active || !(await allowed())) abort.abort();
      else
        await query("UPDATE automation_jobs SET updated_at=now() WHERE id=$1", [
          job.id,
        ]);
    } catch {
      abort.abort();
    }
  }, 1000);
  const deadline = setTimeout(() => abort.abort(), 10 * 60 * 1000);
  async function finish(state: string, fields: Record<string, unknown>) {
    if (abort.signal.aborted || !(await allowed()))
      throw Error("Operation cancelled or access revoked.");
    const currentSource = await loadAutomationSource(
      job.user_id,
      job.project,
      job.execution_id,
    );
    if (
      canonical(currentSource.plan) !== canonical(job.snapshot.plan) ||
      canonical(currentSource.evidence) !== canonical(job.snapshot.evidence)
    )
      throw Error(
        "Evidence changed during automation; review the retained branch before continuing.",
      );
    const keys = Object.keys(fields);
    await query(
      `UPDATE automation_jobs SET state=$2,updated_at=now()${keys.map((k, i) => "," + k + "=$" + (i + 4)).join("")} WHERE id=$1 AND state=$3`,
      [job.id, state, job.active, ...Object.values(fields)],
    );
  }
  try {
    if (!(await allowed())) throw Error("Project authorization unavailable.");
    const source = await loadAutomationSource(
      job.user_id,
      job.project,
      job.execution_id,
    );
    if (
      canonical(source.plan) !== canonical(job.snapshot.plan) ||
      canonical(source.evidence) !== canonical(job.snapshot.evidence)
    )
      throw Error("Passed evidence changed. Create a new automation job.");
    if (job.state === "queued") {
      if (!(await codexStatus(job.user_id)).available)
        throw Error("No AI provider is connected.");
      const answer = await runConfigured(
        job.user_id,
        recommendationPrompt(source.execution),
        abort.signal,
        "automation",
      );
      await query(
        "UPDATE automation_jobs SET ai_configuration=$2 WHERE id=$1",
        [job.id, answer.configuration ?? null],
      );
      let recommendation;
      try {
        recommendation = recommendationSchema.parse(JSON.parse(answer.text));
      } catch {
        throw Error("AI recommendation was invalid. No tests generated.");
      }
      const repo = job.repository;
      if (!repo) throw Error("Repository configuration is missing.");
      const tree = await createWorktree(
        repo.local_path,
        job.id,
        abort.signal,
        repo.base_branch,
      );
      const generated = generateCase(
        source.execution,
        source.plan,
        job.category,
        source.evidence,
      );
      await writeFiles(tree.path, generated.files);
      await finish("ready", {
        recommendation: JSON.stringify(recommendation),
        files: JSON.stringify(generated.files),
        manifest: JSON.stringify({
          specPath: generated.specPath,
          provenance: generated.provenance,
          filesHash: digest(canonical(generated.files)),
        }),
        branch: tree.branch,
        base_commit: tree.base,
      });
    } else if (job.state === "queued_validate") {
      const validation = await validateGenerated(job, abort.signal);
      await finish("validated", { validation: JSON.stringify(validation) });
    } else if (job.state === "queued_commit") {
      if (
        job.validation?.status !== "Passed" ||
        job.validation.filesHash !== digest(canonical(job.files))
      )
        throw Error("The current generated files have not passed validation.");
      await verifyScaffold(worktreePath(job.id));
      const commit = await commitGenerated(
        worktreePath(job.id),
        job.branch,
        job.base_commit,
        job.files,
        abort.signal,
      );
      await finish("committed", { commit_sha: commit });
    } else {
      if (job.validation?.status !== "Passed" || !job.commit_sha)
        throw Error("Validated commit required.");
      await verifyScaffold(worktreePath(job.id));
      await verifyGenerated(worktreePath(job.id), job.files, abort.signal);
      const url = await pushGenerated(
        worktreePath(job.id),
        job.branch,
        job.commit_sha,
        job.repository.remote_url,
        abort.signal,
      );
      await finish("pushed", {
        branch_url: url,
        remote_url: job.repository.remote_url,
      });
    }
  } catch (e) {
    const reason =
      e instanceof Error ? e.message : "Automation operation failed.";
    // Tool stderr and model reasoning are never returned to the UI.
    await query(
      "UPDATE automation_jobs SET state='blocked',reason=$2,updated_at=now() WHERE id=$1 AND state=$3",
      [
        job.id,
        reason.startsWith("ENOENT") || reason.startsWith("Unexpected")
          ? "Required local evidence or generated files are unavailable."
          : reason.slice(0, 400),
        job.active,
      ],
    );
  } finally {
    clearInterval(heartbeat);
    clearTimeout(deadline);
    controller = undefined;
  }
  return true;
}
