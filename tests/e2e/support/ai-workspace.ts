import { loadEnvFile } from "node:process";
import { randomUUID } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:net";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import pg from "pg";
import { chromium, expect, type Page } from "@playwright/test";

try {
  loadEnvFile();
} catch {}

async function stop(child: ChildProcess) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const closed = once(child, "close");
  child.kill("SIGTERM");
  const timer = setTimeout(() => child.kill("SIGKILL"), 5000);
  try {
    await closed;
  } finally {
    clearTimeout(timer);
  }
}

export async function withAIWorkspace(
  run: (page: Page) => Promise<void>,
  options: {
    analysis?: boolean;
    webTarget?: string;
    setup?: (client: pg.Client) => Promise<void>;
  } = {},
) {
  const id = randomUUID().replaceAll("-", "");
  const database = "qa_ai_e2e_" + id;
  const artifacts = resolve(".local/e2e/ai-configuration", id);
  const admin = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await admin.connect();
  let created = false;
  try {
    await admin.query("CREATE DATABASE " + database);
    created = true;
    const url = new URL(process.env.DATABASE_URL!);
    url.pathname = "/" + database;
    const client = new pg.Client({ connectionString: url.href });
    const session = randomUUID();
    await client.connect();
    try {
      await client.query(await readFile(resolve("server/schema.sql"), "utf8"));
      await client.query(
        "INSERT INTO users(id,email,name) VALUES('owner','owner@example.test','E2E Owner')",
      );
      await client.query("INSERT INTO memberships VALUES('owner','FL','lead')");
      await client.query(
        "INSERT INTO sessions VALUES($1,'owner',now()+interval '10 minutes')",
        [session],
      );
      await options.setup?.(client);
    } finally {
      await client.end();
    }

    const reservation = createServer();
    await new Promise<void>((resolveListen, reject) => {
      reservation.once("error", reject);
      reservation.listen(0, "127.0.0.1", resolveListen);
    });
    const port = (reservation.address() as { port: number }).port;
    await new Promise<void>((resolveClose, reject) =>
      reservation.close((error) => (error ? reject(error) : resolveClose())),
    );
    const origin = "http://127.0.0.1:" + port;
    const child = spawn(
      process.execPath,
      ["--import", "tsx", "server/index.ts"],
      {
        env: {
          ...process.env,
          DATABASE_URL: url.href,
          APP_ORIGIN: origin,
          QA_STUDIO_FL_WEB_TARGET: options.webTarget || "http://127.0.0.1:1/",
          PORT: String(port),
          CODEX_EXECUTABLE: resolve("tests/e2e/fixtures/codex-catalog.cjs"),
          CODEX_LOCAL_ENABLED: "true",
          GOOGLE_CLIENT_ID: "",
          FLOW_EXECUTABLE: resolve("tests/e2e/fixtures/flow-analysis.cjs"),
          FLOW_OWNER_UID: "analysis-fixture-owner",
          LOCAL_ACCESS_TOKEN: randomUUID(),
        },
        stdio: "ignore",
      },
    );
    const worker = options.analysis
      ? spawn(process.execPath, ["--import", "tsx", "server/worker.ts"], {
          env: {
            ...process.env,
            DATABASE_URL: url.href,
            CODEX_EXECUTABLE: resolve("tests/e2e/fixtures/codex-catalog.cjs"),
            CODEX_LOCAL_ENABLED: "true",
            FLOW_EXECUTABLE: resolve("tests/e2e/fixtures/flow-analysis.cjs"),
            FLOW_OWNER_UID: "analysis-fixture-owner",
          },
          stdio: "ignore",
        })
      : undefined;
    let startError = false;
    child.on("error", () => {
      startError = true;
    });
    try {
      await expect
        .poll(
          async () => {
            if (startError || child.exitCode !== null)
              throw Error("Isolated QA Studio server could not start.");
            return fetch(origin + "/api/config")
              .then((r) => r.ok)
              .catch(() => false);
          },
          { timeout: 15000 },
        )
        .toBe(true);
      const browser = await chromium.launch({
        channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
      });
      try {
        const page = await browser.newPage({
          viewport: { width: 1440, height: 1000 },
        });
        await page
          .context()
          .addCookies([{ name: "session", value: session, url: origin }]);
        const errors: string[] = [];
        page.on("response", (response) => {
          if (
            response.status() >= 400 &&
            response.url().startsWith(origin + "/")
          )
            errors.push(
              response.status() + " " + new URL(response.url()).pathname,
            );
        });
        page.on("pageerror", (error) => errors.push(error.name));
        try {
          await page.goto(origin);
          await run(page);
        } catch (error) {
          if (errors.length)
            console.error("Workspace diagnostics", errors.slice(-12));
          throw error;
        }
        await mkdir(artifacts, { recursive: true });
        await page.screenshot({
          path: resolve(artifacts, "passed.png"),
          fullPage: true,
        });
      } finally {
        await browser.close();
      }
    } finally {
      if (worker) await stop(worker);
      await stop(child);
    }
  } finally {
    try {
      if (created) {
        await admin.query("DROP DATABASE " + database + " WITH (FORCE)");
        expect(
          (
            await admin.query("SELECT 1 FROM pg_database WHERE datname=$1", [
              database,
            ])
          ).rowCount,
        ).toBe(0);
      }
    } finally {
      await admin.end();
    }
  }
}
