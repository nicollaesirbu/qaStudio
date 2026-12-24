import { readFile } from "node:fs/promises";
import { googleSessions, type GoogleTeam } from "./team-google";
import { TeamWorkspace } from "./team-workspace";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { registerTeamChannel } from "./team-channel";
import Fastify from "fastify";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import serve from "@fastify/static";
import { randomBytes } from "node:crypto";
import { resolve } from "node:path";
import { z } from "zod";

import {
  personalProvider,
  type PersonalProvider,
  type ProviderFactory,
} from "./team-provider";

const connection = z.discriminatedUnion("provider", [
  z.object({ provider: z.literal("codex") }).strict(),
  z
    .object({
      provider: z.literal("claude"),
      key: z
        .string()
        .trim()
        .regex(/^sk-ant-api[A-Za-z0-9_-]{20,200}$/),
    })
    .strict(),
]);

const cookieName = "__Host-qa-team";

export class Tester {
  workspace?: TeamWorkspace;
  currentProvider() {
    return this.connected && !this.closing ? this.name : undefined;
  }
  async answer(
    prompt: string,
    signal: AbortSignal,
    images: string[],
    expected?: string,
  ) {
    const provider = this.currentProvider();
    if (!this.provider || !provider || (expected && expected !== provider))
      throw Error("Connect your own account.");
    const combined = AbortSignal.any([signal, this.controller.signal]);
    if (this.answering) throw Error("Finish the current request first.");
    this.answering = this.provider.answer(prompt, combined, images);
    let text: string;
    try {
      text = await this.answering;
    } finally {
      this.answering = undefined;
    }
    combined.throwIfAborted();
    return {
      text,
      usage: null,
      configuration: {
        model: provider === "codex" ? "Codex" : "claude-sonnet-4-6",
        effort: "default",
      },
    };
  }
  async close() {
    await Promise.all([this.workspace?.close(), this.disconnect()]);
  }
  private provider?: PersonalProvider;
  private controller = new AbortController();
  private active?: Promise<void>;
  private closing = false;
  private connected = false;
  private pending = false;
  private code?: string;
  private name?: "claude" | "codex";
  private error = "";
  private answering?: Promise<string>;
  constructor(
    readonly email: string,
    private factory: ProviderFactory,
  ) {}
  view() {
    return {
      email: this.email,
      workspace: !!this.workspace,
      flow: !!this.workspace?.connected,
      provider: this.name,
      connected: this.connected,
      code: this.code,
      pending: this.pending,
      error: this.error,
    };
  }
  private run(work: (signal: AbortSignal) => Promise<void>, error: string) {
    this.pending = true;
    this.error = "";
    const signal = this.controller.signal;
    this.active = work(signal)
      .catch(async () => {
        if (!signal.aborted) {
          this.error = error;
          if (!this.connected) {
            try {
              await this.provider?.dispose();
            } catch {
              this.error = "Ask the host to check temporary login cleanup.";
              return;
            }
            this.provider = undefined;
            this.name = undefined;
          }
        }
      })
      .finally(() => {
        this.pending = false;
        this.code = undefined;
      });
    return this.view();
  }
  connect(credentials: z.infer<typeof connection>) {
    if (this.pending || this.provider || this.closing) return;
    this.name = credentials.provider;
    const provider = (this.provider = this.factory(credentials));
    return this.run(
      async (signal) => {
        await provider.connect(signal, (code) => {
          if (!signal.aborted) this.code = code;
        });
        if (!signal.aborted) this.connected = true;
      },
      this.name === "codex"
        ? "Could not connect Codex. Enable device login in ChatGPT and retry."
        : "Could not verify Claude. Check your Anthropic API key and model access.",
    );
  }
  async disconnect() {
    this.closing = true;
    this.controller.abort();
    await this.active;
    await this.answering?.catch(() => {});
    await this.provider?.dispose();
    this.provider = undefined;

    this.connected = false;
    this.name = undefined;
    this.error = "";
    this.controller = new AbortController();
    this.closing = false;
    return this.view();
  }
}

