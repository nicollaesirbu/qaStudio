import { domain, type GoogleTeam } from "./team-google";
import { internalActor } from "./team-workspace";
import {
  isMember,
  memberGrant,
  permitted,
  requestPermission,
} from "./team-policy";
import { teamAccess } from "./team-access";
import { queueChatExecution, attachExecutions } from "./chat-execution";
import {
  activeConversation,
  clearContext,
  clearContextInput,
} from "./chat-context";
import { appVersion } from "../version";
import { aiSettingsRoutes } from "./ai-settings";
import { analysisRoutes } from "./analysis-report";
import { storyRoutes } from "./story-board";
import { nativeRoutes } from "./native-routes";
import { mobileRoutes } from "./mobile-routes";
import { regressionRoutes } from "./regression-routes";
import { automationRoutes } from "./automation-routes";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import serve from "@fastify/static";
import { randomUUID, randomBytes, timingSafeEqual } from "node:crypto";
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { OAuth2Client } from "google-auth-library";
import { z } from "zod";
import { db, query } from "./db";
import {
  agents,
  storyKey,
  runInput,
  caseInput,
  functionalHash,
  mayRun,
  eligible,
} from "./domain";
import { flowRead } from "./flow";
import { embed } from "./embedding";
import { executionRoutes } from "./execution-routes";
import { codexStatus } from "./codex";

