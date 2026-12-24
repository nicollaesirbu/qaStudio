import { createServer as createTarget } from "node:http";
import { readFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { createServer } from "node:net";
import { once } from "node:events";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { chromium, expect, type Page } from "@playwright/test";
import { teamDatabase } from "./support/team";
const site = "https://fixture-team.trycloudflare.com";
// Replace the external Cloudflare edge only. Use the real loopback portal and browser cookie jar.
async function forward(page: Page, local: string) {
  // Exercise the protected HTTP fallback with WebSockets unavailable.
  await page.routeWebSocket(
    "wss://fixture-team.trycloudflare.com/api/team-channel",
    (socket) => socket.close(),
  );
  await page.route(site + "/**", async (route) => {
    const req = route.request();
    const headers = await req.allHeaders();
    // A browser must send its same-origin referrer even under the portal's no-referrer default.
    if (
      req.method() === "POST" &&
      (headers.referer !== site + "/" || headers.origin !== site)
    ) {
      await route.fulfill({
        status: 401,
        contentType: "text/plain",
        body: "Unauthorized\n",
      });
      return;
    }
    const response = await new Promise<{
      status: number;
      headers: Record<string, string>;
      body: Buffer;
    }>((resolve, reject) => {
      const proxy = request(
        local + new URL(req.url()).pathname,
        {
          method: req.method(),
          headers: {
            host: new URL(site).host,
            origin: headers.origin || "",
            cookie: headers.cookie || "",
            "content-type": headers["content-type"] || "application/json",
          },
        },
        (res) => {
          const parts: Buffer[] = [];
          res.on("data", (chunk) => parts.push(chunk));
          res.on("end", () =>
            resolve({
              status: res.statusCode!,
              headers: Object.fromEntries(
                Object.entries(res.headers).map(([k, v]) => [k, String(v)]),
              ),
              body: Buffer.concat(parts),
            }),
          );
        },
      );
      proxy.on("error", reject);
      proxy.end(req.postDataBuffer());
    });
    await route.fulfill(response);
  });
  await page.goto(site);
}
test("Owner starts and revokes a private pilot. Two testers authorize different providers and keep separate agent chats", async (t) => {
  const target = createTarget((req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(
      '<meta name="app-version" content="team-fixture"><button onclick="document.querySelector(\'p\').innerText=\'Ready\'">Open</button><p data-testid="result">Waiting</p>',
    );
  });
  target.listen(0, "127.0.0.1");
  await once(target, "listening");
  t.after(() => {
    target.close();
  });
  process.env.QA_STUDIO_FL_WEB_TARGET =
    "http://127.0.0.1:" + (target.address() as { port: number }).port + "/";
  const { buildApp, query } = await teamDatabase(t);
  const sid = randomUUID();
  const a = "first@example.test",
    b = "second@example.test";
  let local = "",
    stopped = false,
    authorize!: () => void;
  const approved = new Promise<void>((r) => (authorize = r));
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as { port: number }).port;
  reservation.close();
  await once(reservation, "close");
  process.env.APP_ORIGIN = "http://127.0.0.1:" + port;
  const reads: string[] = [];
  const app = await buildApp({
    flowRequest: async (url, options) => {
      if (
        new Headers(options?.headers).get("Authorization") !==
        "Bearer fixture-first-account"
      )
        return new Response(null, { status: 401 });
      const key = String(url).split("/").at(-1)!;
      reads.push(key);
      if (key === "FL-403")
        return new Response("private response", { status: 403 });
      if (key !== "FL-25") return new Response(null, { status: 404 });
      return Response.json({
        issue: {
          key,
          projectKey: "FL",
          title: "Personal Flow story",
          description: "Verified private requirement",
          type: "story",
          updatedAt: "1",
        },
      });
    },
    launch: async (url, emails, signal) => {
      expect(emails).toEqual([a, b]);
      local = url;
      signal.addEventListener("abort", () => {
        stopped = true;
      });
      return site;
    },
    provider: (credentials) => ({
      async connect(signal, show) {
        if (credentials.provider === "codex") {
          show("ABCD-12345");
          await Promise.race([
            approved,
            new Promise((resolve) => signal.addEventListener("abort", resolve)),
          ]);
        }
      },
      async answer(prompt) {
        if (
          prompt.includes("Verified private requirement") &&
          prompt.includes("The user selected CSV") &&
          credentials.provider === "codex"
        )
          return JSON.stringify({
            message: "Story reviewed",
            cases: [
              {
                title: "Open the item",
                needsClarification: false,
                steps: [{ action: "Open", data: "", expected: "Ready" }],
              },
            ],
          });
        if (prompt.startsWith("QA Studio coverage check."))
          return JSON.stringify({ covered: true });
        if (prompt.startsWith("QA Studio live browser turn.")) {
          const { completed } = JSON.parse(
            prompt.split("Observation JSON:\n")[1],
          );
          return JSON.stringify(
            completed.length
              ? {
                  expected: "Ready",
                  assertions: [
                    {
                      type: "text",
                      locator: { by: "testId", value: "result" },
                      value: "Ready",
                    },
                  ],
                }
              : {
                  action: {
                    type: "click",
                    locator: { by: "role", value: "button", name: "Open" },
                  },
                },
          );
        }

        return (
          credentials.provider +
          " reply " +
          (prompt.includes("unique-story") ? "unique-story" : "other")
        );
      },
      async dispose() {},
    }),
  });
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    await query(
      "INSERT INTO sessions VALUES($1,'owner',now()+interval '10 minutes')",
      [sid],
    );
    const owner = await browser.newPage();
    const url = await app.listen({ host: "127.0.0.1", port });
    await owner.context().addCookies([{ name: "session", value: sid, url }]);

    await owner.goto(url);
    await owner.getByRole("button", { name: "Settings", exact: true }).click();
    const start = owner.getByRole("button", { name: "Start private tunnel" });
    await expect(start).toBeDisabled();
    await owner.getByLabel("Tester emails").fill(a + "\n" + b);
    await start.click();
    await expect(owner.getByLabel("Team URL")).toHaveValue(site);
    await owner.reload();
    await owner.getByRole("button", { name: "Settings", exact: true }).click();
    const page = await browser.newPage(),
      other = await browser.newPage({ viewport: { width: 390, height: 800 } });
    for (const [p, email] of [
      [page, a],
      [other, b],
    ] as const) {
      const code = await owner
        .getByLabel("Invitation for " + email)
        .inputValue();
      await forward(p, local);
      await p.getByLabel("Invited email").fill(email);
      const invite = p.getByLabel("QA Studio invitation code");
      await invite.fill("wrong");
      await p.getByText("Join workspace").click();
      await expect(p.getByRole("alert")).toContainText("Invalid");
      await invite.fill(code);
      if (p === page) {
        let intercepted = 0;
        await p.route(
          site + "/api/join",
          async (route) => {
            intercepted++;
            await route.fulfill({
              status: 401,
              contentType: "text/plain; charset=utf-8",
              body: "Unauthorized\n",
            });
          },
          { times: 1 },
        );
        await p.getByText("Join workspace").click();
        await expect(p.getByRole("alert")).toContainText(
          "Cloudflare could not verify",
        );
        await expect(p.getByText("Join workspace")).toBeDisabled();
        await expect(
          p.getByRole("link", { name: "Verify email in a new tab" }),
        ).toHaveAttribute("href", "/");
        await expect(invite).toHaveValue(code);
        await p.getByRole("button", { name: "Check access" }).click();
        await expect(p.getByText("Join workspace")).toBeEnabled();
        await expect(p.getByRole("alert")).toHaveCount(0);
        await expect(invite).toHaveValue(code);
        expect(intercepted).toBe(1);
      }
      await p.getByText("Join workspace").click();
      const guide = p.getByRole("region", {
        name: "Codex sign-in instructions",
      });
      await expect(guide).toContainText("ChatGPT Free with usage limits");
      await expect(
        guide.getByRole("link", { name: "ChatGPT" }),
      ).toHaveAttribute("href", "https://chatgpt.com/");
      await expect(guide).toContainText("Settings → Security");
      await expect(guide.getByText("Codex · Connected")).toBeHidden();
      await guide.getByText("How to finish signing in").click();
      await expect(guide.getByText("Codex · Connected")).toBeVisible();
      await expect(
        guide.getByText("Never share your device code."),
      ).toBeVisible();
      await expect
        .poll(() =>
          p.evaluate(
            () => document.documentElement.scrollWidth <= window.innerWidth,
          ),
        )
        .toBe(true);
      await guide.getByText("How to finish signing in").click();
      await expect(
        p.getByRole("button", { name: "Connect Codex", exact: true }),
      ).toBeVisible();
    }
    await page
      .getByRole("button", { name: "Connect Codex", exact: true })
      .click();
    await expect(page.getByText("ABCD-12345")).toBeVisible();
    await expect(
      page.getByRole("link", { name: "OpenAI device sign-in" }),
    ).toHaveAttribute("href", "https://auth.openai.com/codex/device");
    await expect(page.getByText("Never share your device code.")).toBeVisible();
    await expect(
      page.getByText("approve the request", { exact: false }),
    ).toBeVisible();
    await page.reload();
    await expect(page.getByText("ABCD-12345")).toBeVisible();
    authorize();
    await expect(
      page.getByRole("region", { name: "Codex sign-in instructions" }),
    ).toHaveCount(0);
    await expect(page.getByText("ABCD-12345")).toHaveCount(0);
    await expect(page.getByText("Codex · Connected")).toBeVisible();
    await expect(page.getByRole("button", { name: "Settings" })).toHaveCount(0);
    await page
      .getByRole("button", { name: "Test Analysis", exact: true })
      .click();
    await page.getByLabel("Message", { exact: true }).fill("unique-story");
    await page.getByText("Send message").click();
    await expect(page.getByText("codex reply unique-story")).toBeVisible({
      timeout: 12000,
    });
    await page.reload();
    await page
      .getByRole("button", { name: "Test Analysis", exact: true })
      .click();
    await expect(page.getByText("codex reply unique-story")).toBeVisible();
    await page.getByRole("button", { name: "Test Executor" }).click();
    await expect(page.getByText("codex reply unique-story")).toHaveCount(0);
    await other.getByLabel("Anthropic API key").fill("bad");
    await other.getByText("Connect Claude").click();
    await expect(other.getByRole("alert")).toBeVisible();
    await other
      .getByLabel("Anthropic API key")
      .fill("sk-ant-api" + "x".repeat(24));
    await other.getByText("Connect Claude").click();
    await expect(other.getByText("Claude API · Connected")).toBeVisible();
    await other
      .getByRole("button", { name: "Test Analysis", exact: true })
      .click();
    await other.getByLabel("Message", { exact: true }).fill("second tester");
    await other.getByText("Send message").click();
    await expect(other.getByText("claude reply other")).toBeVisible({
      timeout: 12000,
    });
    await expect(other.getByText(/unique-story/)).toHaveCount(0);
    await other.getByText("Clear context").click();
    await expect(other.getByText("claude reply other")).toHaveCount(0);
    await other.getByRole("button", { name: "Connections" }).click();
    await other.getByText("Disconnect AI").click();
    await expect(other.getByText("Connect Claude")).toBeVisible();
    await page.getByRole("button", { name: "Connections" }).click();
    await page.getByLabel("Flow API token").fill("fixture-wrong-account");
    await page.getByRole("button", { name: "Connect Flow" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Flow could not verify",
    );
    await page.getByLabel("Flow API token").fill("fixture-first-account");
    await page.getByRole("button", { name: "Connect Flow" }).click();
    await expect(
      page.getByRole("heading", { name: "Flow · Connected" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "User stories" }).click();
    await page.getByRole("button", { name: "Add story" }).click();
    await page.getByLabel("Flow issue key").fill("FL-403");
    await page.getByRole("button", { name: "Import from Flow" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Flow denied access to this issue",
    );
    await expect(page.getByText("private response")).toHaveCount(0);
    expect(
      (await query("SELECT count(*)::int AS total FROM sources"))[0].total,
    ).toBe(0);
    await page.getByLabel("Flow issue key").fill("FL-25");
    await page.getByRole("button", { name: "Import from Flow" }).click();
    await expect(page.getByText("Personal Flow story").first()).toBeVisible();
    await page.getByLabel("Test case format").selectOption("csv");
    await page
      .getByLabel("Ask Test Analysis about FL-25")
      .fill("Generate test cases");
    await page.getByRole("button", { name: "Send message" }).click();
    const csv = page.getByRole("link", { name: "Download CSV" });
    await expect(csv).toBeVisible({ timeout: 20000 });
    expect(reads).toEqual(["FL-403", "FL-25", "FL-25"]);
    const downloaded = page.waitForEvent("download");
    await csv.click();
    const file = await downloaded;
    expect(file.suggestedFilename()).toBe("FL-25_test_cases.csv");
    expect(await readFile(await file.path(), "utf8")).toContain(
      "Open the item",
    );
    const status = (p: Page, path: string, method = "GET", body?: object) =>
      p.evaluate(
        async (input) =>
          (
            await fetch("/api/workspace", {
              method: "POST",
              referrer: "/",
              referrerPolicy: "same-origin",
              headers: { "content-type": "application/json" },
              body: JSON.stringify(input),
            })
          ).status,
        { path, method, body },
      );
    expect(await status(page, "/settings/team")).toBe(403);
    expect(await status(page, "/projects/FL/executions", "POST", {})).toBe(403);
    expect(await status(page, "/projects/FL/regressions")).toBe(403);
    await page.reload();
    await expect(page.getByText("Personal Flow story").first()).toBeVisible();
    await other.getByRole("button", { name: "User stories" }).click();
    await expect(
      other.getByRole("heading", { name: "User stories" }),
    ).toBeVisible();
    await expect(other.getByText("Personal Flow story")).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Regression Runner" }),
    ).toHaveCount(0);
    await owner.getByRole("button", { name: a, exact: true }).click();
    await owner.getByLabel("FL role").selectOption("lead");
    await owner.getByLabel("JM3 role").selectOption("none");
    await owner.getByLabel("Run web regression").check();
    await owner.getByLabel("Run browser tests").check();
    await owner.getByLabel("Generate, validate and commit automation").check();
    await owner.getByText("Save permissions").click();
    await expect(
      owner.getByText("Permissions saved for " + a + "."),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Regression Runner" }),
    ).toBeVisible({ timeout: 8000 });
    await expect(
      page.getByLabel("Project", { exact: true }).locator("option"),
    ).toHaveCount(1);
    await page.getByRole("button", { name: "Regression Runner" }).click();
    await expect(
      page.getByRole("heading", { name: "Regression dashboard" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Test Executor", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Browser test execution" }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Test Automation", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Automate a Passed browser case" }),
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Create personal repository" }),
    ).toBeVisible();
    await page.getByRole("button", { name: "User stories" }).click();
    await page
      .getByRole("button", { name: "FL-25 Test Executor", exact: true })
      .click();
    await page
      .getByLabel("Ask Test Executor about FL-25")
      .fill("Execute the tests");
    await page.getByRole("button", { name: "Send message" }).click();
    await expect(page.locator(".browserResults")).toContainText(
      "1 Passed · 0 Failed · 0 Blocked",
      { timeout: 30000 },
    );
    await page.getByText("Results and evidence").click();
    await expect(page.locator(".browserResults")).toContainText("team-fixture");
    const report = await page
      .getByRole("link", { name: "Download report" })
      .getAttribute("href");
    expect(await status(other, report!.slice(4))).toBe(404);
    expect(await status(page, "/projects/JM3/stories")).toBe(403);
    await owner.reload();
    await owner.getByRole("button", { name: "Settings", exact: true }).click();
    await owner.getByRole("button", { name: a, exact: true }).click();
    await expect(owner.getByLabel("FL role")).toHaveValue("lead");
    await expect(owner.getByLabel("Run web regression")).toBeChecked();
    await owner.getByLabel("FL role").selectOption("viewer");
    await owner.getByText("Save permissions").click();
    await expect(page.getByRole("button", { name: "Add story" })).toBeDisabled({
      timeout: 8000,
    });
    await expect(
      page.getByRole("button", { name: "Regression Runner" }),
    ).toHaveCount(0);
    expect(
      await status(page, "/projects/FL/sources", "POST", { key: "FL-25" }),
    ).toBe(403);
    expect(
      await status(page, "/projects/FL/stories/FL-25/browser-runs", "POST", {}),
    ).toBe(403);
    await owner.getByLabel("FL role").selectOption("none");
    await owner.getByText("Save permissions").click();
    await expect(page.getByText(/No projects assigned/)).toBeVisible({
      timeout: 8000,
    });
    expect(await status(page, "/projects/FL/stories")).toBe(403);
    await other.getByText("Sign out").click();
    await expect(other.getByText("Join workspace")).toBeVisible();
    await owner.getByText("Stop tunnel").click();
    await expect(start).toBeVisible();
    expect(stopped).toBe(true);
    await expect(fetch(local)).rejects.toThrow();
  } finally {
    authorize();
    await browser.close();
    await app.close();
    const rows = await query("SELECT id FROM browser_executions");
    for (const { id } of rows)
      await rm(resolve(".local/evidence", id), {
        recursive: true,
        force: true,
      });
    await query("DELETE FROM sessions WHERE token=$1", [sid]);
  }
});
