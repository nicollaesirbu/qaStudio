import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { chromium, expect } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";
import { verifyComparison } from "../../server/wiki-history-checks";
import { historyCases } from "../support/history-cases";
test("tester reviews the observed addition and unchanged-text outcome after reopening QA Studio", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const target = await browser.newPage();
    await target.setContent(
      '<div role="dialog"><p>Version 1 → version 3</p><div data-diff="same">First text</div><div data-diff="added" style="background:lightgreen">+ Second text</div><div data-diff="added" style="background:lightgreen">+ Third text</div></div>',
    );
    const steps = historyCases[0].steps,
      proof: string[] = [];
    await verifyComparison(target.getByRole("dialog"), steps[1], proof);
    const caseId = randomUUID(),
      execution = randomUUID(),
      results = [
        {
          step: 2,
          status: "Passed",
          expected: steps[1].expected,
          actual: proof[0],
          diagnostics: proof,
          operations: [
            { role: "editor", view: "compareVersions", item: "QA sample" },
          ],
          actions: [],
          assertions: [],
          evidence: [],
        },
      ];
    await withAIWorkspace(
      async (page) => {
        const stage = page.getByRole("button", {
          name: "FL-954 Test Executor",
          exact: true,
        });
        await stage.click();
        await page.reload();
        await stage.click();
        const detail = page.locator(".browserResults");
        await detail.getByText("Results and evidence").click();
        await detail.getByText("Step 2 · Passed").click();
        await expect(detail).toContainText(proof[0]);
        await expect(detail).toContainText(
          'Unchanged "First text" is not marked as added.',
        );
      },
      {
        setup: async (client) => {
          await client.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-954','FL','owner','History comparison','Test','1')",
          );
          await client.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-954','History comparison','v1',$2)",
            [caseId, JSON.stringify(steps)],
          );
          const {
            rows: [message],
          } = await client.query(
            "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL','FL-954','executor','user','/run') RETURNING id",
          );
          await client.query(
            "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','controlled-target','completed','Passed',$4,$5)",
            [
              execution,
              caseId,
              JSON.stringify({
                source_id: "FL-954",
                title: "History comparison",
                revision: 1,
                functional_hash: "v1",
                steps,
                chatMessage: message.id,
              }),
              JSON.stringify(results),
              randomUUID(),
            ],
          );
        },
      },
    );
  } finally {
    await browser.close();
  }
});
