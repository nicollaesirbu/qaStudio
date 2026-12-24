import { startFlowReplayBridge } from "./automation-flow-replay";
import { usesFlowReplay } from "./automation-replay-contract";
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
  validationArtifactParts,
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
import { claimAutomationJob } from "./automation-queue";
export { claimAutomationJob };
const controllers = new Set<AbortController>();
export const stopAutomation = () => {
  for (const c of controllers) c.abort();
};
export async function validateGenerated(job: any, signal: AbortSignal) {
  const path = worktreePath(job.id);
  await verifyScaffold(path);
  await verifyGenerated(path, job.files, signal);
  if (
    (await git(path, ["rev-parse", "HEAD"], signal)) !==
      (job.commit_sha || job.base_commit) ||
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
  const artifacts = resolve(
    automationRoot(),
    "artifacts",
    job.id,
    ...validationArtifactParts(job.validation),
  );
  await mkdir(artifacts, { recursive: true, mode: 0o700 });
  const flowReplay = usesFlowReplay(job.snapshot.execution);
  const state = flowReplay
    ? undefined
    : await savedBrowserAuth(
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
    const bridge = flowReplay
      ? await startFlowReplayBridge(
          job.snapshot.execution,
          signal,
          resolve(artifacts, label + "-inventory"),
          repetitions,
          undefined,
          job.manifest.provenance?.stepContractVersion === 1,
        )
      : undefined;
    let exited = true;
    let cleanup:
      { attempts: number; cleanup: string; identities: string[] } | undefined;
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
          ...bridge?.env,
          QA_TARGET_URL: job.snapshot.execution.target,
          QA_SPEC: job.manifest.specPath.replace(/^tests\//, ""),
          QA_REPORT_FILE: reportPath,
          QA_OUTPUT_DIR: resolve(artifacts, label),
          ...(state ? { QA_AUTH_STATE: state } : {}),
          EXECUTOR_BROWSER_CHANNEL:
            process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
        },
        bridge ? 600000 : 180000,
      );
    } catch {
      exited = false;
    } finally {
      if (bridge) cleanup = await bridge.finish();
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
    checks.push({
      name: label,
      ...verifyReport(report, repetitions),
      ...(cleanup ? { ownership: cleanup } : {}),
    });
  }
  const identities = checks.flatMap((c) => c.ownership?.identities ?? []);
  if (new Set(identities).size !== identities.length)
    throw Error("Independent and repeated validation reused owned resources.");
  await verifyGenerated(path, job.files, signal);
  return {
    runId: job.validation?.runId,
    reviewedAt: job.validation?.reviewedAt,
    reviewedBy: job.validation?.reviewedBy,
    commitSha: job.commit_sha ?? null,
    history: job.validation?.history ?? [],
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
    job = await claimAutomationJob(conn);
    await conn.query("COMMIT");
    if (!job) return false;
  } catch (e) {
    await conn.query("ROLLBACK");
    throw e;
  } finally {
    conn.release();
  }
  const abort = new AbortController();
  controllers.add(abort);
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
  const deadline = setTimeout(() => abort.abort(), 25 * 60 * 1000);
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
      await finish(job.commit_sha ? "committed" : "validated", {
        validation: JSON.stringify(validation),
      });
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
      "UPDATE automation_jobs SET state='blocked',reason=$2,validation=CASE WHEN $3='validating' THEN jsonb_set(COALESCE(validation,'{}'::jsonb),'{status}','\"Failed\"'::jsonb) ELSE validation END,updated_at=now() WHERE id=$1 AND state=$3",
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
    controllers.delete(abort);
  }
  return true;
}
