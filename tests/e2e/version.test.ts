import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { chromium, expect } from "@playwright/test";
import manifest from "../../package.json" with { type: "json" };
import { buildApp } from "../../server/app";
import { db, query } from "../../server/db";

test("the release stays above QA Studio across navigation and a mobile reload", async () => {
  const user = "version-" + randomUUID();
  const session = randomUUID();
  const app = await buildApp();
  try {
    await query(
      "INSERT INTO users(id,email,name) VALUES($1,$2,'Version tester')",
      [user, user + "@example.test"],
    );
    await query("INSERT INTO memberships VALUES($1,'FL','tester')", [user]);
    await query(
      "INSERT INTO sessions VALUES($1,$2,now()+interval '10 minutes')",
      [session, user],
    );
    const url = await app.listen({ host: "127.0.0.1", port: 0 });
    const browser = await chromium.launch({
      channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
    });
    try {
      const page = await browser.newPage({
        viewport: { width: 1440, height: 900 },
      });
      await page
        .context()
        .addCookies([{ name: "session", value: session, url }]);
      const home = page.getByRole("link", { name: "QA Studio home" });
      const label = "v" + manifest.version;
      const version = home.getByText(label, { exact: true });
      const name = home.getByText("QA Studio", { exact: true });
      async function checkBrand() {
        await expect(version).toBeInViewport({ ratio: 1 });
        await expect(name).toBeVisible();
        await expect
          .poll(async () => {
            const [v, title] = await Promise.all([
              version.boundingBox(),
              name.boundingBox(),
            ]);
            return (
              !!v &&
              !!title &&
              v.y + v.height <= title.y &&
              Math.abs(v.x - title.x) < 1
            );
          })
          .toBe(true);
      }
      await page.goto(url);
      await expect(
        page.getByRole("heading", { name: "User stories" }),
      ).toBeVisible();
      await checkBrand();
      expect(
        (await (await page.request.get(url + "/api/config")).json()).version,
      ).toBe(manifest.version);
      await page.getByRole("button", { name: "Connections" }).click();
      await expect(
        page.getByText("QA Studio " + label + " / Persistent local workspace"),
      ).toBeVisible();
      await checkBrand();
      await page.setViewportSize({ width: 360, height: 780 });
      await home.click();
      await expect(
        page.getByRole("heading", { name: "User stories" }),
      ).toBeVisible();
      await checkBrand();
    } finally {
      await browser.close();
    }
  } finally {
    await app.close();
    await query("DELETE FROM sessions WHERE user_id=$1", [user]);
    await query("DELETE FROM memberships WHERE user_id=$1", [user]);
    await query("DELETE FROM users WHERE id=$1", [user]);
    await db.end();
  }
});
