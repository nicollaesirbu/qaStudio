import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db, query } from "./db";
import {
  eligibleFeature,
  initialGrants,
  teamProjects,
  type Feature,
  type Grant,
  type Grants,
} from "../team-policy";

const grant = z.strictObject({
  role: z.enum(["none", "viewer", "tester", "lead"]),
  permissions: z
    .array(z.enum(["execute", "automate", "regress", "mobile"]))
    .max(4),
});
export const policy = z
  .strictObject({ FL: grant, JM3: grant })
  .refine((g) =>
    teamProjects.every(
      (p) =>
        g[p].permissions.every((f) => eligibleFeature(f, g[p].role, p)) &&
        new Set(g[p].permissions).size === g[p].permissions.length,
    ),
  );
export const denied = () =>
  Object.assign(
    Error("You do not have permission for this project or action."),
    { statusCode: 403 },
  );
export const isMember = (id: string) => /^team-[0-9a-f-]{36}$/.test(id);
export async function members() {
  return query(
    "SELECT u.email,t.grants FROM team_accounts t JOIN users u ON t.user_id=u.id ORDER BY u.email",
  );
}
export async function saveMember(email: string, changes?: Grants) {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(431015)");
    const existing = (
      await c.query(
        "SELECT u.id,t.grants FROM users u LEFT JOIN team_accounts t ON t.user_id=u.id WHERE lower(u.email)=$1",
        [email],
      )
    ).rows;
    if (
      existing.length > 1 ||
      existing.some((u) => !isMember(u.id) || !u.grants)
    )
      throw Object.assign(
        Error("This email already belongs to a local account."),
        { statusCode: 409 },
      );
    const id = existing[0]?.id ?? "team-" + randomUUID();
    if (!existing.length)
      await c.query("INSERT INTO users(id,email,name) VALUES($1,$2,$3)", [
        id,
        email,
        email.split("@")[0],
      ]);
    const grants = policy.parse(
      changes ?? existing[0]?.grants ?? initialGrants(),
    );
    await c.query(
      "INSERT INTO team_accounts(user_id,grants) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET grants=$2",
      [id, grants],
    );
    await c.query("DELETE FROM memberships WHERE user_id=$1", [id]);
    for (const p of teamProjects)
      if (grants[p].role !== "none")
        await c.query(
          "INSERT INTO memberships(user_id,project,role) VALUES($1,$2,$3)",
          [id, p, grants[p].role === "lead" ? "lead" : "tester"],
        );
    if (
      changes &&
      teamProjects.every((project) => grants[project].role === "none")
    )
      await c.query("DELETE FROM team_google_sessions WHERE user_id=$1", [id]);
    if (changes)
      await c.query(
        "INSERT INTO audit(user_id,action,subject) VALUES('owner','team.permissions',$1)",
        [JSON.stringify({ id, grants })],
      );
    await c.query("COMMIT");
    return { id, grants };
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
export function permitted(
  grant: Grant | undefined,
  feature?: Feature | "write",
) {
  if (!grant || grant.role === "none") return false;
  if (!feature) return true;
  return (
    grant.role !== "viewer" &&
    (feature === "write" || grant.permissions.includes(feature))
  );
}
export async function memberGrant(id: string, project: string) {
  const [row] = await query(
    "SELECT t.grants->$2::text AS permission FROM team_accounts t JOIN users u ON u.id=t.user_id WHERE t.user_id=$1 AND u.active AND t.socket_path IS NOT NULL",
    [id, project],
  );
  return row?.permission as Grant | undefined;
}
export function requestPermission(
  route: string,
  method: string,
): Feature | "write" | undefined {
  if (/\/(?:mobile-config|mobile-jobs|native-runs)(?:\/|$)/.test(route))
    return "mobile";
  if (/\/(?:regression-config|regressions)(?:\/|$)/.test(route))
    return "regress";
  if (/\/(?:automation-repository|automations)(?:\/|$)/.test(route))
    return "automate";
  if (method === "GET") return;
  if (/\/(?:executions|browser-runs)(?:\/|$)/.test(route)) return "execute";
  return "write";
}
