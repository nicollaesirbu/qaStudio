import { domain, type GoogleTeam } from "./team-google";
import { members, policy, saveMember } from "./team-policy";
import { setTimeout as delay } from "node:timers/promises";
import { spawn } from "node:child_process";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { portal } from "./team-portal";
import type { ProviderFactory } from "./team-provider";

export const inviteList = z
  .array(
    z
      .email()
      .trim()
      .toLowerCase()
      .max(254)
      .refine((s) => !/[*,]/.test(s) && !s.startsWith("-")),
  )
  .min(1)
  .max(10)
  .refine((items) => new Set(items).size === items.length);
export const tunnelArgs = (local: string, emails: string[]) => [
  "tunnel",
  "--no-autoupdate",
  "--url",
  local,
  ...inviteList.parse(emails).flatMap((mail) => ["--allowed-mail", mail]),
];
type Launch = (
  local: string,
  emails: string[],
  signal: AbortSignal,
  onExit: () => void,
) => Promise<string>;
export async function verifyEmailGate(
  url: string,
  signal: AbortSignal,
  request = fetch,
) {
  // Probe without cookies, before publishing the origin or allowing a portal request.
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(120000)]);
  while (true) {
    deadline.throwIfAborted();
    const response = await request(url, {
      redirect: "manual",
      signal: AbortSignal.any([deadline, AbortSignal.timeout(6000)]),
    }).catch(() => null);
    await response?.body?.cancel();
    if (response && response.status < 500) {
      const target = new URL(response.headers.get("location") || "/", url);
      if (
        response.status === 302 &&
        target.protocol === "https:" &&
        target.hostname.endsWith(".trycloudflare.com") &&
        target.pathname === "/authorize"
      )
        return;
      throw Error("No email challenge");
    }
    await delay(4000, undefined, { signal: deadline });
  }
}

export const launchTunnel: Launch = async (local, emails, signal, onExit) => {
  const url = await new Promise<string>((done, fail) => {
    const child = spawn("cloudflared", tunnelArgs(local, emails), {
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        LANG: process.env.LANG,
      },
      stdio: ["ignore", "pipe", "pipe"],
      signal,
    });
    let buffer = "",
      ready = false;
    const timer = setTimeout(() => {
      child.kill();
      fail(Error("Timeout"));
    }, 30000);
    function read(chunk: Buffer) {
      if (ready) return;
      buffer = (buffer + chunk.toString()).slice(-16384);
      const url = buffer.match(
        /https:\/\/[a-z0-9-]+\.trycloudflare\.com(?=[\s|])/i,
      )?.[0];
      if (url && buffer.includes("Registered tunnel connection")) {
        clearTimeout(timer);
        ready = true;
        done(url);
      }
    }
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.once("error", () => {
      clearTimeout(timer);
      fail(Error("Tunnel unavailable"));
    });
    child.once("close", () => {
      clearTimeout(timer);
      if (ready) onExit();
      else fail(Error("Tunnel did not start"));
    });
  });
  // Quick tunnel registration can precede DNS propagation. Avoid caching an early negative response.
  await delay(12000, undefined, { signal });
  await verifyEmailGate(url, signal);
  return url;
};

export function teamAccess(
  app: FastifyInstance,
  launch = launchTunnel,
  factory?: ProviderFactory,
  flowRequest = fetch,
  google?: GoogleTeam,
) {
  type Share = {
    url: string;
    controller: AbortController;
    portal?: Awaited<ReturnType<typeof portal>>;
    timer?: NodeJS.Timeout;
    expires?: number;
  };
  let current: Share | undefined;
  let problem = "";
  function onlyOwner(req: FastifyRequest) {
    if (
      req.actor?.id !== "owner" ||
      !["127.0.0.1", "::1"].includes(req.ip) ||
      !/^127\.0\.0\.1(:\d+)?$/.test(req.headers.host || "")
    )
      throw Object.assign(
        Error("Only the local owner can manage team access."),
        { statusCode: 403 },
      );
  }
  function view() {
    return {
      state: current?.url ? "active" : current ? "starting" : "off",
      url: current?.url,
      expires: current?.expires,
      invitations: current?.url ? current.portal?.list() : [],
      problem,
    };
  }
  async function stop(share = current) {
    if (!share) return;
    if (share === current) current = undefined;
    share.url = "";
    clearTimeout(share.timer);
    share.controller.abort();
    await share.portal?.app.close();
  }
  app.addHook("onClose", async () => stop());
  app.get("/api/settings/team/members", async (req) => {
    onlyOwner(req);
    return members();
  });
  app.post("/api/settings/team/members", async (req) => {
    onlyOwner(req);
    const { email, grants } = z
      .strictObject({ email: z.string(), grants: policy })
      .parse(req.body);
    const address = inviteList.parse([email])[0];
    if (google && !address.endsWith("@" + domain))
      throw Object.assign(Error("Use an @avantajprim.com email."), {
        statusCode: 400,
      });
    await saveMember(address, grants);
    return members();
  });
  app.get("/api/settings/team", async (req) => {
    onlyOwner(req);
    if (google)
      return {
        state: "google",
        url: google.origin,
        invitations: [],
        problem: "",
      };
    return view();
  });
  if (google) return;
  app.post("/api/settings/team/stop", async (req) => {
    onlyOwner(req);
    await stop();
    return view();
  });
  app.post("/api/settings/team/start", async (req, reply) => {
    onlyOwner(req);
    if (current)
      return reply.code(409).send({ error: "Stop the current tunnel first." });
    const { emails } = z
      .object({ emails: inviteList })
      .strict()
      .parse(req.body);
    const share: Share = { url: "", controller: new AbortController() };
    current = share;
    problem = "";
    try {
      const site = await portal(
        emails,
        () => share.url,
        factory,
        app,
        flowRequest,
      );
      share.portal = site;
      const signal = share.controller.signal;
      signal.throwIfAborted();
      const local = await site.app.listen({ host: "127.0.0.1", port: 0 });
      signal.throwIfAborted();
      const url = await launch(local, emails, signal, () => {
        if (current === share) {
          problem =
            "Cloudflare disconnected. Start a new tunnel to invite testers again.";
          void stop(share).catch(() => {
            problem = "Check temporary login cleanup on this Mac.";
          });
        }
      });
      signal.throwIfAborted();
      if (!/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(url))
        throw Error();
      for (const email of emails) await saveMember(email);
      signal.throwIfAborted();
      share.url = url;
      const duration = 8 * 3600000;
      share.expires = Date.now() + duration;
      share.timer = setTimeout(() => {
        void stop(share).catch(() => {
          problem = "Check temporary login cleanup on this Mac.";
        });
      }, duration).unref();
      return view();
    } catch (e: any) {
      if (current === share)
        problem =
          e.statusCode === 409
            ? "Use a separate tester address. The local owner account cannot sign in through a tunnel."
            : "Tunnel or email verification unavailable. Check DNS, connectivity and cloudflared 2026.9.2 or newer.";
      await stop(share);
      return reply.code(503).send({ error: problem || "Tunnel stopped." });
    }
  });
}
