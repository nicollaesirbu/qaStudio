import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { chromium, expect } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";
import {
  inspectKeyConfiguration,
  inspectTaskRows,
  emptyTableText,
  TaskRowsMismatch,
} from "../../server/wiki-task-table";
import {
  persistentTableSteps as steps,
  listTableSteps,
} from "../support/task-table";
test("tester reviews persisted key configuration without claiming rendered rows after reload", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const target = await browser.newPage();
    await target.setContent(
      '<button>Edit</button><div data-issue-table><button aria-label="Task table settings"></button><p>No tasks found for these keys, or you do not have access to them.</p></div><input role="combobox" aria-label="Source" value="List of keys"><input aria-label="Value" value="QS1-1">',
    );
    await inspectKeyConfiguration(target, ["QS1-1"]);
    await target.setContent(
      "<div data-issue-table><span>Tasks · List of keys: QS1-1, QS1-2</span><p>" +
        emptyTableText +
        "</p></div>",
    );
    const missing = await inspectTaskRows(
      target,
      [
        { key: "QS1-1", title: "A" },
        { key: "QS1-2", title: "B" },
      ],
      ["QS1-3"],
    ).then(
      () => null,
      (e) => e,
    );
    expect(missing).toBeInstanceOf(TaskRowsMismatch);
    expect(missing.observed.rendered).toBe(0);
    const caseId = randomUUID(),
      execution = randomUUID(),
      actual =
        "Verified saved key-list configuration independently of row rendering: QS1-1";
    const results = [
      {
        step: 3,
        status: "Passed",
        expected: steps[2].expected,
        actual,
        diagnostics: [actual],
        operations: [
          { role: "editor", view: "tableConfig", item: "QA links", text: "T" },
        ],
        actions: [],
        assertions: [],
        evidence: [],
      },
    ];
    const failed = randomUUID();
    await withAIWorkspace(
      async (page) => {
        const stage = page.getByRole("button", {
          name: "FL-934 Test Executor",
          exact: true,
        });
        await stage.click();
        await page.reload();
        await stage.click();
        const detail = page.locator(".browserResults");
        await detail.getByText("Results and evidence").click();
        await detail.getByText("Step 3 · Passed").click();
        await expect(detail).toContainText(actual);
        await expect(detail).toContainText("independently of table rendering");
        await page.keyboard.press("Escape");
        await page
          .getByRole("button", { name: "FL-935 Test Executor", exact: true })
          .click();
        await detail.getByText("Results and evidence").click();
        await detail.getByText("Step 3 · Failed").click();
        await expect(detail).toContainText(emptyTableText);
      },
      {
        setup: async (client) => {
          await client.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-934','FL','owner','Task table','Test','1')",
          );
          await client.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-934','Task table','v1',$2)",
            [caseId, JSON.stringify(steps)],
          );
          const {
            rows: [message],
          } = await client.query(
            "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL','FL-934','executor','user','/run') RETURNING id",
          );
          await client.query(
            "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','controlled-target','completed','Passed',$4,$5)",
            [
              execution,
              caseId,
              JSON.stringify({
                source_id: "FL-934",
                title: "Task table",
                revision: 1,
                functional_hash: "v1",
                steps,
                chatMessage: message.id,
              }),
              JSON.stringify(results),
              randomUUID(),
            ],
          );
          await client.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-935','FL','owner','Reader table','Test','1')",
          );
          await client.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-935','Reader table','v1',$2)",
            [failed, JSON.stringify(listTableSteps)],
          );
          const {
            rows: [request],
          } = await client.query(
            "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL','FL-935','executor','user','/run') RETURNING id",
          );
          await client.query(
            "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','controlled-target','completed','Failed',$4,$5)",
            [
              randomUUID(),
              failed,
              JSON.stringify({
                source_id: "FL-935",
                title: "Reader table",
                revision: 1,
                functional_hash: "v1",
                steps: listTableSteps,
                chatMessage: request.id,
              }),
              JSON.stringify([
                {
                  step: 3,
                  status: "Failed",
                  actual: missing.message + " " + missing.observed.warning,
                  expected: listTableSteps[2].expected,
                  assertions: [
                    {
                      type: "taskRows",
                      observed: missing.observed,
                      status: "Failed",
                    },
                  ],
                  evidence: [],
                },
              ]),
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
