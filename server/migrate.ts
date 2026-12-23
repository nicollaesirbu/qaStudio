import { readFile } from "node:fs/promises";
import { db, query } from "./db";
await db.query(
  await readFile(new URL("./schema.sql", import.meta.url), "utf8"),
);
const email = process.env.OWNER_EMAIL;
if (!email) throw Error("OWNER_EMAIL is required");
await query(
  "INSERT INTO users(id,email,name) VALUES('owner',$1,'Nicolae') ON CONFLICT DO NOTHING",
  [email],
);
for (const project of ["FL", "JM3"])
  await query(
    "INSERT INTO memberships VALUES('owner',$1,'lead') ON CONFLICT DO NOTHING",
    [project],
  );
await db.end();
