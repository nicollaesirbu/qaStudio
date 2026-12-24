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
        : '<meta name="app-version" content="fixture-12">' +
            "<button onclick=\"location.href='/next'\">Open</button>",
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
        await expect(page.getByText("Run in browser")).toHaveCount(0);
        const submitted = page.waitForResponse(
          (r) => r.url().endsWith("/browser-runs") && r.ok(),
        );
        await page.getByRole("button", { name: "Send message" }).click();
        await expect(page.getByLabel("Target URL")).toHaveCount(0);
        const queued = await submitted;
        const payload = queued.request().postDataJSON();
        expect(Object.keys(payload).sort()).toEqual(["message", "requestKey"]);
        const replay = await page.request.post(queued.url(), {
          data: payload,
          headers: { origin: new URL(page.url()).origin },
        });
        expect(await replay.json()).toEqual(await queued.json());
        const results = page.locator(".browserResults");
        await expect(results).toBeVisible();
        await expect(results).toContainText("1 Passed · 1 Failed · 1 Blocked", {
          timeout: 45000,
        });
        await expect(results.getByText("Step 2 · Passed")).toBeHidden();
        await page.reload();
        await stage.click();
        await expect(results).toContainText("1 not run · Needs clarification");
        await results.getByText("Results and evidence").click();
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
        const empty = page.getByRole("textbox", {
          name: "Ask Test Executor about FL-902",
        });
        await empty.fill("Rulează testele");
        await empty.press("Enter");
        await expect(
          page.getByText("Blocked — this story has no saved cases."),
        ).toBeVisible();
      },
      {
        analysis: true,
        webTarget: "http://127.0.0.1:" + (target.address() as any).port,
        setup: async (client) => {
          for (const id of ["FL-901", "FL-902"])
            await client.query(
              "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL','owner','Browser case','Test','1')",
              [id],
            );
          await client.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps,needs_clarification) VALUES($1,'owner','FL','FL-901','Unclear',$2,'[]',true)",
            [randomUUID(), randomUUID()],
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

test("executor chat repairs a duplicate label, replans around a modal and retains the action history", async () => {
  const target = createServer((_req, res) => {
    res.setHeader("Content-Type", "text/html");
    res.end(`<input role="combobox" aria-label="Search work items"><div hidden role="listbox" aria-label="Search work items"></div>
 <button onclick="document.querySelector('dialog').showModal()">Open</button>
 <button onclick="document.body.innerHTML='Wrong control'">Background</button>
 <dialog role="dialog"><button onclick="document.querySelector('p').innerText=document.querySelector('input').value;this.closest('dialog').close()">Confirm</button></dialog>
 <h1><button aria-label="Edit Summary"><span>Search result</span></button></h1><p data-testid="result">Waiting</p><span>T-OPEN</span>`);
  });
  await new Promise<void>((r) => target.listen(0, "127.0.0.1", r));
  let id = "",
    retryId = "";
  try {
    await withAIWorkspace(
      async (page) => {
        const stage = page.getByRole("button", {
          name: "FL-901 Test Executor",
          exact: true,
        });
        await stage.click();
        const composer = page.getByRole("textbox", {
          name: "Ask Test Executor about FL-901",
        });
        await composer.fill("/run");
        await expect(
          page.getByText(/Codex receives page observations/),
        ).toBeVisible();
        await composer.press("Enter");
        const results = page.locator(".browserResults");
        await expect(results).toContainText("1 Passed · 0 Failed · 0 Blocked", {
          timeout: 45000,
        });
        await page.reload();
        await stage.click();
        await results.getByText("Results and evidence").click();
        await results.getByText("Step 1 · Passed").click();
        await expect(results).toContainText("Label matched 2 elements");
        await expect(results).toContainText("dialog blocks");
        await expect(results).toContainText(
          "Verified the same exact visible title",
        );
        await expect(results).toContainText("masked viewport observations");
        const href = await results
          .getByRole("link", { name: "Download report" })
          .getAttribute("href");
        id = href!.split("/")[3];
        const report = await (
          await page.request.get(new URL(href!, page.url()).href)
        ).json();
        expect(report.steps[0].actions.map((a: any) => a.locator.name)).toEqual(
          ["Search work items", "Open", "Confirm"],
        );
        expect(report.steps[0].scripts.map((s: any) => s.completed)).toEqual([
          2, 0, 1,
        ]);
        expect(report.steps[0].visualTurns).toBe(5);
        await expect(results).toContainText("Ambiguous assertion locator");
        await results
          .getByRole("button", { name: "Run this case again" })
          .click();
        await expect(results).toHaveCount(2);
        await expect(results.last()).toContainText(
          "1 Passed · 0 Failed · 0 Blocked",
          { timeout: 45000 },
        );
        await results.last().getByText("Results and evidence").click();
        const nextPath = await results
          .last()
          .getByRole("link", { name: "Download report" })
          .getAttribute("href");
        retryId = nextPath!.split("/")[3];
        expect(retryId).not.toBe(id);
        const nextReport = await (
          await page.request.get(new URL(nextPath!, page.url()).href)
        ).json();
        expect(nextReport.case.retryOf).toBe(id);
        expect(nextReport.case.id).toBe(report.case.id);
        expect(nextReport.case.functional_hash).toBe(
          report.case.functional_hash,
        );
        await expect(results.first()).toContainText("1 Passed");
      },
      {
        analysis: true,
        webTarget: "http://127.0.0.1:" + (target.address() as any).port,
        setup: async (c) => {
          await c.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-901','FL','owner','Search','Test','1')",
          );
          await c.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-901','Recover search',$2,$3)",
            [
              randomUUID(),
              randomUUID(),
              JSON.stringify([
                {
                  action: "Recover search",
                  data: "T-OPEN",
                  expected: "T-OPEN",
                },
              ]),
            ],
          );
        },
      },
    );
  } finally {
    target.close();
    for (const key of [id, retryId])
      if (/^[a-f0-9-]{36}$/.test(key))
        await rm(".local/evidence/" + key, { recursive: true, force: true });
  }
});