declare module "fastify" {
  interface FastifyRequest {
    actor: { id: string; email: string; name: string };
  }
}
export async function buildApp(
  team: {
    google?: GoogleTeam;
    launch?: Parameters<typeof teamAccess>[1];
    provider?: Parameters<typeof teamAccess>[2];
    flowRequest?: typeof fetch;
  } = {},
) {
  const app = Fastify({ logger: false, bodyLimit: 64000 });
  await app.register(cookie);
  await app.register(rateLimit, {
    max: (req) => (req.method === "GET" ? 600 : 60),
    keyGenerator: (req) =>
      (internalActor(req.headers["x-studio-internal"])?.id ?? req.ip) +
      (req.method === "GET" ? ":read" : ":write"),
    timeWindow: "1 minute",
  });
  const origin = process.env.APP_ORIGIN || "http://127.0.0.1:5173";
  app.addHook("onRequest", async (req, reply) => {
    reply
      .header("X-Content-Type-Options", "nosniff")
      .header("Referrer-Policy", "no-referrer")
      .header("X-Frame-Options", "DENY")
      .header("Cache-Control", "no-store");
    if (req.method !== "GET" && req.headers.origin !== origin)
      return reply.code(403).send({ error: "Untrusted request origin" });
    if (
      !req.url.startsWith("/api/") ||
      req.url.startsWith("/api/auth/") ||
      req.url === "/api/config"
    )
      return;
    const internal = internalActor(req.headers["x-studio-internal"]);
    if (internal) {
      req.actor = internal;
      return;
    }
    const [s] = await query(
      "SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token=$1 AND s.expires_at>now() AND u.active",
      [req.cookies.session || ""],
    );
    if (!s || isMember(s.id))
      return reply.code(401).send({ error: "Sign in to continue" });
    req.actor = s;
  });
  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof z.ZodError)
      return reply.code(400).send({
        error: "Invalid request",
        details: err.issues.map((i) => i.path.join(".") + ": " + i.message),
      });
    const status = err.statusCode || 500;
    reply.code(status).send({
      error:
        status === 500
          ? "The operation could not be completed. Check the local service configuration."
          : err.message,
    });
  });
  teamAccess(app, team.launch, team.provider, team.flowRequest, team.google);
  aiSettingsRoutes(app);
  function reject(status: number, message: string): never {
    throw Object.assign(Error(message), { statusCode: status });
  }
  async function membership(req: any, project: string, lead = false) {
    const [m] = await query(
      "SELECT role FROM memberships WHERE user_id=$1 AND project=$2",
      [req.actor.id, project],
    );
    if (!m || (lead && m.role !== "lead"))
      reject(403, "You do not have permission for this project or action");
    if (isMember(req.actor.id)) {
      const grant = await memberGrant(req.actor.id, project);
      if (
        !permitted(
          grant,
          requestPermission(req.routeOptions.url, req.method),
        ) ||
        (lead && grant?.role !== "lead")
      )
        reject(403, "Your project role does not allow this action.");
    }
    return m;
  }
  async function session(reply: any, userId: string) {
    const token = randomBytes(32).toString("hex");
    await query("INSERT INTO sessions VALUES($1,$2,now()+interval '8 hours')", [
      token,
      userId,
    ]);
    reply.setCookie("session", token, {
      httpOnly: true,
      sameSite: "strict",
      secure: origin.startsWith("https:"),
      path: "/",
      maxAge: 28800,
    });
    return { ok: true };
  }
  app.get("/api/config", async () => ({
    googleClientId: team.google ? null : process.env.GOOGLE_CLIENT_ID || null,
    teamOrigin: team.google?.origin,
    localAccess: !!process.env.LOCAL_ACCESS_TOKEN,
    version: appVersion,
  }));
  app.post("/api/auth/local", async (req, reply) => {
    if (!["127.0.0.1", "::1"].includes(req.ip))
      reject(403, "Local access is limited to this Mac");
    const { token } = z
      .object({ token: z.string().min(1).max(200) })
      .parse(req.body);
    const expected = process.env.LOCAL_ACCESS_TOKEN || "";
    if (
      !expected ||
      Buffer.byteLength(token) !== Buffer.byteLength(expected) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(expected))
    )
      reject(401, "Invalid local access key");
    return session(reply, "owner");
  });
  app.post("/api/auth/google", async (req, reply) => {
    if (team.google || !process.env.GOOGLE_CLIENT_ID)
      reject(503, "Google sign-in is not configured");
    const { credential } = z
      .object({ credential: z.string().max(10000) })
      .parse(req.body);
    const ticket = await new OAuth2Client().verifyIdToken({
      idToken: credential,
      audience: process.env.GOOGLE_CLIENT_ID,
    });
    const p = ticket.getPayload();
    if (
      p?.email_verified !== true ||
      p.hd !== domain ||
      !p.email?.toLowerCase().endsWith("@" + domain) ||
      !p.sub
    )
      reject(401, "Verified Google account required");
    const [u] = await query("SELECT * FROM users WHERE email=$1 AND active", [
      p!.email,
    ]);
    if (!u || isMember(u.id) || (u.google_sub && u.google_sub !== p!.sub))
      reject(403, "This account has not been invited");
    await query("UPDATE users SET google_sub=$2 WHERE id=$1", [u.id, p!.sub]);
    return session(reply, u.id);
  });
  app.post("/api/logout", async (req, reply) => {
    await query("DELETE FROM sessions WHERE token=$1", [req.cookies.session]);
    reply.clearCookie("session", { path: "/" });
    return { ok: true };
  });
  app.get("/api/me", async (req) => ({
    user: req.actor,
    projects: await query(
      "SELECT project,role FROM memberships WHERE user_id=$1 ORDER BY project",
      [req.actor.id],
    ),
  }));
  app.get("/api/integrations", async (req) => ({
    codex: await codexStatus(req.actor.id),
    items: [
      {
        name: "PostgreSQL + pgvector",
        status: "Connected",
        detail: "Persistent chats, queue, case revisions and a vector index.",
      },
      {
        name: "Google",
        status: process.env.GOOGLE_CLIENT_ID
          ? "Configured, verification pending"
          : "Needs configuration",
        detail: "A dedicated web OAuth client and invited users are required.",
      },
      {
        name: "Flow",
        status: "Owner read access",
        detail:
          "Personal identity verified before every read. Test Management operations are not available in the installed CLI.",
      },
      {
        name: "Codex CLI",
        status: (await codexStatus(req.actor.id)).available
          ? "Connected"
          : "Not connected",
        detail: (await codexStatus(req.actor.id)).reason,
      },
      {
        name: "ChatGPT / Claude",
        status: "Not connected",
        detail:
          "Manual selection is unavailable until these providers are configured.",
      },
      {
        name: "Playwright / AltTester",
        status: "Web executor available",
        detail:
          "Local browser execution with reviewed plans and step evidence. AltTester remains pending.",
      },
    ],
  }));
  storyRoutes(app, membership);
  analysisRoutes(app, membership);
  app.post(
    "/api/projects/:project/stories/:story/browser-runs",
    async (req: any) => {
      await membership(req, req.params.project);
      return queueChatExecution(
        req.actor.id,
        req.params.project,
        req.params.story,
        req.body,
      );
    },
  );
  app.post("/api/projects/:project/messages/clear", async (req: any) => {
    const input = clearContextInput.parse(req.body);
    await membership(req, req.params.project, input.agent === "regression");
    return clearContext(req.actor.id, req.params.project, input);
  });
  app.get("/api/projects/:project/messages", async (req: any) => {
    await membership(req, req.params.project);
    const agent = z.enum(agents).parse(req.query.agent);
    if (agent === "regression") await membership(req, req.params.project, true);
    const messages = await query(
      `SELECT * FROM messages WHERE ${activeConversation} ORDER BY id DESC LIMIT 100`,
      [
        req.actor.id,
        req.params.project,
        agent,
        storyKey.optional().parse(req.query.storyId) ?? null,
      ],
    ).then((r) => r.reverse());
    if (agent === "executor" && req.query.storyId)
      await attachExecutions(
        messages,
        req.actor.id,
        req.params.project,
        req.query.storyId,
      );
    return messages;
  });
  app.get("/api/projects/:project/runs", async (req: any) => {
    const m = await membership(req, req.params.project);
    return query(
      "SELECT * FROM runs WHERE project=$1 AND user_id=$2 AND ($3='lead' OR agent<>'regression') AND request->>'storyId' IS NOT DISTINCT FROM $4::text ORDER BY created_at DESC LIMIT 100",
      [
        req.params.project,
        req.actor.id,
        m.role,
        storyKey.optional().parse(req.query.storyId) ?? null,
      ],
    );
  });
  app.post("/api/projects/:project/runs", async (req: any, reply) => {
    const m = await membership(req, req.params.project),
      input = runInput.parse(req.body);
    if (isMember(req.actor.id)) {
      const status = await codexStatus(req.actor.id);
      const selected = "provider" in status ? status.provider : null;
      if (
        !selected ||
        (input.provider !== "auto" && input.provider !== selected)
      )
        reject(409, "Connect your own AI provider in Connections first.");
      input.provider = selected as "codex" | "claude";
    }
    if (!mayRun(m.role, input.agent))
      reject(403, "Only QA leads can start a regression");
    if (input.storyId) {
      if (
        input.agent === "regression" ||
        input.sourceIds.some((id) => id !== input.storyId)
      )
        reject(400, "Choose one story and a testing stage.");
      const [known] = await query(
        "SELECT 1 FROM sources WHERE user_id=$1 AND project=$2 AND id=$3",
        [req.actor.id, req.params.project, input.storyId],
      );
      if (!known)
        reject(404, "Import this story in the selected project first.");
      input.sourceIds = [input.storyId];
    }
    if (input.analysisFormat) {
      if (input.agent !== "analysis" || !input.storyId)
        reject(
          400,
          "Choose a story in Test Analysis before selecting a test-case format.",
        );
      if (input.analysisFormat === "flow")
        reject(
          409,
          "Flow test-case saving is not available yet. Select Excel or CSV to save local drafts and download them.",
        );
    }
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      const {
        rows: [r],
      } = await c.query(
        "INSERT INTO runs(id,user_id,project,agent,request,request_key) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,request_key) DO NOTHING RETURNING *",
        [
          randomUUID(),
          req.actor.id,
          req.params.project,
          input.agent,
          input,
          input.requestKey,
        ],
      );
      if (r) {
        await c.query(
          "INSERT INTO messages(user_id,project,agent,role,body,story_id) VALUES($1,$2,$3,'user',$4,$5)",
          [
            req.actor.id,
            req.params.project,
            input.agent,
            input.message,
            input.storyId ?? null,
          ],
        );
        await c.query("INSERT INTO events(run_id,body) VALUES($1,$2)", [
          r.id,
          { state: "queued" },
        ]);
        await c.query(
          "INSERT INTO audit(user_id,action,subject) VALUES($1,'run.requested',$2)",
          [req.actor.id, r.id],
        );
      }
      const previous = r
        ? null
        : (
            await c.query(
              "SELECT * FROM runs WHERE user_id=$1 AND request_key=$2",
              [req.actor.id, input.requestKey],
            )
          ).rows[0];
      if (
        previous &&
        (previous.project !== req.params.project ||
          JSON.stringify(previous.request) !==
            JSON.stringify(JSON.parse(JSON.stringify(input))))
      ) {
        // JSONB key order is canonicalized by PostgreSQL, compare values independently.
        if (
          previous.project !== req.params.project ||
          previous.request.storyId !== input.storyId ||
          Object.keys(input).some(
            (k) =>
              JSON.stringify(previous.request[k]) !==
              JSON.stringify((input as any)[k]),
          )
        )
          reject(409, "Request key is already used for another operation");
      }
      await c.query("COMMIT");
      return reply.code(r ? 201 : 200).send(r || previous);
    } catch (e) {
      await c.query("ROLLBACK");
      throw e;
    } finally {
      c.release();
    }
  });
  app.post("/api/runs/:id/cancel", async (req: any) => {
    const [r] = await query("SELECT * FROM runs WHERE id=$1 AND user_id=$2", [
      z.string().uuid().parse(req.params.id),
      req.actor.id,
    ]);
    if (!r) reject(404, "Run not found");
    await membership(req, r.project, r.agent === "regression");
    const rows = await query(
      "UPDATE runs SET state='cancelled',reason='Cancelled by user',updated_at=now() WHERE id=$1 AND state IN ('queued','running') RETURNING id",
      [r.id],
    );
    if (rows.length)
      await query("INSERT INTO events(run_id,body) VALUES($1,$2)", [
        r.id,
        { state: "cancelled" },
      ]);
    return { cancelled: rows.length > 0 };
  });
  app.get("/api/runs/:id", async (req: any) => {
    const [r] = await query("SELECT * FROM runs WHERE id=$1 AND user_id=$2", [
      z.string().uuid().parse(req.params.id),
      req.actor.id,
    ]);
    if (!r) reject(404, "Run not found");
    await membership(req, r.project, r.agent === "regression");
    return {
      ...r,
      events: await query("SELECT * FROM events WHERE run_id=$1 ORDER BY id", [
        r.id,
      ]),
    };
  });
  app.get("/api/runs/:id/events", async (req: any, reply) => {
    const [r] = await query("SELECT * FROM runs WHERE id=$1 AND user_id=$2", [
      z.string().uuid().parse(req.params.id),
      req.actor.id,
    ]);
    if (!r) reject(404, "Run not found");
    await membership(req, r.project, r.agent === "regression");
    const after = z.coerce
      .number()
      .int()
      .min(0)
      .parse(req.headers["last-event-id"] || req.query.after || 0);
    const events = await query(
      "SELECT * FROM events WHERE run_id=$1 AND id>$2 ORDER BY id",
      [r.id, after],
    );
    return reply
      .type("text/event-stream")
      .send(
        events
          .map(
            (e) => "id: " + e.id + "\ndata: " + JSON.stringify(e.body) + "\n\n",
          )
          .join("") + ": reconnect for further events\n\n",
      );
  });
  app.post("/api/projects/:project/sources", async (req: any) => {
    await membership(req, req.params.project);
    const { key } = z.object({ key: z.string().max(60) }).parse(req.body);
    if (!key.startsWith(req.params.project + "-"))
      reject(400, "The issue must belong to the selected project");
    let issue;
    try {
      issue = await flowRead(req.actor.id, key);
    } catch (e: any) {
      reject(
        409,
        e.message?.startsWith("Command failed")
          ? "Flow could not read this item"
          : e.message,
      );
    }
    const title = String(issue.title || key),
      body = JSON.stringify({
        title,
        description: issue.description || "",
        type: issue.type,
      });
    const revision = String(issue.updatedAt || functionalHash(body));
    const old = await query(
      "SELECT revision FROM sources WHERE user_id=$1 AND project=$2 AND id=$3",
      [req.actor.id, req.params.project, key],
    );
    await query(
      "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(user_id,project,id) DO UPDATE SET title=$4,body=$5,revision=$6,embedding=CASE WHEN sources.revision=$6 THEN sources.embedding ELSE NULL END,updated_at=now()",
      [key, req.params.project, req.actor.id, title, body, revision],
    );
    return { id: key, title, revision, changed: old[0]?.revision !== revision };
  });
  app.get("/api/projects/:project/sources", async (req: any) => {
    await membership(req, req.params.project);
    return query(
      "SELECT id,title,revision,updated_at,embedding IS NOT NULL AS indexed FROM sources WHERE user_id=$1 AND project=$2 ORDER BY updated_at DESC",
      [req.actor.id, req.params.project],
    );
  });
  app.post("/api/projects/:project/search", async (req: any) => {
    await membership(req, req.params.project);
    const { text } = z
      .object({ text: z.string().trim().min(1).max(1000) })
      .parse(req.body);
    // Re-read every candidate from Flow before displaying indexed text.
    const rows = await query(
      "SELECT id FROM sources WHERE user_id=$1 AND project=$2",
      [req.actor.id, req.params.project],
    );
    for (const row of rows) {
      try {
        const source = await flowRead(req.actor.id, row.id);
        const body = JSON.stringify({
          title: source.title,
          description: source.description || "",
          type: source.type,
        });
        const vector = await embed("passage: " + body);
        await query(
          "UPDATE sources SET title=$4,body=$5,revision=$6,embedding=$7,updated_at=now() WHERE user_id=$1 AND project=$2 AND id=$3",
          [
            req.actor.id,
            req.params.project,
            row.id,
            source.title,
            body,
            String(source.updatedAt || functionalHash(body)),
            vector,
          ],
        );
      } catch {
        reject(
          409,
          "Source access or local embedding is unavailable. Search results were withheld until verification succeeds.",
        );
      }
    }
    const vector = await embed("query: " + text);
    return query(
      "SELECT id,title,revision,1-(embedding <=> $3::vector) AS similarity FROM sources WHERE user_id=$1 AND project=$2 AND embedding IS NOT NULL ORDER BY embedding <=> $3::vector LIMIT 5",
      [req.actor.id, req.params.project, vector],
    );
  });
  app.get("/api/projects/:project/cases", async (req: any) => {
    await membership(req, req.params.project);
    const rows = await query(
      "SELECT * FROM cases WHERE user_id=$1 AND project=$2 ORDER BY created_at DESC",
      [req.actor.id, req.params.project],
    );
    return Promise.all(
      rows.map(async (c) => {
        const [a] = await query(
          "SELECT * FROM attempts WHERE case_id=$1 ORDER BY created_at DESC LIMIT 1",
          [c.id],
        );
        const [latestExecution] = await query(
          "SELECT state,verdict FROM browser_executions WHERE case_id=$1 AND (jsonb_array_length(results)>0 OR state IN ('queued','running','completed','interrupted')) ORDER BY created_at DESC LIMIT 1",
          [c.id],
        );
        return {
          ...c,
          eligible:
            eligible(c.functional_hash, a) &&
            (!latestExecution ||
              (latestExecution.state === "completed" &&
                latestExecution.verdict === "Passed")),
          latestAttempt: a || null,
        };
      }),
    );
  });
  app.post("/api/projects/:project/cases", async (req: any, reply) => {
    await membership(req, req.params.project);
    const body = caseInput.parse(req.body);
    const [source] = await query(
      "SELECT id FROM sources WHERE user_id=$1 AND project=$2 AND id=$3",
      [req.actor.id, req.params.project, body.sourceId],
    );
    if (!source) reject(409, "Import the source story first");
    const [c] = await query(
      "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *",
      [
        randomUUID(),
        req.actor.id,
        req.params.project,
        body.sourceId,
        body.title,
        functionalHash(body.steps),
        JSON.stringify(body.steps),
      ],
    );
    return reply.code(201).send(c);
  });
  app.patch("/api/cases/:id", async (req: any) => {
    const b = caseInput
      .extend({ revision: z.number().int().positive() })
      .parse(req.body);
    const [c] = await query("SELECT * FROM cases WHERE id=$1 AND user_id=$2", [
      z.string().uuid().parse(req.params.id),
      req.actor.id,
    ]);
    if (!c) reject(404, "Case not found");
    await membership(req, c.project);
    if (b.sourceId !== c.source_id)
      reject(400, "Source cannot change for an existing case");
    const [updated] = await query(
      "UPDATE cases SET title=$3,steps=$4,functional_hash=$5,revision=revision+1 WHERE id=$1 AND revision=$2 RETURNING *",
      [
        c.id,
        b.revision,
        b.title,
        JSON.stringify(b.steps),
        functionalHash(b.steps),
      ],
    );
    if (!updated) reject(409, "Case changed. Reload before saving");
    return updated;
  });
  executionRoutes(app, membership);
  automationRoutes(app, membership);
  nativeRoutes(app, (req, project) => membership(req, project, true));
  mobileRoutes(app, (req, project) => membership(req, project, true));
  regressionRoutes(app, (req, project) => membership(req, project, true));
  if (existsSync(resolve("dist")))
    await app.register(serve, { root: resolve("dist") });
  return app;
}
