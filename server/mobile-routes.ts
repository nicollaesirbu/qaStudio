import { isMember } from "./team-policy";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { query } from "./db";
import { mobileConfig, mobileRequest } from "./mobile-domain";
import { verifyMobileRepository } from "./mobile-engine";
import { canonical } from "./automation-contract";
export function mobileRoutes(
  app: any,
  lead: (req: any, project: string) => Promise<unknown>,
) {
  const fail = (statusCode: number, message: string): never => {
    throw Object.assign(Error(message), { statusCode });
  };
  const owner = (req: any) => {
    if (req.actor.id !== "owner" && !isMember(req.actor.id))
      fail(403, "Mobile tooling requires the Mac owner's connection.");
  };
  const owned = async (req: any) => {
    const [job] = await query(
      "SELECT * FROM mobile_jobs WHERE id=$1 AND user_id=$2",
      [z.string().uuid().parse(req.params.id), req.actor.id],
    );
    if (!job) fail(404, "Mobile operation not found.");
    await lead(req, job.project);
    return job;
  };
  app.get("/api/projects/:project/mobile-config", async (req: any) => {
    await lead(req, req.params.project);
    return (
      (
        await query(
          "SELECT config FROM mobile_configs WHERE user_id=$1 AND project=$2",
          [isMember(req.actor.id) ? "owner" : req.actor.id, req.params.project],
        )
      )[0]?.config || null
    );
  });
  app.post("/api/projects/:project/mobile-config", async (req: any) => {
    await lead(req, req.params.project);
    owner(req);
    if (req.actor.id !== "owner")
      fail(403, "Mobile configuration is managed by the local owner.");
    let config;
    try {
      config = await verifyMobileRepository(mobileConfig.parse(req.body));
    } catch {
      fail(
        409,
        "Select a local jb-match3 repository with the supported regression-preparation scripts and absolute paths.",
      );
    }
    await query(
      "INSERT INTO mobile_configs(user_id,project,config) VALUES($1,$2,$3) ON CONFLICT(user_id,project) DO UPDATE SET config=$3",
      [req.actor.id, req.params.project, JSON.stringify(config)],
    );
    return config;
  });
  app.get("/api/projects/:project/mobile-jobs", async (req: any) => {
    await lead(req, req.params.project);
    return query(
      "SELECT * FROM mobile_jobs WHERE user_id=$1 AND project=$2 ORDER BY created_at DESC LIMIT 50",
      [req.actor.id, req.params.project],
    );
  });
  app.post(
    "/api/projects/:project/mobile-jobs",
    async (req: any, reply: any) => {
      await lead(req, req.params.project);
      owner(req);
      const request = mobileRequest.parse(req.body);
      const [previous] = await query(
        "SELECT * FROM mobile_jobs WHERE user_id=$1 AND request_key=$2",
        [req.actor.id, request.requestKey],
      );
      if (previous) {
        if (
          previous.project !== req.params.project ||
          canonical(previous.request) !== canonical(request)
        )
          fail(409, "Request key already used for another mobile operation.");
        return previous;
      }
      const [saved] = await query(
        "SELECT config FROM mobile_configs WHERE user_id=$1 AND project=$2",
        [isMember(req.actor.id) ? "owner" : req.actor.id, req.params.project],
      );
      if (!saved) fail(409, "Configure the JM3 checkout first.");
      const id = randomUUID();
      const [job] = await query(
        "INSERT INTO mobile_jobs(id,user_id,project,request_key,config,request,action,branch) VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING *",
        [
          id,
          req.actor.id,
          req.params.project,
          request.requestKey,
          JSON.stringify(saved.config),
          JSON.stringify(request),
          request.action,
          "qa-studio/mobile-" + id,
        ],
      );
      if (!job) fail(409, "Concurrent duplicate request; reload history.");
      return reply.code(201).send(job);
    },
  );
  app.get("/api/mobile-jobs/:id", async (req: any) => {
    const job = await owned(req);
    return {
      ...job,
      events: await query(
        "SELECT * FROM mobile_events WHERE job_id=$1 ORDER BY id DESC LIMIT 100",
        [job.id],
      ),
    };
  });
  app.post("/api/mobile-jobs/:id/resume", async (req: any) => {
    const job = await owned(req);
    owner(req);
    z.object({ reviewed: z.literal(true) })
      .strict()
      .parse(req.body);
    if (!job.preparation_id)
      fail(409, "No preparation checkpoint exists; start a new preparation.");
    const [updated] = await query(
      "UPDATE mobile_jobs SET state='queued',action='resume',reason=NULL,updated_at=now() WHERE id=$1 AND state IN ('blocked','interrupted','cancelled') RETURNING *",
      [job.id],
    );
    if (!updated)
      fail(409, "Wait for the current operation to stop before resuming.");
    return updated;
  });
  app.post("/api/mobile-jobs/:id/cancel", async (req: any) => {
    const job = await owned(req);
    owner(req);
    const rows = await query(
      "UPDATE mobile_jobs SET state=CASE WHEN state='queued' THEN 'cancelled' ELSE 'cancelling' END,next_monitor_at=NULL,updated_at=now() WHERE id=$1 AND state IN ('queued','running') RETURNING id",
      [job.id],
    );
    return { cancelled: !!rows.length };
  });
  app.get("/api/mobile-jobs/:id/report", async (req: any, reply: any) => {
    const job = await owned(req);
    return reply
      .header(
        "Content-Disposition",
        'attachment; filename="mobile-' + job.id + '.json"',
      )
      .send(job);
  });
}
