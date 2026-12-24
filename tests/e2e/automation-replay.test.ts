import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { expect } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";
import { flowReplayExecution } from "../support/flow-replay";
import { generateCase } from "../../server/automation-generator";
import { requireFlowReplay } from "../../server/automation-replay-contract";
import { evidenceRoot } from "../../server/browser-executor";

test("owner reviews isolated Flow replay, queues validation, reopens it and sees legacy replay blocked", async () => {
  const e = flowReplayExecution(),
    legacy = flowReplayExecution(),
    outdated = flowReplayExecution(),
    jobId = randomUUID(),
    committedId = randomUUID(),
    blockedId = randomUUID(),
    commitSha = "a".repeat(40),
    earlierValidation = {
      status: "Passed",
      checks: [
        {
          name: "independent",
          passed: 1,
          failed: 0,
          skipped: 0,
          ownership: { attempts: 1, cleanup: "Verified absent" },
        },
      ],
      validatedAt: "2026-12-24T00:00:00Z",
      filesHash: "original-proof",
    };
  legacy.snapshot.title = "Legacy Wiki role recording";
  outdated.snapshot.title = "Outdated analyzed source";
  outdated.snapshot.source_revision = "older";
  delete legacy.results[1].replay;
  const root = resolve(evidenceRoot(), e.id),
    generated = generateCase(e, requireFlowReplay(e).plan, "wiki", []);
  await mkdir(root, { recursive: true });
  try {
    for (const r of e.results) {
      const record = r.replay.cleanup
        ? {
            step: r.step,
            inventory: r.assertions[0].observed,
            replay: r.replay,
          }
        : {
            step: r.step,
            dom: [],
            actions: r.actions,
            assertions: r.assertions,
            replay: r.replay,
            operations: r.operations,
          };
      await writeFile(
        resolve(root, `step-${r.step}.json`),
        JSON.stringify(record),
      );
      if (!r.replay.cleanup) {
        const png = Buffer.alloc(110);
        Buffer.from("89504e470d0a1a0a", "hex").copy(png);
        await writeFile(resolve(root, `step-${r.step}.png`), png);
      }
    }
    await writeFile(
      resolve(root, "inventory.json"),
      JSON.stringify(e.results[0].fixtures),
    );
    await withAIWorkspace(
      async (page) => {
        await page
          .getByRole("button", { name: "Test Automation", exact: true })
          .click();
        await page
          .getByRole("button", {
            name: new RegExp("Wiki role replay.*" + jobId),
          })
          .click();
        await expect(
          page.getByText(
            "The Flow/Atlas adapter replays ordered role operations",
            { exact: false },
          ),
        ).toBeVisible();
        await page
          .getByText("src/fixtures/flow-atlas-contract.ts", { exact: true })
          .click();
        await expect(
          page
            .locator(".code-preview")
            .filter({ hasText: "QA_FLOW_REPLAY_TOKEN" }),
        ).toBeVisible();
        await page
          .getByText("docs/flow-atlas-replay.md", { exact: true })
          .click();
        await expect(
          page
            .locator(".code-preview")
            .filter({ hasText: "standalone `npm test`" }),
        ).toBeVisible();
        await page.getByText(generated.specPath, { exact: true }).click();
        await expect(
          page
            .locator(".code-preview")
            .filter({ hasText: "sourceStep: data.sourceSteps[0]" }),
        ).toBeVisible();
        const validate = page.getByRole("button", {
          name: "Validate generated tests",
          exact: true,
        });
        await expect(validate).toBeDisabled();
        await page
          .getByLabel(
            "I reviewed the generated steps, data, locators and every expected result.",
          )
          .check();
        await page
          .getByLabel(
            "I authorize fresh isolated Flow/Atlas fixtures and verified cleanup for repeated validation.",
          )
          .check();
        await validate.click();
        await expect(page.locator(".execution-detail")).toContainText(
          "queued_validate",
        );
        await page.reload();
        await page
          .getByRole("button", { name: "Test Automation", exact: true })
          .click();
        await page
          .getByRole("button", {
            name: new RegExp("Wiki role replay.*" + jobId),
          })
          .click();
        await expect(page.locator(".execution-detail")).toContainText(
          "queued_validate",
        );
        for (const revalidationId of [committedId, blockedId]) {
          await page
            .getByRole("button", {
              name: new RegExp("Wiki role replay.*" + revalidationId),
            })
            .click();
          await expect(page.locator(".execution-detail")).toContainText(
            commitSha,
          );
          await page
            .getByLabel(
              "I reviewed the generated steps, data, locators and every expected result.",
            )
            .check();
          await page
            .getByLabel(
              "I authorize fresh isolated Flow/Atlas fixtures and verified cleanup for repeated validation.",
            )
            .check();
          const saved = page.waitForResponse(
            (r) =>
              r
                .url()
                .endsWith("/automations/" + revalidationId + "/validate") &&
              r.request().method() === "POST",
          );
          await page
            .getByRole("button", {
              name: "Revalidate generated tests",
              exact: true,
            })
            .click();
          const record = await (await saved).json();
          expect(record.state).toBe("queued_validate");
          expect(record.commit_sha).toBe(commitSha);
          expect(record.validation.status).toBe("Pending");
          expect(record.validation.history[0]).toEqual(earlierValidation);
          await page.reload();
          await page
            .getByRole("button", { name: "Test Automation", exact: true })
            .click();
          await page
            .getByRole("button", {
              name: new RegExp("Wiki role replay.*" + revalidationId),
            })
            .click();
          await page.getByText(/^Previous validation results/).click();
          await expect(page.locator(".execution-detail")).toContainText(
            "2026-12-24T00:00:00Z",
          );
          await expect(page.locator(".execution-detail")).toContainText(
            "Cleanup: Verified absent",
          );
          await expect(page.locator(".execution-detail")).toContainText(
            commitSha,
          );
        }
        await page
          .getByRole("combobox", { name: /^Passed execution/ })
          .selectOption(legacy.id);
        await page
          .getByRole("button", { name: "Generate automation", exact: true })
          .click();
        await expect(page.getByRole("alert")).toContainText(
          "Rerun this fixture case to capture the ordered Flow/Atlas replay receipt.",
        );
        await page
          .getByRole("button", { name: "Dismiss", exact: true })
          .click();
        await page
          .getByRole("combobox", { name: /^Passed execution/ })
          .selectOption(outdated.id);
        await page
          .getByRole("button", { name: "Generate automation", exact: true })
          .click();
        await expect(page.getByRole("alert")).toContainText(
          "The analyzed source revision is no longer current",
        );
        await expect(
          page.getByRole("button", {
            name: "Push automation branch",
            exact: true,
          }),
        ).toHaveCount(0);
      },
      {
        setup: async (client) => {
          await client.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-901','FL','owner','Wiki role replay','Controlled automation E2E fixture','1')",
          );
          for (const run of [e, legacy, outdated]) {
            await client.query(
              "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps,analysis_origin) VALUES($1,'owner','FL','FL-901',$2,$3,$4,$5)",
              [
                run.case_id,
                run.snapshot.title,
                run.snapshot.functional_hash,
                JSON.stringify(run.snapshot.steps),
                JSON.stringify({ revision: run.snapshot.source_revision }),
              ],
            );
            await client.query(
              "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,plan,results,request_key) VALUES($1,'owner','FL',$2,$3,$4,'QA',$5,'completed','Passed',$6,$7,$8)",
              [
                run.id,
                run.case_id,
                JSON.stringify(run.snapshot),
                run.target,
                run.build,
                JSON.stringify(run.plan),
                JSON.stringify(run.results),
                randomUUID(),
              ],
            );
            await client.query(
              "INSERT INTO attempts(id,case_id,functional_hash,verdict,steps,environment,build) VALUES($1,$2,$3,'Passed',$4,'QA',$5)",
              [
                run.id,
                run.case_id,
                run.snapshot.functional_hash,
                JSON.stringify(run.results),
                run.build,
              ],
            );
          }
          const repository = {
            local_path: resolve(".local/e2e/managed-" + jobId),
            base_branch: "main",
            remote_url: null,
          };
          await client.query(
            "INSERT INTO automation_repositories(user_id,project,local_path) VALUES('owner','FL',$1)",
            [repository.local_path],
          );
          await client.query(
            "INSERT INTO automation_jobs(id,user_id,project,execution_id,case_id,category,state,request_key,snapshot,files,manifest,repository) VALUES($1,'owner','FL',$2,$3,'wiki','ready',$4,$5,$6,$7,$8)",
            [
              jobId,
              e.id,
              e.case_id,
              randomUUID(),
              JSON.stringify({ execution: e }),
              JSON.stringify(generated.files),
              JSON.stringify({ provenance: generated.provenance }),
              JSON.stringify(repository),
            ],
          );
          for (const [savedId, state] of [
            [committedId, "committed"],
            [blockedId, "blocked"],
          ]) {
            const verification =
              state === "committed"
                ? earlierValidation
                : {
                    status: "Failed",
                    checks: [],
                    history: [earlierValidation],
                    runId: randomUUID(),
                    reviewedAt: "2026-12-24T01:00:00Z",
                  };
            await client.query(
              "INSERT INTO automation_jobs(id,user_id,project,execution_id,case_id,category,state,request_key,snapshot,files,manifest,repository,commit_sha,validation) VALUES($1,'owner','FL',$2,$3,'wiki',$4,$5,$6,$7,$8,$9,$10,$11)",
              [
                savedId,
                e.id,
                e.case_id,
                state,
                randomUUID(),
                JSON.stringify({ execution: e }),
                JSON.stringify(generated.files),
                JSON.stringify({ provenance: generated.provenance }),
                JSON.stringify(repository),
                commitSha,
                JSON.stringify(verification),
              ],
            );
          }
        },
      },
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
