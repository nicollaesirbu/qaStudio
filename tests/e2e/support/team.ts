import type { TestContext } from "node:test";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { readFile } from "node:fs/promises";
import { loadEnvFile } from "node:process";
import pg from "pg";
try {
  loadEnvFile();
} catch {}

export async function teamDatabase(t: TestContext) {
  const database = "team_e2e_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  await admin.query("CREATE DATABASE " + database);
  const urlDB = new URL(process.env.DATABASE_URL!);
  urlDB.pathname = "/" + database;
  process.env.DATABASE_URL = urlDB.href;
  process.env.FLOW_EXECUTABLE = resolve("tests/e2e/fixtures/team-flow.cjs");
  process.env.CODEX_LOCAL_ENABLED = "false";
  const { buildApp } = await import("../../../server/app");
  const { db, query } = await import("../../../server/db");
  await db.query(await readFile("server/schema.sql", "utf8"));
  await db.query(
    "INSERT INTO users(id,email,name) VALUES('owner','owner@example.test','Host')",
  );
  await db.query("INSERT INTO memberships VALUES('owner','FL','lead')");
  const worker = spawn(
    process.execPath,
    ["--import", "tsx", "server/worker.ts"],
    { stdio: "ignore" },
  );
  t.after(async () => {
    if (worker.exitCode === null && worker.signalCode === null) {
      const done = once(worker, "exit");
      worker.kill();
      await done;
    }
    await db.end();
    try {
      await admin.query("DROP DATABASE " + database);
    } finally {
      await admin.end();
    }
  });
  return { buildApp, query };
}
