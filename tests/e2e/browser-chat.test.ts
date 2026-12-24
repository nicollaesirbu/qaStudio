import { test } from "node:test";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { expect } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";

test("story chat drives a changing browser, persists Passed, Failed and Blocked with evidence", async () => {
  const target = createServer((req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(
      req.url === "/next"
        ? "<p data-testid=\"result\">Opened</p><button onclick=\"document.querySelector('p').innerText='Saved'\">Save</button>"
        : "<button onclick=\"location.href='/next'\">Open</button>",
    );
  });
  await new Promise<void>((resolve) => target.listen(0, "127.0.0.1", resolve));
  const ids = new Set<string>();
  try {
    await withAIWorkspace(
      async (page) => {
        const stage = page.getByRole("button", {
          name: "FL-901 Test Executor",
          exact: true,
        });
        await stage.click();
        await page
          .getByRole("textbox", { name: "Ask Test Executor about FL-901" })
          .fill("Execute the tests");
        await page.getByRole("button", { name: "Send message" }).click();
        const run = page.getByRole("button", { name: "Execute 3 tests" });
        await page.getByLabel("Target URL").fill(new URL(page.url()).origin);
        await page.getByLabel("Tested build").fill("fixture-12");
        await run.click();
        await expect(
          page.getByText("QA Studio itself cannot be an execution target."),
        ).toBeVisible();
        await page
          .getByLabel("Target URL")
          .fill("http://127.0.0.1:" + (target.address() as any).port);
        const submitted = page.waitForResponse(
          (r) => r.url().endsWith("/browser-runs") && r.ok(),
        );
        await run.click();
        const queued = await submitted;
        const payload = queued.request().postDataJSON();
        const replay = await page.request.post(queued.url(), {
          data: payload,
          headers: { origin: new URL(page.url()).origin },
        });
        expect(await replay.json()).toEqual(await queued.json());
        const results = page.locator(".browserResults");
        await expect(results).toBeVisible();
        await expect(
          results.getByRole("link", { name: "Download report" }),
        ).toHaveCount(3, { timeout: 45000 });
        await page.reload();
        await stage.click();
        await expect(results).toContainText("Passed · 2/2 steps");
        await expect(results).toContainText("Failed · 1/1 steps");
        await expect(results).toContainText("Blocked · 1/1 steps");
        await expect(results).toContainText("fixture-12");
        await expect(results).toHaveCount(1);
        for (const link of await results
          .getByRole("link", { name: "Download report" })
          .all()) {
          const path = (await link.getAttribute("href"))!;
          const id = path.split("/")[3];
          expect(id).toMatch(/^[a-f0-9-]{36}$/);
          ids.add(id);
          const report = await (
            await page.request.get(new URL(path, page.url()).href)
          ).json();
          expect(report.steps[0].evidence).toHaveLength(2);
        }
        await results.getByText("Step 2 · Passed").click();
        const popup = page.waitForEvent("popup");
        await results.getByRole("link", { name: "Screenshot" }).click();
        const image = await popup;
        await expect(image.locator("img")).toBeVisible();
        await image.close();
        await page
          .getByRole("button", { name: "FL-902 Test Executor", exact: true })
          .click();
        await expect(results).toHaveCount(0);
        const foreign = await page.request.post(
          queued.url().replace("FL-901", "FL-902"),
          {
            data: { ...payload, requestKey: randomUUID() },
            headers: { origin: new URL(page.url()).origin },
          },
        );
        expect(foreign.status()).toBe(409);
      },
      {
        analysis: true,
        setup: async (client) => {
          for (const id of ["FL-901", "FL-902"])
            await client.query(
              "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL','owner','Browser case','Test','1')",
              [id],
            );
          for (const [title, steps] of Object.entries({
            Happy: [
              ["Open", "Opened"],
              ["Save", "Saved"],
            ],
            Mismatch: [["Open", "Missing"]],
            Unsupported: [["Invalid", "Blocked"]],
          })) {
            await client.query(
              "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-901',$2,$3,$4)",
              [
                randomUUID(),
                title,
                randomUUID(),
                JSON.stringify(
                  steps.map(([action, expected]) => ({
                    action,
                    expected,
                    data: "",
                  })),
                ),
              ],
            );
          }
        },
      },
    );
  } finally {
    target.close();
    for (const id of ids)
      await rm(".local/evidence/" + id, { recursive: true, force: true });
  }
});
