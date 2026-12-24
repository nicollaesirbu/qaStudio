import { createHash, randomBytes } from "node:crypto";
import { OAuth2Client } from "google-auth-library";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { query } from "./db";
import { isMember } from "./team-policy";
import type { Tester } from "./team-portal";

export const domain = "avantajprim.com";
const client = new OAuth2Client();
export async function googleClaims(credential: string, audience: string) {
  const ticket = await client.verifyIdToken({ idToken: credential, audience });
  return ticket.getPayload();
}
export type GoogleTeam = {
  origin: string;
  clientId: string;
  verify?: (credential: string, audience: string) => Promise<unknown>;
};
export function googleSettings(
  env: NodeJS.ProcessEnv = process.env,
): GoogleTeam | undefined {
  if (!env.TEAM_ORIGIN) return;
  const origin = env.TEAM_ORIGIN;
  const clientId = env.GOOGLE_CLIENT_ID;
  if (
    !clientId ||
    !/^[a-zA-Z0-9-]+\.apps\.googleusercontent\.com$/.test(clientId) ||
    !origin.startsWith("https://") ||
    new URL(origin).origin !== origin
  )
    throw Error(
      "Set TEAM_ORIGIN to an exact HTTPS origin and GOOGLE_CLIENT_ID to its Google Web client ID.",
    );
  return { origin, clientId };
}
export function identity(claims: unknown, nonce: string) {
  const result = z
    .object({
      hd: z.literal(domain),
      email_verified: z.literal(true),
      email: z
        .email()
        .max(254)
        .toLowerCase()
        .refine((email) => email.endsWith("@" + domain)),
      sub: z.string().min(1).max(255),
      nonce: z.literal(nonce),
    })
    .safeParse(claims);
  return result.success ? result.data : undefined;
}

const cookie = "__Host-qa-google";
const challenge = "__Host-qa-challenge";
const options = {
  secure: true,
  httpOnly: true,
  sameSite: "strict",
  path: "/",
} as const;
const random = () => randomBytes(32).toString("hex");
const hash = (token: string) =>
  createHash("sha256").update(token).digest("hex");
const ttl = 8 * 3600;
const enabled =
  "u.active AND EXISTS (SELECT 1 FROM memberships m WHERE m.user_id=u.id)";
export function googleSessions(
  app: FastifyInstance,
  config: GoogleTeam,
  make: (email: string) => Tester,
) {
  const { origin, clientId, verify = googleClaims } = config;
  const challenges = new Map<string, { nonce: string; until: number }>();
  const active = new Map<string, { tester: Tester; timer: NodeJS.Timeout }>();
  const opening = new Map<string, Promise<Tester | undefined>>();
  async function close(digest: string) {
    const session = active.get(digest);
    if (!session) return;
    active.delete(digest);
    clearTimeout(session.timer);
    await session.tester.close();
  }
  app.get("/api/google", async (_req, reply) => {
    for (const [key, c] of challenges)
      if (c.until <= Date.now()) challenges.delete(key);
    if (challenges.size >= 500)
      return reply.code(429).send({ error: "Try signing in later." });
    const key = random(),
      nonce = random();
    challenges.set(key, { nonce, until: Date.now() + 300000 });
    reply.setCookie(challenge, key, { ...options, maxAge: 300 });
    return { clientId, domain, nonce };
  });
  app.post(
    "/api/google",
    { config: { rateLimit: { max: 20, timeWindow: "1 minute" } } },
    async (req, reply) => {
      const key = req.cookies[challenge] ?? "";
      const pending = challenges.get(key);
      challenges.delete(key);
      reply.clearCookie(challenge, options);
      const fail = () =>
        reply
          .code(403)
          .send({
            error:
              "Use an approved @avantajprim.com Google Workspace account with project access. Try signing in again.",
          });
      const input = z
        .strictObject({ credential: z.string().min(1).max(10000) })
        .safeParse(req.body);
      if (!pending || pending.until <= Date.now() || !input.success)
        return fail();
      const claims = identity(
        await verify(input.data.credential, clientId).catch(() => null),
        pending.nonce,
      );
      if (!claims) return fail();
      const token = random();
      // Pin the subject atomically, only for a provisioned team member. A fresh
      // sign-in replaces any previous browser for this personal worker socket.
      const [member] = await query(
        `
      WITH approved AS (
        UPDATE users u SET google_sub=$2 FROM team_accounts t
        WHERE u.id=t.user_id AND u.id LIKE 'team-%' AND u.email=$1
          AND (u.google_sub IS NULL OR u.google_sub=$2) AND ${enabled}
        RETURNING u.id
      )
      INSERT INTO team_google_sessions(user_id,digest,subject,email,origin,audience,expires_at)
        SELECT id,$3,$2,$1,$4,$5,now()+interval '8 hours' FROM approved
      ON CONFLICT(user_id) DO UPDATE SET digest=excluded.digest,subject=excluded.subject,
        email=excluded.email,origin=excluded.origin,audience=excluded.audience,expires_at=excluded.expires_at
      RETURNING user_id`,
        [claims.email, claims.sub, hash(token), origin, clientId],
      ).catch((e) => {
        if (e.code === "23505") return [];
        throw e;
      });
      if (!member || !isMember(member.user_id)) return fail();
      for (const [digest, s] of active)
        if (s.tester.email === claims.email) await close(digest);
      reply.setCookie(cookie, token, { ...options, maxAge: ttl });
      return { ok: true };
    },
  );
  async function resolve(digest: string) {
    const [row] = await query(
      `SELECT u.id,u.email,s.expires_at FROM team_google_sessions s
      JOIN users u ON u.id=s.user_id
      WHERE s.digest=$1 AND s.origin=$2 AND s.audience=$3 AND s.expires_at>now()
      AND u.google_sub=s.subject AND u.email=s.email AND ${enabled}`,
      [digest, origin, clientId],
    );
    if (!row || !isMember(row.id)) {
      await close(digest);
      return;
    }
    const cached = active.get(digest);
    if (cached) return cached.tester;
    const current = opening.get(digest);
    if (current) return current;
    const start = async () => {
      const tester = make(row.email);
      await tester.workspace!.open(row.id);
      // A second browser, logout or revocation may have replaced this login while opening the socket.
      const [valid] = await query(
        "SELECT 1 FROM team_google_sessions WHERE digest=$1 AND expires_at>now()",
        [digest],
      ).catch(() => []);
      if (!valid) {
        await tester.close();
        return;
      }
      const timer = setTimeout(
        () => void close(digest).catch(() => {}),
        Math.max(0, row.expires_at.getTime() - Date.now()),
      ).unref();
      active.set(digest, { tester, timer });
      return tester;
    };
    const started = start();
    opening.set(digest, started);
    try {
      return await started;
    } finally {
      opening.delete(digest);
    }
  }
  app.addHook("onClose", async () => {
    challenges.clear();
    await Promise.all([...active.keys()].map(close));
  });
  return {
    rateKey(req: FastifyRequest) {
      const token = req.cookies[cookie];
      if (!token) return;
      const digest = hash(token);
      if (active.has(digest)) return digest;
    },
    async get(req: FastifyRequest) {
      const token = req.cookies[cookie];
      if (token && /^[0-9a-f]{64}$/.test(token)) return resolve(hash(token));
    },
    async logout(req: FastifyRequest) {
      const digest = hash(req.cookies[cookie]!);
      await query("DELETE FROM team_google_sessions WHERE digest=$1", [digest]);
      await close(digest);
      return cookie;
    },
  };
}
