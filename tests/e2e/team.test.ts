import { createServer } from "node:net";
import { once } from "node:events";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { chromium, expect, type Page } from "@playwright/test";
import { buildApp } from "../../server/app";
import { db, query } from "../../server/db";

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
test("Owner starts and revokes a private pilot. Two testers authorize different providers and keep separate agent chats", async () => {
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
  const app = await buildApp({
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
    await page.getByLabel("Message").fill("unique-story");
    await page.getByText("Send message").click();
    await expect(page.getByText("codex reply unique-story")).toBeVisible();
    await page.reload();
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
    await other.getByLabel("Message").fill("second tester");
    await other.getByText("Send message").click();
    await expect(other.getByText("claude reply other")).toBeVisible();
    await expect(other.getByText(/unique-story/)).toHaveCount(0);
    await other.getByText("Clear context").click();
    await expect(other.getByText("claude reply other")).toHaveCount(0);
    await other.getByText("Disconnect and erase chats").click();
    await expect(other.getByText("Connect Claude")).toBeVisible();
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
    await query("DELETE FROM sessions WHERE token=$1", [sid]);
    await db.end();
  }
});
