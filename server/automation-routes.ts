import { repositoryPath } from "./automation-git";
import { isMember } from "./team-policy";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { query } from "./db";
import {
  automationInput,
  beginValidation,
  validationArtifactParts,
  requirePassed,
  requireCurrentSource,
  verifiedEvidence,
  canonical,
} from "./automation-contract";
import {
  initializeRepository,
  githubRemote,
  git,
  automationRoot,
} from "./automation-git";
export async function loadAutomationSource(
  user: string,
  project: string,
  executionId: string,
) {
  const [e] = await query(
    "SELECT * FROM browser_executions WHERE id=$1 AND user_id=$2 AND project=$3",
    [executionId, user, project],
  );
  if (!e) throw Error("Execution not found.");
  const [c] = await query(
    "SELECT * FROM cases WHERE id=$1 AND user_id=$2 AND project=$3",
    [e.case_id, user, project],
  );
  const [a] = await query(
    "SELECT * FROM attempts WHERE case_id=$1 ORDER BY created_at DESC,id DESC LIMIT 1",
    [e.case_id],
  );
  const [last] = await query(
    "SELECT id FROM browser_executions WHERE case_id=$1 AND (jsonb_array_length(results)>0 OR state IN ('queued','running','completed','interrupted')) ORDER BY created_at DESC,id DESC LIMIT 1",
    [e.case_id],
  );
  if (last?.id !== e.id)
    throw Error(
      "Use the latest verified execution; a newer attempt invalidated this selection.",
    );
  if (c && (c.analysis_origin || e.snapshot?.source_revision != null)) {
    const [source] = await query(
      "SELECT id,revision FROM sources WHERE id=$1 AND user_id=$2 AND project=$3",
      [c.source_id, user, project],
    );
    requireCurrentSource(c, e, source);
  }
  const plan = requirePassed(c, e, a),
    evidence = await verifiedEvidence(e);
  return { execution: e, plan, evidence };
}
export function automationRoutes(
  app: any,
  membership: (req: any, project: string) => Promise<unknown>,
) {
  const fail = (statusCode: number, message: string): never => {
    throw Object.assign(Error(message), { statusCode });
  };
  async function owner(req: any, project: string) {
    await membership(req, project);
    if (req.actor.id !== "owner" && !isMember(req.actor.id))
      fail(
        403,
        "Automation repository access currently requires the local owner.",
      );
  }
  async function job(req: any) {
    const [r] = await query(
      "SELECT * FROM automation_jobs WHERE id=$1 AND user_id=$2",
      [z.string().uuid().parse(req.params.id), req.actor.id],
    );
    if (!r) fail(404, "Automation job not found");
    await owner(req, r.project);
    return r;
  }
  app.get("/api/projects/:project/automation-repository", async (req: any) => {
    await owner(req, req.params.project);
    return (
      (
        await query(
          "SELECT * FROM automation_repositories WHERE user_id=$1 AND project=$2",
          [req.actor.id, req.params.project],
        )
      )[0] || null
    );
  });
  app.post("/api/projects/:project/automation-repository", async (req: any) => {
    await owner(req, req.params.project);
    const b = z
      .object({
        localPath: z.string().min(1).max(1000),
        baseBranch: z
          .string()
          .regex(/^[A-Za-z0-9][A-Za-z0-9_/-]*$/)
          .default("main"),
        remoteUrl: z.string().max(500).default(""),
      })
      .strict()
      .parse(req.body);
    if (isMember(req.actor.id)) {
      b.localPath = repositoryPath(req.actor.id, req.params.project);
      b.baseBranch = "main";
      b.remoteUrl = "";
    }
    let remote: string | null = null;
    if (b.remoteUrl) {
      try {
        remote = githubRemote(b.remoteUrl);
      } catch (e: any) {
        fail(400, e.message);
      }
    }
    let path;
    try {
      path = await initializeRepository(
        req.actor.id,
        req.params.project,
        AbortSignal.timeout(180000),
        b.localPath,
      );
      await git(
        path,
        ["rev-parse", "refs/heads/" + b.baseBranch],
        AbortSignal.timeout(10000),
      );
    } catch {
      fail(
        409,
        "Select an empty directory or a compatible QA Studio automation repository and an existing base branch. Existing project frameworks require their native adapter.",
      );
    }
    const [r] = await query(
      "INSERT INTO automation_repositories(user_id,project,local_path,base_branch,remote_url) VALUES($1,$2,$3,$4,$5) ON CONFLICT(user_id,project) DO UPDATE SET local_path=$3,base_branch=$4,remote_url=$5 RETURNING *",
      [req.actor.id, req.params.project, path, b.baseBranch, remote],
    );
    return r;
  });
  app.get("/api/projects/:project/automations", async (req: any) => {
    await owner(req, req.params.project);
    return query(
      "SELECT * FROM automation_jobs WHERE user_id=$1 AND project=$2 ORDER BY created_at DESC LIMIT 50",
      [req.actor.id, req.params.project],
    );
  });
  app.post(
    "/api/projects/:project/automations",
    async (req: any, reply: any) => {
      await owner(req, req.params.project);
      const b = automationInput.parse(req.body);
      const [old] = await query(
        "SELECT * FROM automation_jobs WHERE user_id=$1 AND request_key=$2",
        [req.actor.id, b.requestKey],
      );
      if (old) {
        if (
          old.project !== req.params.project ||
          old.execution_id !== b.executionId ||
          old.category !== b.category
        )
          fail(409, "Request key already used.");
        return old;
      }
      const [repo] = await query(
        "SELECT * FROM automation_repositories WHERE user_id=$1 AND project=$2",
        [req.actor.id, req.params.project],
      );
      if (!repo) fail(409, "Configure the automation repository first.");
      let source;
      try {
        source = await loadAutomationSource(
          req.actor.id,
          req.params.project,
          b.executionId,
        );
      } catch (e: any) {
        fail(409, e.message);
      }
      const [r] = await query(
        "INSERT INTO automation_jobs(id,user_id,project,execution_id,case_id,category,request_key,snapshot,repository) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING *",
        [
          randomUUID(),
          req.actor.id,
          req.params.project,
          b.executionId,
          source!.execution.case_id,
          b.category,
          b.requestKey,
          JSON.stringify(source),
          JSON.stringify(repo),
        ],
      );
      if (!r) fail(409, "Duplicate concurrent request. Reload history.");
      return reply.code(201).send(r);
    },
  );
  app.get("/api/automations/:id", job);
  app.get(
    "/api/automations/:id/validation/:phase",
    async (req: any, reply: any) => {
      const r = await job(req),
        phase = z
          .enum(["independent", "repeat-parallel"])
          .parse(req.params.phase);
      const selectedRun = z.string().uuid().optional().parse(req.query.run);
      const record = selectedRun
        ? [r.validation, ...(r.validation?.history ?? [])].find(
            (v) => v?.runId === selectedRun,
          )
        : req.query.legacy === "true"
          ? (r.validation?.history ?? []).find((v: any) => !v.runId)
          : r.validation;
      if (!record) fail(404, "Validation run is not available.");
      let data;
      try {
        data = await readFile(
          resolve(
            automationRoot(),
            "artifacts",
            r.id,
            ...validationArtifactParts(record),
            phase + ".json",
          ),
          "utf8",
        );
      } catch {
        fail(404, "Validation report is not available.");
      }
      return reply.type("application/json").send(data);
    },
  );
  app.post("/api/automations/:id/validate", async (req: any) => {
    const r = await job(req);
    z.object({ reviewed: z.literal(true), isolatedData: z.literal(true) })
      .strict()
      .parse(req.body);
    try {
      await loadAutomationSource(r.user_id, r.project, r.execution_id);
    } catch (e: any) {
      fail(409, e.message);
    }
    const [updated] = await query(
      "UPDATE automation_jobs SET state='queued_validate',reason=NULL,validation=$2,updated_at=now() WHERE id=$1 AND (state IN ('ready','validated') OR (state IN ('committed','blocked') AND commit_sha IS NOT NULL AND branch_url IS NULL)) RETURNING *",
      [
        r.id,
        JSON.stringify(
          beginValidation(r.validation, r.commit_sha, req.actor.id),
        ),
      ],
    );
    if (!updated)
      fail(
        409,
        "Generated files must be ready, validated, or a retained local commit for review.",
      );
    await query(
      "INSERT INTO audit(user_id,action,subject) VALUES($1,'automation.validation.approved',$2)",
      [req.actor.id, r.id],
    );
    return updated;
  });
  app.post("/api/automations/:id/commit", async (req: any) => {
    const r = await job(req);
    z.object({ reviewed: z.literal(true) })
      .strict()
      .parse(req.body);
    const [updated] = await query(
      "UPDATE automation_jobs SET state='queued_commit',updated_at=now() WHERE id=$1 AND state='validated' RETURNING *",
      [r.id],
    );
    if (!updated)
      fail(409, "Successful validation is required before committing.");
    return updated;
  });
  app.post("/api/automations/:id/push", async (req: any) => {
    if (isMember(req.actor.id))
      fail(403, "Remote publication requires the local owner.");
    const r = await job(req);
    z.object({ publicationReviewed: z.literal(true) })
      .strict()
      .parse(req.body);
    if (!r.repository.remote_url)
      fail(409, "This job has no configured GitHub remote.");
    const [updated] = await query(
      "UPDATE automation_jobs SET state='queued_push',updated_at=now() WHERE id=$1 AND state='committed' RETURNING *",
      [r.id],
    );
    if (!updated) fail(409, "A verified local commit is required before push.");
    return updated;
  });
  app.post("/api/automations/:id/cancel", async (req: any) => {
    const r = await job(req);
    const rows = await query(
      "UPDATE automation_jobs SET state='cancelled',reason='Cancelled by tester; local worktree retained.',updated_at=now() WHERE id=$1 AND state IN ('queued','generating','ready','queued_validate','validating','validated','queued_commit','queued_push') RETURNING id",
      [r.id],
    );
    if (!rows.length && ["committing", "pushing"].includes(r.state))
      fail(
        409,
        "Git operation already started; wait for readback before another action.",
      );
    return { cancelled: !!rows.length };
  });
}
