import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { flowDev } from "../../server/headless-target";
import { functionalHash } from "../../server/domain";
import { withAIWorkspace } from "./support/ai-workspace";

test("reimport retires a versioned manual pass and its automation while keeping history and a fresh execution available", async () => {
  const story = "FL-905",
    id = randomUUID(),
    previous = randomUUID();
  const steps = [
    {
      action: "Inspect the supplied migration record",
      data: "QA-only sample",
      expected: "A complete report is present",
    },
  ];
  const hash = functionalHash(steps);
  await withAIWorkspace(
    async (page) => {
      const origin = new URL(page.url()).origin;
      const headers = { origin };
      const url = origin + "/api/projects/FL";
      const workflow = page.getByRole("region", { name: "Test workflow" });
      const summary = workflow.getByRole("group", { name: "Scope summary" });
      async function open() {
        await page
          .getByRole("button", { name: "Test workflow", exact: true })
          .click();
        await workflow.getByLabel("Flow issue keys").fill(story);
      }
      await open();
      await expect(summary).toContainText("2 passed");
      await expect(summary).toContainText("1 automated");
      await expect(summary).toContainText("2 with browser evidence");
      const reimport = await page.request.post(url + "/sources", {
        headers,
        data: { key: story },
      });
      expect(reimport.ok()).toBe(true);
      expect(await reimport.json()).toMatchObject({
        changed: true,
        revision: "fixture-v1",
      });
      await page.reload();
      await open();
      await expect(summary).toContainText("1 passed");
      await expect(summary).toContainText("0 automated");
      await expect(summary).toContainText("1 with browser evidence");
      await expect(summary).toContainText("1 untested");
      const stories = await (await page.request.get(url + "/stories")).json();
      expect(stories[0].cases.find((c: any) => c.id === id)).toMatchObject({
        verdict: null,
        executionId: null,
        browserEvidence: false,
        automated: false,
        automationState: null,
        sourceChanged: false,
      });
      const csv = await (
        await page.request.get(url + "/stories/" + story + "/cases.csv")
      ).text();
      const line = csv.split("\r\n").find((s) => s.includes(id));
      expect(line).toContain('"Not run"');
      expect(line).not.toContain('"Passed"');
      expect(csv).toContain('"Passed"');
      const stale = await page.request.post(url + "/automations", {
        headers,
        data: {
          executionId: previous,
          category: "wiki",
          requestKey: randomUUID(),
        },
      });
      expect(stale.status()).toBe(409);
      expect((await stale.json()).error).toContain(
        "execution source revision is no longer current",
      );
      await workflow.getByLabel("I reviewed these cases").check();
      const started = page.waitForResponse(
        (r) => r.url().endsWith("/" + story + "/browser-runs") && r.ok(),
      );
      await workflow.getByRole("button", { name: "Run isolated (1)" }).click();
      expect((await started).request().postDataJSON().selection).toEqual([
        { id, revision: 1 },
      ]);
      // The controlled fixture lacks a migration record. The new run must be current
      // even though it stops at the prerequisite check without touching a real target.
      await expect(summary).toContainText("1 blocked", { timeout: 20000 });
      await expect(summary).toContainText("1 passed");
      const runs = await (await page.request.get(url + "/executions")).json();
      expect(runs.find((r: any) => r.id === previous)).toMatchObject({
        verdict: "Passed",
        snapshot: { source_revision: "old" },
      });
      expect(
        runs.find((r: any) => r.case_id === id && r.id !== previous),
      ).toMatchObject({
        verdict: "Blocked",
        snapshot: { source_revision: "fixture-v1" },
      });
    },
    {
      analysis: true,
      webTarget: flowDev,
      setup: async (client) => {
        await client.query(
          "INSERT INTO sources(id,user_id,project,title,body,revision) VALUES($1,'owner','FL','Legacy manual checks','Original','old')",
          [story],
        );
        await client.query(
          "INSERT INTO automation_repositories(user_id,project,local_path) VALUES('owner','FL',$1)",
          [".local/e2e/" + randomUUID()],
        );
        for (const versioned of [true, false]) {
          const caseId = versioned ? id : randomUUID(),
            runId = versioned ? previous : randomUUID();
          const title = versioned
            ? "Legacy migration case"
            : "Unversioned record";
          const snapshot = {
            source_id: story,
            revision: 1,
            source_revision: versioned ? "old" : undefined,
            functional_hash: hash,
            title,
            steps,
          };
          const results = JSON.stringify([
            { step: 1, status: "Passed", evidence: ["step-1.png"] },
          ]);
          await client.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL',$2,$3,$4,$5)",
            [caseId, story, title, hash, JSON.stringify(steps)],
          );
          await client.query(
            "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,$4,'QA','fixture','completed','Passed',$5,$6)",
            [runId, caseId, snapshot, flowDev, results, randomUUID()],
          );
          await client.query(
            "INSERT INTO attempts(id,case_id,functional_hash,verdict,steps,environment,build) VALUES($1,$2,$3,'Passed',$4,'QA','fixture')",
            [runId, caseId, hash, results],
          );
          if (versioned)
            await client.query(
              "INSERT INTO automation_jobs(id,user_id,project,execution_id,case_id,category,state,request_key,snapshot,validation,commit_sha) VALUES($1,'owner','FL',$2,$3,'wiki','committed',$4,$5,$6,$7)",
              [
                randomUUID(),
                runId,
                caseId,
                randomUUID(),
                { execution: { snapshot } },
                { status: "Passed" },
                "a".repeat(40),
              ],
            );
        }
      },
    },
  );
});
