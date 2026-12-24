import { repositoryPath } from "./automation-git";
import { headlessTarget } from "./headless-target";
import { isMember } from "./team-policy";
import { randomUUID } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { resolve, isAbsolute } from "node:path";
import { z } from "zod";
import { query } from "./db";
import {
  regressionConfig,
  regressionInput,
  aggregateRegression,
  failedSelection,
} from "./regression-domain";
import { targetURL } from "./execution-plan";
import { canonical } from "./automation-contract";
import { verifyScaffold, git } from "./automation-git";
import { regressionRoot } from "./regression-engine";
export function regressionRoutes(
  app: any,
  lead: (req: any, project: string) => Promise<unknown>,
) {
  const fail = (statusCode: number, message: string): never => {
    throw Object.assign(Error(message), { statusCode });
  };
  const owner = (req: any) => {
    if (req.actor.id !== "owner" && !isMember(req.actor.id))
      fail(
        403,
        "Running local regression currently requires the Mac owner connection.",
      );
  };
  const owned = async (req: any) => {
    const [r] = await query(
      "SELECT * FROM regression_runs WHERE id=$1 AND user_id=$2",
      [z.string().uuid().parse(req.params.id), req.actor.id],
    );
    if (!r) fail(404, "Regression not found");
    await lead(req, r.project);
    return r;
  };
  app.get("/api/projects/:project/regression-config", async (req: any) => {
    await lead(req, req.params.project);
    return (
      (
        await query(
          "SELECT config FROM regression_configs WHERE user_id=$1 AND project=$2",
          [req.actor.id, req.params.project],
        )
      )[0]?.config || null
    );
  });
  app.post("/api/projects/:project/regression-config", async (req: any) => {
    await lead(req, req.params.project);
    owner(req);
    const config = regressionConfig.parse(req.body);
    if (isMember(req.actor.id)) {
      config.localPath = repositoryPath(req.actor.id, req.params.project);

      config.mergeBranch = "";
    }
    if (!isAbsolute(config.localPath))
      fail(400, "Select an absolute repository path.");
    try {
      config.localPath = await realpath(config.localPath);
      await verifyScaffold(config.localPath);
      if (
        (await git(
          config.localPath,
          ["rev-parse", "--show-toplevel"],
          AbortSignal.timeout(10000),
        )) !== config.localPath
      )
        throw Error("Root required");
      for (const branch of [config.baseBranch, config.mergeBranch].filter(
        Boolean,
      ))
        await git(
          config.localPath,
          ["rev-parse", "refs/heads/" + branch],
          AbortSignal.timeout(10000),
        );
    } catch {
      fail(
        409,
        "Select a compatible managed Playwright repository and existing local branches. Native repositories need their adapter.",
      );
    }
    await query(
      "INSERT INTO regression_configs(user_id,project,config) VALUES($1,$2,$3) ON CONFLICT(user_id,project) DO UPDATE SET config=$3",
      [req.actor.id, req.params.project, JSON.stringify(config)],
    );
    return config;
  });
  app.get("/api/projects/:project/regressions", async (req: any) => {
    await lead(req, req.params.project);
    return query(
      "SELECT * FROM regression_runs WHERE user_id=$1 AND project=$2 ORDER BY created_at DESC LIMIT 50",
      [req.actor.id, req.params.project],
    );
  });
  app.post(
    "/api/projects/:project/regressions",
    async (req: any, reply: any) => {
      await lead(req, req.params.project);
      owner(req);
      const input = regressionInput.parse(req.body);
      try {
        input.target = targetURL(input.target);
      } catch (e: any) {
        fail(400, e.message);
      }
      if (
        isMember(req.actor.id) &&
        input.target !== headlessTarget(req.params.project)
      )
        fail(403, "Use the configured project target.");
      const [previous] = await query(
        "SELECT * FROM regression_runs WHERE user_id=$1 AND request_key=$2",
        [req.actor.id, input.requestKey],
      );
      if (previous) {
        if (
          previous.project !== req.params.project ||
          canonical(previous.request) !== canonical(input)
        )
          fail(409, "Request key is already used for another regression.");
        return previous;
      }
      const [saved] = await query(
        "SELECT config FROM regression_configs WHERE user_id=$1 AND project=$2",
        [req.actor.id, req.params.project],
      );
      if (!saved) fail(409, "Configure the regression repository first.");
      const [run] = await query(
        "INSERT INTO regression_runs(id,user_id,project,request_key,config,request) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING *",
        [
          randomUUID(),
          req.actor.id,
          req.params.project,
          input.requestKey,
          JSON.stringify(saved.config),
          JSON.stringify(input),
        ],
      );
      if (!run)
        fail(409, "Concurrent duplicate request. Reload regression history.");
      await query(
        "INSERT INTO regression_events(run_id,kind,body) VALUES($1,'requested',$2)",
        [run.id, { environment: input.environment, build: input.build }],
      );
      return reply.code(201).send(run);
    },
  );
  app.get("/api/regressions/:id", async (req: any) => {
    const run = await owned(req),
      attempts = await query(
        "SELECT * FROM regression_attempts WHERE run_id=$1 ORDER BY ordinal",
        [run.id],
      );
    const aggregate = aggregateRegression(
      run.inventory,
      attempts,
      ["completed", "blocked", "interrupted", "cancelled"].includes(run.state),
    );
    return {
      ...run,
      ...aggregate,
      verdict: run.verdict || aggregate.verdict,
      attempts,
      events: await query(
        "SELECT * FROM regression_events WHERE run_id=$1 ORDER BY id DESC LIMIT 100",
        [run.id],
      ),
    };
  });
  app.post("/api/regressions/:id/rerun", async (req: any) => {
    const run = await owned(req);
    owner(req);
    z.object({ reviewed: z.literal(true) })
      .strict()
      .parse(req.body);
    const attempts = await query(
      "SELECT results FROM regression_attempts WHERE run_id=$1 ORDER BY ordinal",
      [run.id],
    );
    if (!failedSelection(run.inventory, attempts).length)
      fail(409, "There are no Failed tests to rerun.");
    const [r] = await query(
      "UPDATE regression_runs SET state='queued_rerun',reason=NULL,analysis_state='pending',analysis=NULL,updated_at=now() WHERE id=$1 AND state='completed' RETURNING *",
      [run.id],
    );
    if (!r) fail(409, "Wait for the current regression workflow to finish.");
    return r;
  });
  app.post("/api/regressions/:id/analyze", async (req: any) => {
    const run = await owned(req);
    owner(req);
    const [r] = await query(
      "UPDATE regression_runs SET state='queued_analysis',analysis_state='pending',analysis=NULL,updated_at=now() WHERE id=$1 AND state='completed' RETURNING *",
      [run.id],
    );
    if (!r) fail(409, "Analysis is available after regression completion.");
    return r;
  });
  app.post("/api/regressions/:id/cancel", async (req: any) => {
    const run = await owned(req);
    owner(req);
    const rows = await query(
      "UPDATE regression_runs SET state=CASE WHEN state IN ('queued','queued_rerun','queued_analysis') THEN 'cancelled' ELSE 'cancelling' END,analysis_state=CASE WHEN state IN ('queued','queued_rerun','queued_analysis') THEN 'not_run' ELSE analysis_state END,reason='Cancelled by QA lead',next_monitor_at=NULL,updated_at=now() WHERE id=$1 AND state IN ('queued','preparing','running','rerunning','analyzing','queued_rerun','queued_analysis') RETURNING id",
      [run.id],
    );
    return { cancelled: !!rows.length };
  });
  app.get("/api/regressions/:id/report", async (req: any, reply: any) => {
    const run = await owned(req),
      attempts = await query(
        "SELECT * FROM regression_attempts WHERE run_id=$1 ORDER BY ordinal",
        [run.id],
      );
    const results = aggregateRegression(
      run.inventory,
      attempts,
      ["completed", "blocked", "interrupted", "cancelled"].includes(run.state),
    );
    return reply
      .header(
        "Content-Disposition",
        'attachment; filename="regression-' + run.id + '.json"',
      )
      .send({
        ...run,
        results: { ...results, verdict: run.verdict || results.verdict },
        attempts,
      });
  });
  app.get(
    "/api/regressions/:id/attempts/:ordinal",
    async (req: any, reply: any) => {
      const run = await owned(req),
        ordinal = z.coerce
          .number()
          .int()
          .positive()
          .max(10000)
          .parse(req.params.ordinal);
      let report;
      try {
        report = await readFile(
          resolve(
            regressionRoot(),
            "artifacts",
            run.id,
            "attempt-" + ordinal + ".json",
          ),
          "utf8",
        );
      } catch {
        fail(404, "Attempt report not available.");
      }
      return reply.type("application/json").send(report);
    },
  );
}
