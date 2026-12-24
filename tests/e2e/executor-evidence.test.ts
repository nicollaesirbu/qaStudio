import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";

test("the owner sees role and cleanup evidence after reopening a partially completed run", async () => {
  const id = randomUUID(),
    caseId = randomUUID(),
    source = "FL-901";
  const expected = "The reader can see a task in the saved table.";
  const observation =
    "Atlas saved the task table but could not resolve the verified Flow task QS1-1.";
  const receipt = "Cleanup incomplete. Inspect inventory.";
  const review = [
    {
      step: 1,
      status: "Blocked",
      expected,
      actual: observation,
      cleanup: receipt,
      evidence: [],
      diagnostics: ["reader opened QS1-1 (panel)", observation],
      fixtures: { flow: { key: "QS1", cleanup: "Unverified" } },
      operations: [{ view: "table", role: "editor", item: "Page", task: "T" }],
    },
  ];
  await withAIWorkspace(
    async (page) => {
      const stage = page.getByRole("button", {
        name: source + " Test Executor",
        exact: true,
      });
      await stage.click();
      const results = page.locator(".browserResults");
      await expect(results).toContainText("0 Passed · 0 Failed · 1 Blocked");
      await page.reload();
      await stage.click();
      await results.getByText("Results and evidence").click();
      await expect(results).toContainText(receipt);
      await results.getByText("Step 1 · Blocked").click();
      await expect(results).toContainText("reader opened QS1-1 (panel)");
      await expect(results).toContainText(expected);
      await expect(results).toContainText(observation);
      const href = await results
        .getByRole("link", { name: "Download report" })
        .getAttribute("href");
      expect(href).toBe("/api/executions/" + id + "/report");
      const report = await (
        await page.request.get(new URL(href!, page.url()).href)
      ).json();
      expect(report.steps).toEqual(review);
      expect(report.automationLocators).toEqual([]);
      const json = await results
        .getByRole("link", { name: "Run data (JSON)" })
        .getAttribute("href");
      const data = await (
        await page.request.get(new URL(json!, page.url()).href)
      ).json();
      expect(data[0].rows[1][6]).toBe("Blocked");
      expect(data[1].rows[1][6]).toBe(observation);
      expect(data[2].rows[1][2]).toBe("editor");
      const download = page.waitForEvent("download", { timeout: 15000 });
      await results.getByRole("link", { name: "Download Excel" }).click();
      const file = await download;
      expect(file.suggestedFilename()).toMatch(
        /^QA_Test_Execution_FL-901_\d+\.xlsx$/,
      );
      expect(await file.failure()).toBeNull();
    },
    {
      setup: async (client) => {
        const steps = [
          { action: "Save task table", data: "T on Page", expected },
        ];
        await client.query(
          "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL','owner','Task table','Test','1')",
          [source],
        );
        await client.query(
          "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL',$2,'Task table','v1',$3)",
          [caseId, source, JSON.stringify(steps)],
        );
        const {
          rows: [message],
        } = await client.query(
          "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL',$1,'executor','user','/run') RETURNING id",
          [source],
        );
        await client.query(
          "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','fixture','completed','Blocked',$4,$5)",
          [
            id,
            caseId,
            JSON.stringify({
              source_id: source,
              title: "Task table",
              revision: 1,
              functional_hash: "v1",
              steps,
              chatMessage: message.id,
              chatExcluded: 0,
            }),
            JSON.stringify(review),
            randomUUID(),
          ],
        );
      },
    },
  );
});
