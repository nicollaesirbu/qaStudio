import { test } from "node:test";
import { once } from "node:events";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect, type AddressInfo, type Socket } from "node:net";
import { createServer } from "node:tls";
import { chromium, expect } from "@playwright/test";
import { teamDatabase } from "./support/team";

test("The verified page can redeem an invitation, connect and chat when later HTTP writes receive plain 401", async (t) => {
  const { buildApp, query } = await teamDatabase(t);
  const { portal } = await import("../../server/team-portal");
  const studio = await buildApp();
  await studio.ready();
  const email = "member@example.test";
  const { saveMember } = await import("../../server/team-policy");
  const { initialGrants } = await import("../../team-policy");
  const grants = initialGrants();
  grants.FL.permissions.push("automate");
  const member = await saveMember(email, grants);

  let site = "",
    calls = 0,
    disposed = 0;
  const { app, list } = await portal(
    [email],
    () => site,
    () => ({
      async connect() {},
      async answer() {
        calls++;
        return "Private reply";
      },
      async dispose() {
        disposed++;
      },
    }),
    studio,
  );
  const dir = await mkdtemp(join(tmpdir(), "qa-team-tls-"));
  const sockets = new Set<Socket>();
  try {
    // Local TLS termination in front of the real portal, including actual
    // browser upgrade, Origin and Secure/HttpOnly cookie behavior.
    execFileSync(
      "openssl",
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-keyout",
        "key.pem",
        "-out",
        "cert.pem",
        "-days",
        "1",
        "-subj",
        "/CN=localhost",
      ],
      { cwd: dir, stdio: "ignore" },
    );
    const upstream = await app.listen({ host: "127.0.0.1", port: 0 });
    const edge = createServer(
      {
        key: await readFile(join(dir, "key.pem")),
        cert: await readFile(join(dir, "cert.pem")),
      },
      (client) => {
        const server = connect(Number(new URL(upstream).port), "127.0.0.1");
        for (const sock of [client, server]) {
          sockets.add(sock);
          sock.on("error", () => sock.destroy());
          sock.on("close", () => {
            sockets.delete(sock);
            client.destroy();
            server.destroy();
          });
        }
        client.pipe(server).pipe(client);
      },
    );
    edge.listen(0, "127.0.0.1");
    await once(edge, "listening");
    site = "https://127.0.0.1:" + (edge.address() as AddressInfo).port;
    try {
      const browser = await chromium.launch({
        channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
      });
      try {
        const page = await browser.newPage({ ignoreHTTPSErrors: true });
        let attempts = 0,
          channels = 0;
        page.on("websocket", (ws) => {
          if (ws.url().endsWith("/api/team-channel")) channels++;
        });
        await page.route(site + "/api/**", async (route) => {
          attempts++;
          await route.fulfill({
            status: 401,
            contentType: "text/plain",
            body: "Unauthorized\n",
          });
        });
        await page.goto(site);
        const invite = page.getByLabel("QA Studio invitation code");
        await expect(invite).toBeVisible();
        expect(channels).toBe(1);
        await expect(page.getByLabel("Workspace connection")).toHaveText(
          "Live connection",
        );
        expect(await page.evaluate(() => document.cookie)).not.toContain(
          "qa-team",
        );
        await page.getByLabel("Invited email").fill(email);
        await invite.fill("wrong");
        await page.getByText("Join workspace").click();
        await expect(page.getByRole("alert")).toContainText("Invalid or used");
        await invite.fill(list()[0].code!);
        await page.getByText("Join workspace").click();
        await page
          .getByRole("button", { name: "Connect Codex", exact: true })
          .click();
        await expect(page.getByText("Codex · Connected")).toBeVisible();
        await page
          .getByRole("button", { name: "Test Analysis", exact: true })
          .click();
        await page.getByLabel("Message", { exact: true }).fill("Test case");
        await page.getByText("Send message").click();
        await expect(page.getByText("Private reply")).toBeVisible({
          timeout: 12000,
        });
        await page.reload();
        await page
          .getByRole("button", { name: "Test Analysis", exact: true })
          .click();
        await expect(page.getByText("Private reply")).toBeVisible();
        expect(channels).toBe(2);
        expect(calls).toBe(1);
        expect(list()[0].active).toBe(true);
        await t.test(
          "Team downloads preserve the selected validation across the portal",
          async () => {
            const { automationRoot } =
              await import("../../server/automation-git");
            const id = randomUUID(),
              runId = randomUUID(),
              previous = randomUUID();
            const artifacts = join(automationRoot(), "artifacts");
            const location = join(artifacts, id);
            await mkdir(artifacts, { recursive: true });
            await mkdir(location, { mode: 0o700 });
            try {
              const title = "Check validation history";
              const validation = {
                status: "Passed",
                runId,
                checks: [],
                history: [
                  { status: "Passed", runId: previous, checks: [] },
                  { status: "Failed", checks: [] },
                ],
              };
              await query(
                "INSERT INTO automation_jobs(id,user_id,project,category,state,request_key,snapshot,validation) VALUES($1,$2,'FL','wiki','validated',$3,$4,$5)",
                [
                  id,
                  member.id,
                  randomUUID(),
                  { execution: { snapshot: { title } } },
                  validation,
                ],
              );
              for (const label of [runId, previous, "legacy"]) {
                const directory =
                  label === "legacy"
                    ? location
                    : join(location, "validations", label);
                await mkdir(directory, { recursive: true });
                for (const phase of ["independent", "repeat-parallel"])
                  await writeFile(
                    join(directory, phase + ".json"),
                    JSON.stringify({ label, phase }),
                  );
              }
              await page
                .getByRole("button", { name: "Test Automation", exact: true })
                .click();
              await page
                .getByRole("button", { name: new RegExp(title) })
                .click();
              await page
                .getByText("Previous validation results", { exact: false })
                .click();
              for (const [query, expected] of [
                ["?run=" + previous, previous],
                ["?legacy=true", "legacy"],
                ["", runId],
              ]) {
                for (const phase of ["independent", "repeat-parallel"]) {
                  const href =
                    "/api/automations/" + id + "/validation/" + phase + query;
                  const received = page.waitForEvent("download", {
                    timeout: 8000,
                  });
                  await page.locator('a[href="' + href + '"]').click();
                  const file = await received;
                  expect(await file.failure()).toBeNull();
                  expect(
                    JSON.parse(await readFile((await file.path())!, "utf8")),
                  ).toEqual({ label: expected, phase });
                }
              }
            } finally {
              await rm(location, { recursive: true, force: true });
            }
          },
        );
        await page.getByText("Sign out").click();
        await expect(invite).toBeVisible();
        expect(disposed).toBe(1);
        expect(list()[0].active).toBe(false);
        expect(attempts).toBe(0);
      } finally {
        await browser.close();
      }
    } finally {
      for (const socket of sockets) socket.destroy();
      edge.close();
    }
  } finally {
    await app.close();
    await studio.close();
    await rm(dir, { recursive: true, force: true });
  }
});
