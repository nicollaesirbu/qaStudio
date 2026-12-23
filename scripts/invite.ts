import { randomUUID } from "node:crypto";
import { db, query } from "../server/db";
import { z } from "zod";
const [email, project, role] = z
  .tuple([z.email(), z.enum(["FL", "JM3"]), z.enum(["tester", "lead"])])
  .parse(process.argv.slice(2));
try {
  const [user] = await query(
    "INSERT INTO users(id,email,name) VALUES($1,$2,$3) ON CONFLICT(email) DO UPDATE SET email=EXCLUDED.email RETURNING id",
    [randomUUID(), email, email.split("@")[0]],
  );
  await query(
    "INSERT INTO memberships(user_id,project,role) VALUES($1,$2,$3) ON CONFLICT(user_id,project) DO UPDATE SET role=$3",
    [user.id, project, role],
  );
  await query(
    "INSERT INTO audit(user_id,action,subject) VALUES('owner','membership.configured',$1)",
    [user.id + "/" + project + "/" + role],
  );
  console.log(
    "Membership saved. Google sign-in must be configured before this user can sign in.",
  );
} finally {
  await db.end();
}
