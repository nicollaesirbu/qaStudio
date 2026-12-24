import { isMember } from "./team-policy";
import { queueNativeAnalysis, analysisTerminal } from "./native-analysis";
import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { resolve } from "node:path";
import { z } from "zod";
import { db, query } from "./db";
import {
  nativeStart,
  nativeAggregate,
  failedFixtureSelection,
} from "./native-domain";
import { canonical } from "./automation-contract";
import { confinedFile, nativeEvidenceRoot } from "./native-evidence";
export function nativeRoutes(
  app: any,
  lead: (req: any, project: string) => Promise<unknown>,
) {
  const fail = (code: number, message: string): never => {
    throw Object.assign(Error(message), { statusCode: code });
  };
  const owner = (req: any) => {
    if (req.actor.id !== "owner" && !isMember(req.actor.id))
      fail(403, "Native execution requires the Mac owner's connection.");
  };
  const owned = async (req: any) => {
    const [run] = await query(
      "SELECT * FROM native_runs WHERE id=$1 AND user_id=$2",
      [z.string().uuid().parse(req.params.id), req.actor.id],
    );
    if (!run) fail(404, "Native run not found.");
    await lead(req, run.project);
    return run;
  };
  const detail = async (run: any) => {
    const attempts = await query(
      "SELECT * FROM native_attempts WHERE run_id=$1 ORDER BY ordinal",
      [run.id],
    );
    let selection: any,
      selectionError = "";
    try {
      selection = failedFixtureSelection(attempts);
    } catch (e: any) {
      selectionError = e.message;
    }
    return {
      ...run,
      attempts,
      analyses: await query(
        "SELECT id,trigger,revision,state,input,result,usage,reason,ai_configuration,created_at,finished_at FROM native_analyses WHERE run_id=$1 ORDER BY created_at DESC LIMIT 20",
        [run.id],
      ),
      ...nativeAggregate(attempts),
      verdict: run.verdict,
      selection,
      selectionError,
      events: await query(
        "SELECT * FROM native_events WHERE run_id=$1 ORDER BY id DESC LIMIT 100",
        [run.id],
      ),
    };
  };
  app.get("/api/projects/:project/native-runs", async (req: any) => {
    await lead(req, req.params.project);
    return query(
      "SELECT * FROM native_runs WHERE user_id=$1 AND project=$2 ORDER BY created_at DESC LIMIT 50",
      [req.actor.id, req.params.project],
    );
  });
  app.post(
    "/api/projects/:project/native-runs",
    async (req: any, reply: any) => {
      await lead(req, req.params.project);
      owner(req);
      const request = nativeStart.parse(req.body);
      const [prior] = await query(
        "SELECT * FROM native_runs WHERE user_id=$1 AND request_key=$2",
        [req.actor.id, request.requestKey],
      );
      if (prior) {
        if (
          prior.project !== req.params.project ||
          canonical(prior.request) !== canonical(request)
        )
          fail(409, "Request key already used.");
        return prior;
      }
      const [prep] = await query(
        "SELECT * FROM mobile_jobs WHERE id=$1 AND user_id=$2 AND project=$3",
        [request.preparationJobId, req.actor.id, req.params.project],
      );
      if (
        isMember(req.actor.id) &&
        request.deviceId !==
          prep?.config?.[
            request.platform === "IOS" ? "iosDeviceId" : "androidDeviceId"
          ]
      )
        fail(403, "Only the device configured by the owner is available.");
      const p = prep?.report?.platforms?.[request.platform.toLowerCase()];
      if (
        !prep?.preparation_id ||
        p?.state !== "ready" ||
        !p.publicationVerified ||
        (request.platform === "IOS" && !p.signingVerified) ||
        !p.artifact?.buildToken ||
        !/^[a-f0-9]{40}$/.test(prep.report.candidateSha) ||
        !(
          prep.report.runtimeSettings?.platforms?.[
            request.platform.toLowerCase()
          ]?.ok ?? prep.report.runtimeSettings?.ok
        )
      )
        fail(
          409,
          "A verified prepared build and valid runtime settings are required.",
        );
      const id = randomUUID(),
        c = await db.connect();
      try {
        await c.query("BEGIN");
        const { rows } = await c.query(
          "INSERT INTO native_runs(id,user_id,project,request_key,preparation_job_id,preparation_id,config,request,platform,build,candidate_sha) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING *",
          [
            id,
            req.actor.id,
            req.params.project,
            request.requestKey,
            prep.id,
            prep.preparation_id,
            prep.config,
            request,
            request.platform,
            p.artifact,
            prep.report.candidateSha,
          ],
        );
        if (!rows.length)
          fail(409, "Concurrent duplicate request; reload runs.");
        await c.query(
          "INSERT INTO native_attempts(id,run_id,ordinal,kind) VALUES($1,$2,1,'initial')",
          [randomUUID(), id],
        );
        await c.query("COMMIT");
        return reply.code(201).send(rows[0]);
      } catch (e) {
        await c.query("ROLLBACK");
        throw e;
      } finally {
        c.release();
      }
    },
  );
  app.get("/api/native-runs/:id", async (req: any) => detail(await owned(req)));
  app.get("/api/native-runs/:id/report", async (req: any, reply: any) =>
    reply
      .header(
        "Content-Disposition",
        `attachment; filename="native-${z.string().uuid().parse(req.params.id)}.json"`,
      )
      .send(await detail(await owned(req))),
  );
  app.post("/api/native-runs/:id/rerun", async (req: any) => {
    const run = await owned(req);
    owner(req);
    z.object({ reviewed: z.literal(true), acceptReset: z.literal(true) })
      .strict()
      .parse(req.body);
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const current = (
        await c.query("SELECT * FROM native_runs WHERE id=$1 FOR UPDATE", [
          run.id,
        ])
      ).rows[0];
      if (current.state !== "completed")
        fail(409, "Only a completed, validated run can rerun Failed groups.");
      const attempts = (
        await c.query(
          "SELECT * FROM native_attempts WHERE run_id=$1 ORDER BY ordinal",
          [run.id],
        )
      ).rows;
      const selection = failedFixtureSelection(attempts);
      if (!selection.failures.length) fail(409, "No Failed tests remain.");
      await c.query(
        "INSERT INTO native_attempts(id,run_id,ordinal,kind,selection) VALUES($1,$2,$3,'manual',$4)",
        [randomUUID(), run.id, attempts.length + 1, selection],
      );
      await c.query(
        "UPDATE native_analyses SET state='superseded',reason='A newer execution was requested.',finished_at=now(),updated_at=now() WHERE run_id=$1 AND state IN ('queued','running')",
        [run.id],
      );
      await c.query(
        "UPDATE native_runs SET state='queued',reason=NULL,updated_at=now() WHERE id=$1",
        [run.id],
      );
      await c.query("COMMIT");
      return { queued: true };
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  });
  app.post("/api/native-runs/:id/analyze", async (req: any) => {
    const run = await owned(req);
    owner(req);
    const { requestKey } = z
      .object({ requestKey: z.string().uuid() })
      .strict()
      .parse(req.body);
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const current = (
        await c.query("SELECT * FROM native_runs WHERE id=$1 FOR UPDATE", [
          run.id,
        ])
      ).rows[0];
      if (!analysisTerminal.includes(current.state))
        fail(409, "Wait until execution and all reruns finish.");
      const attempts = (
        await c.query(
          "SELECT * FROM native_attempts WHERE run_id=$1 ORDER BY ordinal",
          [run.id],
        )
      ).rows;
      const analysis = await queueNativeAnalysis(
        c,
        current,
        attempts,
        "manual",
        requestKey,
      );
      if (!analysis)
        fail(409, "No observed Failed tests are available for analysis.");
      await c.query("COMMIT");
      return { id: analysis.id, state: analysis.state };
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  });
  app.post(
    "/api/native-runs/:id/analyses/:analysis/cancel",
    async (req: any) => {
      const run = await owned(req);
      owner(req);
      const id = z.string().uuid().parse(req.params.analysis);
      const rows = await query(
        "UPDATE native_analyses SET state='cancelled',reason='Cancelled by QA lead.',finished_at=now(),updated_at=now() WHERE id=$1 AND run_id=$2 AND state IN ('queued','running') RETURNING id",
        [id, run.id],
      );
      return { cancelled: !!rows.length };
    },
  );
  app.post("/api/native-runs/:id/cancel", async (req: any) => {
    const run = await owned(req);
    owner(req);
    const rows = await query(
      "UPDATE native_runs SET state=CASE WHEN state='queued' THEN 'cancelled' ELSE 'cancelling' END,updated_at=now() WHERE id=$1 AND state IN ('queued','running') RETURNING state",
      [run.id],
    );
    if (rows[0]?.state === "cancelled")
      await query(
        "UPDATE native_attempts SET state='cancelled',finished_at=now() WHERE run_id=$1 AND state='queued'",
        [run.id],
      );
    return { cancelled: !!rows.length };
  });
  app.get(
    "/api/native-runs/:id/evidence/:attempt/:file",
    async (req: any, reply: any) => {
      const run = await owned(req),
        attempt = z.string().uuid().parse(req.params.attempt),
        file = z.string().uuid().parse(req.params.file);
      const [a] = await query(
        "SELECT evidence FROM native_attempts WHERE id=$1 AND run_id=$2",
        [attempt, run.id],
      );
      const entry = a?.evidence?.files?.find((f: any) => f.id === file);
      if (!entry) fail(404, "Evidence not found.");
      const root = resolve(nativeEvidenceRoot(), run.id, attempt);
      let path;
      try {
        path = await confinedFile(root, resolve(root, entry.name));
      } catch {
        fail(404, "Evidence unavailable.");
      }
      return reply
        .type(entry.type)
        .header("Content-Security-Policy", "default-src 'none'; sandbox")
        .header("Content-Disposition", `attachment; filename="${entry.name}"`)
        .send(createReadStream(path!));
    },
  );
}
