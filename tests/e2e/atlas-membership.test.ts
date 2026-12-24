import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { expect } from "@playwright/test";
import { encodeField } from "../../server/atlas-fixtures";
import { membershipTarget } from "../support/atlas-membership";
import { withAIWorkspace } from "./support/ai-workspace";

test("QA Studio preserves verified Atlas membership and explains a blocked watcher readback after reload", async () => {
  async function readback(unexpected: boolean) {
    const { atlas, checks, writes, records } = membershipTarget((fields) => {
      if (unexpected) fields.watcherIds = encodeField(["outside-account"]);
    });
    let verdict = "Passed";
    try {
      await atlas.prepare(
        [{ title: "Owned", section: "", restricted: false }],
        new AbortController().signal,
      );
    } catch (error) {
      expect(String(error)).toContain("watcher field");
      verdict = "Blocked";
    } finally {
      await atlas.cleanup();
    }
    expect(verdict).toEqual(unexpected ? "Blocked" : "Passed");
    expect(writes).toEqual(unexpected ? ["spaces"] : ["spaces", "pages"]);
    expect(records.size).toBe(0);
    expect(atlas.spaces[0].cleanup).toBe("Verified absent");
    const source = unexpected ? "FL-918" : "FL-917";
    const expected =
      "Only the two QA accounts are members with the declared roles and there are no watchers.";
    const steps = [
      {
        action: "Prepare isolated Wiki fixtures",
        data: "Owned page, QA admin and viewer.",
        expected,
      },
    ];
    const results = [
      {
        step: 1,
        status: verdict,
        expected,
        actual: checks[0],
        diagnostics: checks,
        actions: [],
        operations: [],
        assertions: [],
        evidence: [],
        fixtures: { checks, atlas: atlas.spaces },
      },
    ];
    return { source, verdict, steps, results, unexpected };
  }
  const examples = await Promise.all([readback(false), readback(true)]);
  await withAIWorkspace(
    async (page) => {
      for (const { source, verdict, results, unexpected } of examples) {
        await page.reload();
        await page
          .getByRole("button", { name: source + " Test Executor", exact: true })
          .click();
        const detail = page.locator(".browserResults");
        await expect(detail).toContainText(
          unexpected
            ? "0 Passed · 0 Failed · 1 Blocked"
            : "1 Passed · 0 Failed · 0 Blocked",
        );
        await detail.getByText("Results and evidence").click();
        await detail.getByText("Step 1 · " + verdict).click();
        await expect(detail).toContainText(
          unexpected
            ? "a nonempty or unrecognized watcher field is present"
            : "QA-only membership verified for Atlas space",
        );
        await expect(detail).not.toContainText("outside-account");
        const href = await detail
          .getByRole("link", { name: "Download report" })
          .getAttribute("href");
        const report = await (
          await page.request.get(new URL(href!, page.url()).href)
        ).json();
        expect(report.steps[0].diagnostics).toEqual(results[0].diagnostics);
        expect(JSON.stringify(report)).not.toMatch(
          /outside-account|fixture-reader-uid|fixture-owner-uid/,
        );
      }
    },
    {
      setup: async (client) => {
        for (const { source, verdict, steps, results } of examples) {
          const id = randomUUID();
          await client.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL','owner','Membership','Test','1')",
            [source],
          );
          await client.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL',$2,'Membership',$3,$4)",
            [id, source, source, JSON.stringify(steps)],
          );
          const {
            rows: [message],
          } = await client.query(
            "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL',$1,'executor','user','/run') RETURNING id",
            [source],
          );
          await client.query(
            "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','controlled-target','completed',$4,$5,$6)",
            [
              randomUUID(),
              id,
              JSON.stringify({
                source_id: source,
                title: "Membership",
                revision: 1,
                functional_hash: source,
                steps,
                chatMessage: message.id,
              }),
              verdict,
              JSON.stringify(results),
              randomUUID(),
            ],
          );
        }
      },
    },
  );
});
