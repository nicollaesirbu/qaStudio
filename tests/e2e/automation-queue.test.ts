import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import pg from "pg";
import { expect } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";
import { flowReplayExecution } from "../support/flow-replay";
import { claimAutomationJob } from "../../server/automation-queue";

test("two independent owned replay validations claim atomically and the persisted queue survives UI reload", async () => {
  const executions = Array.from({ length: 4 }, () => flowReplayExecution());
  const jobs = [
    { id: randomUUID(), execution: executions[0], state: "validating" },
    { id: randomUUID(), execution: executions[0], state: "queued_validate" },
    { id: randomUUID(), execution: executions[1], state: "validating" },
    { id: randomUUID(), execution: executions[2], state: "queued_validate" },
    { id: randomUUID(), execution: executions[3], state: "queued_validate" },
  ];
  await withAIWorkspace(
    async (page) => {
      for (let visit = 0; visit < 2; visit++) {
        if (visit) await page.reload();
        await page
          .getByRole("button", { name: "Test Automation", exact: true })
          .click();
        for (const job of jobs) {
          const row = page.getByRole("button", {
            name: new RegExp(job.id),
          });
          await expect(row).toContainText(job.state);
          await row.click();
          await expect(page.locator(".execution-detail")).toContainText(
            job.state,
          );
        }
      }
    },
    {
      setup: async (client) => {
        const repository = {
          local_path: resolve(".local/e2e/queue-" + randomUUID()),
          base_branch: "main",
          remote_url: null,
        };
        await client.query(
          "INSERT INTO automation_repositories(user_id,project,local_path) VALUES('owner','FL',$1)",
          [repository.local_path],
        );
        await client.query(
          "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-901','FL','owner','Owned queue fixture','Disposable queue test','1')",
        );
        for (const [index, execution] of executions.entries()) {
          execution.snapshot.title = `Owned queue scenario ${index + 1}`;
          execution.snapshot.ownedOnly = index !== 3;
          await client.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-901',$2,$3,$4)",
            [
              execution.case_id,
              execution.snapshot.title,
              execution.snapshot.functional_hash,
              JSON.stringify(execution.snapshot.steps),
            ],
          );
          await client.query(
            "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,plan,results,request_key) VALUES($1,'owner','FL',$2,$3,$4,'QA',$5,'completed','Passed',$6,$7,$8)",
            [
              execution.id,
              execution.case_id,
              JSON.stringify(execution.snapshot),
              execution.target,
              execution.build,
              JSON.stringify(execution.plan),
              JSON.stringify(execution.results),
              randomUUID(),
            ],
          );
        }
        for (const [index, job] of jobs.entries()) {
          await client.query(
            "INSERT INTO automation_jobs(id,user_id,project,execution_id,case_id,category,state,request_key,snapshot,manifest,repository,updated_at) VALUES($1,'owner','FL',$2,$3,'wiki','queued_validate',$4,$5,$6,$7,now()-interval '10 seconds'+$8*interval '1 millisecond')",
            [
              job.id,
              job.execution.id,
              job.execution.case_id,
              randomUUID(),
              JSON.stringify({ execution: job.execution }),
              JSON.stringify({
                provenance:
                  index === 4
                    ? { adapter: "legacy" }
                    : {
                        adapter: "flow-atlas-host-v1",
                        stepContractVersion: 1,
                      },
              }),
              JSON.stringify(repository),
              index,
            ],
          );
        }
        // Every worker connection targets only withAIWorkspace's disposable DB.
        const database = (
          await client.query("SELECT current_database() AS name")
        ).rows[0].name as string;
        assert.match(database, /^qa_ai_e2e_[a-f0-9]+$/);
        const url = new URL(process.env.DATABASE_URL!);
        url.pathname = "/" + database;
        const pool = new pg.Pool({ connectionString: url.href, max: 3 });
        try {
          const claim = async () => {
            const conn = await pool.connect();
            try {
              await conn.query("BEGIN");
              const job = await claimAutomationJob(conn);
              await conn.query("COMMIT");
              return job;
            } catch (error) {
              await conn.query("ROLLBACK");
              throw error;
            } finally {
              conn.release();
            }
          };
          // Three independent connections race; the advisory lock admits only
          // two different cases and must skip the earlier same-case submission.
          const claims = await Promise.all([claim(), claim(), claim()]);
          const claimed = claims.filter((job) => job !== undefined);
          assert.deepEqual(
            claimed.map((job) => job.id).sort(),
            [jobs[0].id, jobs[2].id].sort(),
          );
          assert.ok(claimed.every((job) => job.active === "validating"));
          assert.equal(claims.filter((job) => job === undefined).length, 1);
          // With one slot available, an unowned legacy job still cannot join
          // the active owned job. Roll back this control so UI sees the original queue.
          const conn = await pool.connect();
          try {
            await conn.query("BEGIN");
            await conn.query(
              "UPDATE automation_jobs SET state='completed' WHERE id=ANY($1::uuid[])",
              [[jobs[2].id, jobs[3].id]],
            );
            assert.equal(await claimAutomationJob(conn), undefined);
          } finally {
            await conn.query("ROLLBACK");
            conn.release();
          }
          const saved = (
            await client.query("SELECT id,state FROM automation_jobs")
          ).rows;
          assert.equal(saved.length, jobs.length);
          for (const job of jobs) {
            assert.equal(
              saved.find((row) => row.id === job.id)?.state,
              job.state,
            );
          }
        } finally {
          await pool.end();
        }
      },
    },
  );
});
