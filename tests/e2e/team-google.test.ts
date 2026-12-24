import { createServer, type AddressInfo } from "node:net";
import { once } from "node:events";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { chromium, expect } from "@playwright/test";
import { teamDatabase } from "./support/team";
import { appVersion } from "../../version";

test("Approved Google Workspace member keeps the QA Studio session across a restart, loses it on sign-out or revoked access", async (t) => {
  const { buildApp, query } = await teamDatabase(t);
  const { portal } = await import("../../server/team-portal");
  const { saveMember } = await import("../../server/team-policy");
  const { initialGrants } = await import("../../team-policy");
  const origin = "https://team.example.test";
  const clientId = "qa-test.apps.googleusercontent.com";
  const email = "reviewer@avantajprim.com";
  const grants = initialGrants();
  grants.FL.role = "viewer";
  grants.JM3.role = "none";
  const google = {
    origin,
    clientId,
    async verify(nonce: string, audience: string) {
      expect(audience).toBe(clientId);
      return {
        email,
        hd: "avantajprim.com",
        email_verified: true,
        sub: subject,
        nonce,
      };
    },
  };
  let subject = "google-1";
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const port = (reservation.address() as AddressInfo).port;
  reservation.close();
  await once(reservation, "close");
  process.env.APP_ORIGIN = "http://127.0.0.1:" + port;
  const launch = async () => {
    const owner = await buildApp({ google });
    await owner.ready();
    const { app } = await portal(
      [],
      () => origin,
      undefined,
      owner,
      fetch,
      google,
    );
    await app.ready();
    return {
      app,
      owner,
      async close() {
        await app.close();
        await owner.close();
      },
    };
  };
  let service = await launch();
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const sid = randomUUID();
    await query(
      "INSERT INTO sessions VALUES($1,'owner',now()+interval '10 minutes')",
      [sid],
    );
    const owner = await browser.newPage();
    const local = await service.owner.listen({ host: "127.0.0.1", port });
    await owner
      .context()
      .addCookies([{ name: "session", value: sid, url: local }]);
    await owner.goto(local);
    await owner.getByRole("button", { name: "Settings", exact: true }).click();
    await expect(owner.getByLabel("Team URL")).toHaveValue(origin);
    await expect(owner.getByText("Start private tunnel")).toHaveCount(0);
    await expect(
      owner.getByText("v" + appVersion, { exact: true }).first(),
    ).toBeVisible();
    expect((await service.owner.inject("/api/config")).json().version).toBe(
      appVersion,
    );
    const page = await browser.newPage();
    // Substitute the external Google widget and its verifier only. Chrome handles real host cookies.
    let loads = 0;
    await page.route(
      "https://accounts.google.com/gsi/client",
      async (route) => {
        loads++;
        await route.fulfill({
          contentType: "application/javascript",
          body: `
      let options;
      window.google={accounts:{id:{initialize(v){options=v},renderButton(node){
       if(options.client_id!=="qa-test.apps.googleusercontent.com"||options.hd!=="avantajprim.com"||!options.nonce)return;
       const button=document.createElement("button");
       button.textContent="Sign in with Google";
       button.onclick=()=>options.callback({credential:options.nonce});
       node.appendChild(button);
      }}}};`,
        });
      },
    );
    await page.route(origin + "/**", async (route) => {
      const req = route.request();
      const r = await service.app.inject({
        method: req.method() as "GET" | "POST",
        url: new URL(req.url()).pathname,
        headers: { ...(await req.allHeaders()), host: new URL(origin).host },
        payload: req.postDataBuffer() ?? undefined,
      });
      await route.fulfill({
        status: r.statusCode,
        headers: Object.fromEntries(
          Object.entries(r.headers).map(([k, v]) => [
            k,
            Array.isArray(v) ? v.join("\n") : String(v),
          ]),
        ),
        body: r.rawPayload,
      });
    });
    await page.goto(origin);
    const login = page.getByRole("button", { name: "Sign in with Google" });
    const denied = page.getByRole("alert");
    const signedIn = page.getByRole("button", { name: "Connections" });
    await expect(
      page.getByRole("heading", { name: "Sign in to QA Studio" }),
    ).toBeVisible();
    await expect(page.getByText("Join workspace")).toHaveCount(0);
    await login.click();
    await expect(denied).toContainText("approved @avantajprim.com");
    expect(
      await query("SELECT id FROM users WHERE email=$1", [email]),
    ).toHaveLength(0);
    await owner.getByLabel("Member email").fill("outside@example.test");
    await owner.getByRole("button", { name: "Save permissions" }).click();
    await expect(owner.locator(".members").getByRole("alert")).toContainText(
      "Use an @avantajprim.com email.",
    );
    await owner.getByLabel("Member email").fill(email);
    await owner.getByLabel("FL role").selectOption("viewer");
    await owner.getByLabel("JM3 role").selectOption("none");
    await owner.getByRole("button", { name: "Save permissions" }).click();
    await expect(
      owner.getByText("Permissions saved for " + email + "."),
    ).toBeVisible();
    await page.getByText("Try again").click();
    await login.click();
    await expect(signedIn).toBeVisible();
    await expect(page.getByRole("button", { name: "Settings" })).toHaveCount(0);
    await page.getByRole("button", { name: "User stories" }).click();
    await expect(
      page.getByRole("button", { name: "Add story" }),
    ).toBeDisabled();
    const c = (await page.context().cookies()).find(
      (c) => c.name === "__Host-qa-google",
    )!;
    expect(c.httpOnly && c.secure).toBe(true);
    const [row] = await query("SELECT digest FROM team_google_sessions");
    expect(row.digest === c.value).toBe(false);
    await service.close();
    service = await launch();
    await page.reload();
    await expect(signedIn).toBeVisible();
    expect(loads).toBe(2);
    await signedIn.click();
    await expect(page.getByText(email, { exact: true }).first()).toBeVisible();
    await page.getByText("Sign out").click();
    await expect(login).toBeVisible();
    expect(
      await query("SELECT user_id FROM team_google_sessions"),
    ).toHaveLength(0);
    subject = "different";
    await login.click();
    await expect(denied).toContainText("approved @avantajprim.com");
    subject = "google-1";
    await page.getByText("Try again").click();
    await login.click();
    await expect(signedIn).toBeVisible();
    await query(
      "UPDATE team_google_sessions SET expires_at=now()-interval '1 second'",
    );
    await page.reload();
    await expect(login).toBeVisible();
    await login.click();
    await expect(signedIn).toBeVisible();
    grants.FL.role = "none";
    await saveMember(email, grants);
    expect(
      await query("SELECT user_id FROM team_google_sessions"),
    ).toHaveLength(0);
    await page.reload();
    await expect(login).toBeVisible();
    await login.click();
    await expect(denied).toContainText("approved @avantajprim.com");
  } finally {
    await browser.close();
    await service.close();
  }
});
