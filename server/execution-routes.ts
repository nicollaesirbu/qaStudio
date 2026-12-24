import { headlessTarget } from "./headless-target";
import { isMember } from "./team-policy";
import { executionTables, workbook } from "./execution-report";
import {
  loginBrowser,
  saveBrowserAuth,
  clearBrowserAuth,
  closeLoginBrowsers,
} from "./browser-auth";
import { randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { query, db } from "./db";
import { executionInput, targetURL, validatePlan } from "./execution-plan";
import { evidenceRoot } from "./browser-executor";
export function executionRoutes(
  app: any,
  membership: (req: any, project: string) => Promise<unknown>,
) {
  const fail = (statusCode: number, message: string): never => {
    throw Object.assign(Error(message), { statusCode });
  };
  app.addHook("onClose", closeLoginBrowsers);
  app.post(
    "/api/projects/:project/browser-session/:action",
    async (req: any) => {
      await membership(req, req.params.project);
      if (req.actor.id !== "owner")
        fail(403, "Only the Mac owner can configure browser sessions.");
      const action = z.enum(["open", "save", "clear"]).parse(req.params.action);
      const b = z.object({ target: z.string().url() }).strict().parse(req.body);
      let target;
      try {
        target = targetURL(b.target);
      } catch (e: any) {
        fail(400, e.message);
      }
      try {
        await {
          open: loginBrowser,
          save: saveBrowserAuth,
          clear: clearBrowserAuth,
        }[action](req.actor.id, req.params.project, target!);
      } catch {
        fail(
          409,
          "Browser session operation failed. Check the login window and target URL.",
        );
      }
      return { ok: true };
    },
  );
  const owned = async (req: any) => {
    const [r] = await query(
      "SELECT * FROM browser_executions WHERE id=$1 AND user_id=$2",
      [z.string().uuid().parse(req.params.id), req.actor.id],
    );
    if (!r) fail(404, "Execution not found");
    await membership(req, r.project);
    return r;
  };
  app.get("/api/projects/:project/executions", async (req: any) => {
    await membership(req, req.params.project);
    return query(
      "SELECT * FROM browser_executions WHERE user_id=$1 AND project=$2 ORDER BY created_at DESC LIMIT 50",
      [req.actor.id, req.params.project],
    );
  });
  app.post(
    "/api/projects/:project/executions",
    async (req: any, reply: any) => {
      await membership(req, req.params.project);
      if (req.actor.id !== "owner" && !isMember(req.actor.id))
        fail(
          403,
          "Browser execution currently requires the local owner connection.",
        );
      const b = executionInput.parse(req.body);
      let target;
      try {
        target = targetURL(b.target);
      } catch (e: any) {
        fail(400, e.message);
      }
      if (
        isMember(req.actor.id) &&
        target !== headlessTarget(req.params.project)
      )
        fail(403, "Use the configured project target.");
      const [previous] = await query(
        "SELECT * FROM browser_executions WHERE user_id=$1 AND request_key=$2",
        [req.actor.id, b.requestKey],
      );
      if (previous) {
        if (
          previous.project !== req.params.project ||
          previous.case_id !== b.caseId ||
          previous.snapshot.revision !== b.revision ||
          previous.target !== target ||
          previous.build !== b.build ||
          previous.environment !== b.environment
        )
          fail(409, "Request key already used.");
        return previous;
      }
      const [c] = await query(
        "SELECT c.*,s.revision AS source_revision FROM cases c JOIN sources s ON s.id=c.source_id AND s.user_id=c.user_id AND s.project=c.project WHERE c.id=$1 AND c.user_id=$2 AND c.project=$3",
        [b.caseId, req.actor.id, req.params.project],
      );
      if (!c) fail(404, "Case not found");
      if (c.revision !== b.revision)
        fail(409, "Case changed. Reload before preparing.");
      const [r] = await query(
        "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,request_key) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING *",
        [
          randomUUID(),
          req.actor.id,
          c.project,
          c.id,
          JSON.stringify(c),
          target,
          b.environment,
          b.build,
          b.requestKey,
        ],
      );
      if (!r)
        fail(409, "Concurrent duplicate request. Reload execution history.");
      return reply.code(201).send(r);
    },
  );
  app.get("/api/executions/:id", owned);
  app.post("/api/executions/:id/start", async (req: any) => {
    const r = await owned(req);
    const b = z
      .object({ plan: z.unknown(), reviewed: z.literal(true) })
      .strict()
      .parse(req.body);
    let plan;
    try {
      plan = validatePlan(b.plan, r.snapshot.steps, r.target);
    } catch (e: any) {
      fail(400, e.message);
    }
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const {
        rows: [current],
      } = await c.query("SELECT * FROM cases WHERE id=$1 FOR UPDATE", [
        r.case_id,
      ]);
      if (current.functional_hash !== r.snapshot.functional_hash)
        fail(409, "Functional case changed. Prepare a new execution.");
      const {
        rows: [updated],
      } = await c.query(
        "UPDATE browser_executions SET plan=$2,state='queued',updated_at=now() WHERE id=$1 AND state='ready' RETURNING *",
        [r.id, JSON.stringify(plan)],
      );
      if (!updated) fail(409, "Execution is not ready for review.");
      await c.query(
        "INSERT INTO audit(user_id,action,subject) VALUES($1,'execution.plan.approved',$2)",
        [req.actor.id, r.id],
      );
      await c.query("COMMIT");
      return updated;
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  });
  app.post("/api/executions/:id/cancel", async (req: any) => {
    const r = await owned(req);
    const rows = await query(
      "UPDATE browser_executions SET state='cancelled',verdict=CASE WHEN results @> '[{\"status\":\"Failed\"}]'::jsonb THEN 'Failed' ELSE 'Blocked' END,reason='Cancelled by tester',updated_at=now() WHERE id=$1 AND state IN ('queued_plan','planning','ready','queued','running') RETURNING id",
      [r.id],
    );
    return { cancelled: !!rows.length };
  });
  app.get(
    "/api/executions/:id/evidence/:file",
    async (req: any, reply: any) => {
      const r = await owned(req),
        file = z
          .string()
          .regex(/^step-[1-9]\d*\.(png|json)$/)
          .parse(req.params.file);
      if (!r.results.some((s: any) => s.evidence?.includes(file)))
        fail(404, "Evidence not found");
      const path = resolve(evidenceRoot(), r.id, file);
      if (!existsSync(path)) fail(404, "Evidence file unavailable");
      return reply
        .header("Content-Disposition", 'inline; filename="' + file + '"')
        .type(file.endsWith(".png") ? "image/png" : "application/json")
        .send(createReadStream(path));
    },
  );
  app.get(
    "/api/executions/:id/run-report/:format",
    async (req: any, reply: any) => {
      const r = await owned(req);
      const format = z.enum(["xlsx", "json"]).parse(req.params.format);
      const message = r.snapshot.chatMessage;
      if (!message) fail(404, "No story execution.");
      const runs = await query(
        "SELECT * FROM browser_executions WHERE user_id=$1 AND project=$2 AND snapshot->>'source_id'=$3 AND snapshot->>'chatMessage'=$4 ORDER BY created_at,id",
        [r.user_id, r.project, r.snapshot.source_id, String(message)],
      );
      if (!runs.length || runs.some((x) => !x.verdict))
        fail(409, "Wait for execution to finish.");
      const tables = executionTables(runs, runs[0].snapshot.excludedCases);
      const name = (
        "QA_Test_Execution_" +
        r.snapshot.source_id +
        "_" +
        message
      ).replace(/[^A-Za-z0-9_-]/g, "_");
      if (format === "json")
        return reply
          .header(
            "Content-Disposition",
            'attachment; filename="' + name + '.json"',
          )
          .send(tables);
      let file;
      try {
        file = await workbook(tables);
      } catch {
        fail(
          503,
          "Workbook unavailable. Check the local Codex spreadsheet runtime or download JSON.",
        );
      }
      return reply
        .header(
          "Content-Disposition",
          'attachment; filename="' + name + '.xlsx"',
        )
        .type(
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        .send(file);
    },
  );
  app.get("/api/executions/:id/report", async (req: any, reply: any) => {
    const r = await owned(req);
    return reply
      .header(
        "Content-Disposition",
        'attachment; filename="execution-' + r.id + '.json"',
      )
      .send({
        id: r.id,
        state: r.state,
        verdict: r.verdict,
        reason: r.reason,
        environment: r.environment,
        build: r.build,
        target: r.target,
        case: r.snapshot,
        plan: r.plan,
        steps: r.results,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
        automationLocators:
          r.verdict === "Passed"
            ? r.results.flatMap((s: any) =>
                [...s.actions, ...s.assertions].filter((a: any) => a.locator),
              )
            : [],
      });
  });
}