// Separate listener. Never mount the owner's routes, proxy arbitrary paths or trust forwarded identity headers.
export async function portal(
  emails: string[],
  origin: () => string,
  factory = personalProvider,
  workspaceApp?: FastifyInstance,
  flowRequest = fetch,
  google?: GoogleTeam,
) {
  const app = Fastify({
    logger: false,
    bodyLimit: 72000,
    forceCloseConnections: true,
  });
  const sessions = new Map<string, Tester>();
  const invitations = new Map(
    emails.map((email) => [email, randomBytes(18).toString("base64url")]),
  );
  const list = () =>
    emails.map((email) => ({
      email,
      code: invitations.get(email),
      active: Array.from(sessions.values()).some((t) => t.email === email),
    }));
  await app.register(cookie);
  let googleKey: ((req: FastifyRequest) => string | undefined) | undefined;
  await app.register(rateLimit, {
    max: 420,
    timeWindow: "1 minute",
    keyGenerator: (req) => {
      if (googleKey) return googleKey(req) ?? req.ip;
      const token = req.cookies[cookieName];
      return token && sessions.has(token) ? token : req.ip;
    },
  });
  const pending = new Map<string, number>();
  const joining = new Set<string>();
  const validPending = (token: string) =>
    (pending.get(token) ?? 0) > Date.now();
  const cookieOptions = {
    httpOnly: true,
    secure: true,
    path: "/",
    sameSite: "strict",
    maxAge: 28800,
  } as const;
  if (google && (!workspaceApp || emails.length || origin() !== google.origin))
    throw Error("Invalid Google team portal");
  if (!google)
    registerTeamChannel(
      app,
      origin,
      cookieName,
      (token) => validPending(token) || sessions.has(token),
    );
  app.addHook("onRequest", async (req, reply) => {
    const site = origin();
    reply
      .header("Cache-Control", "no-store")
      .header(
        "Referrer-Policy",
        google ? "strict-origin-when-cross-origin" : "no-referrer",
      )
      .header("X-Content-Type-Options", "nosniff")
      .header(
        "Content-Security-Policy",
        "default-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'; connect-src 'self' " +
          (google
            ? "https://accounts.google.com/gsi/; script-src 'self' https://accounts.google.com/gsi/client; frame-src https://accounts.google.com/gsi/; style-src 'self' https://accounts.google.com/gsi/style"
            : site.replace(/^https:/, "wss:")),
      );
    if (
      !site ||
      req.headers.host !== new URL(site).host ||
      (req.method !== "GET" && req.headers.origin !== site)
    )
      return reply.code(403).send({ error: "Invalid team origin" });
  });
  app.setErrorHandler((err: any, _req, reply) => {
    const status = err instanceof z.ZodError ? 400 : err.statusCode || 500;
    reply.code(status).send({
      error:
        status === 429
          ? "Too many requests. Try again shortly."
          : status === 400
            ? "Check your invitation or provider details."
            : "Request failed.",
    });
  });
  await app.register(serve, {
    root: resolve("dist/assets"),
    prefix: "/assets/",
    index: false,
  });
  const googleAuth = google
    ? googleSessions(app, google, (email) => {
        const tester = new Tester(email, factory);
        tester.workspace = new TeamWorkspace(
          workspaceApp!,
          tester,
          flowRequest,
        );
        return tester;
      })
    : undefined;

  if (googleAuth) {
    googleKey = googleAuth.rateKey;
    app.get("/", async (_req, reply) => {
      const html = await readFile(resolve("dist/team.html"), "utf8");
      return reply
        .type("text/html")
        .send(
          html.replace(
            "<head>",
            '<head><meta name="qa-google" content="enabled">',
          ),
        );
    });
  } else {
    // The first protected page issues a private browser identifier. Until the
    // invitation is redeemed it holds no permissions. Never adopt an unknown ID.
    app.get("/", (req, reply) => {
      for (const token of pending.keys())
        if (!validPending(token)) pending.delete(token);
      const current = req.cookies[cookieName] || "";
      if (!sessions.has(current) && !validPending(current)) {
        if (pending.size >= 200)
          return reply
            .code(429)
            .send({ error: "Too many open invitation pages." });
        const token = randomBytes(32).toString("hex");
        pending.set(token, Date.now() + 15 * 60_000);
        reply.setCookie(cookieName, token, cookieOptions);
      }
      return reply.sendFile("team.html", resolve("dist"));
    });
    app.post(
      "/api/join",
      { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
      async (req, reply) => {
        const { email, code } = z
          .object({
            email: z.email().toLowerCase(),
            code: z.string().trim().min(1),
          })
          .parse(req.body);
        if (
          joining.has(req.cookies[cookieName] || "") ||
          invitations.get(email) !== code ||
          sessions.has(req.cookies[cookieName] || "")
        )
          return reply.code(401).send({ error: "Invalid or used invitation." });
        invitations.delete(email);
        const current = req.cookies[cookieName] || "";
        const token = validPending(current)
          ? current
          : randomBytes(32).toString("hex");
        pending.delete(token);
        const tester = new Tester(email, factory);
        if (workspaceApp) {
          joining.add(token);
          tester.workspace = new TeamWorkspace(
            workspaceApp,
            tester,
            flowRequest,
          );
          try {
            await tester.workspace.open();
            if (!origin()) throw Error();
          } catch {
            await tester.close();
            invitations.set(email, code);
            throw Error();
          } finally {
            joining.delete(token);
          }
        }
        sessions.set(token, tester);
        reply.setCookie(cookieName, token, cookieOptions);
        return tester.view();
      },
    );
  }
  app.register(async (api) => {
    const authenticated = new WeakMap<FastifyRequest, Tester>();
    const get = (req: FastifyRequest) => authenticated.get(req)!;
    api.addHook("onRequest", async (req, reply) => {
      const tester = googleAuth
        ? await googleAuth.get(req)
        : sessions.get(req.cookies[cookieName] || "");
      if (!tester)
        return reply
          .code(401)
          .send({
            error: googleAuth
              ? "Sign in with Google."
              : "Join with a fresh invitation.",
          });
      authenticated.set(req, tester);
    });
    api.get("/api/session", async (req) => get(req).view());
    api.post("/api/logout", async (req, reply) => {
      if (googleAuth) {
        const name = await googleAuth.logout(req);
        reply.clearCookie(name, { path: "/", secure: true });
      } else {
        sessions.delete(req.cookies[cookieName]!);
        reply.clearCookie(cookieName, { path: "/", secure: true });
        await get(req).close();
      }
      return { ok: true };
    });
    api.post("/api/workspace", async (req, reply) => {
      const w = get(req).workspace;
      if (!w) return reply.code(403).send({ error: "Workspace unavailable." });
      try {
        return { result: await w.dispatch(req.body) };
      } catch (e: any) {
        if (e.statusCode >= 400 && e.statusCode < 500)
          return reply.code(e.statusCode).send({ error: e.message });
        throw e;
      }
    });
    api.post("/api/flow", async (req, reply) => {
      const t = get(req);
      if (!t.workspace)
        return reply.code(403).send({ error: "Workspace unavailable." });
      try {
        await t.workspace.connect(req.body);
        return t.view();
      } catch {
        return reply.code(409).send({
          error:
            "Flow could not verify your token. Use a personal token for the invited email.",
        });
      }
    });
    api.post("/api/disconnect", async (req) => get(req).disconnect());
    api.post("/api/connect", async (req, reply) => {
      const result = get(req).connect(connection.parse(req.body));
      return (
        result ??
        reply
          .code(409)
          .send({ error: "Disconnect the current provider first." })
      );
    });
  });
  app.addHook("onClose", async () => {
    const all = [...sessions.values()];
    sessions.clear();
    pending.clear();
    invitations.clear();
    await Promise.all(all.map((t) => t.close()));
  });
  return { app, list };
}
