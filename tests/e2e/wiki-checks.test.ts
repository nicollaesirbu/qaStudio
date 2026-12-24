import { check, observationTarget } from "../../server/browser-executor";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { withAIWorkspace } from "./support/ai-workspace";
import { inspectManualView, savedTable } from "../../server/wiki-checks";

test("the executor shows the verified table reference, warning and missing controls for both views after reload", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  const execution = randomUUID(),
    caseId = randomUUID();
  const steps = [
    { action: "Save a table", data: "T", expected: "One table relationship" },
    { action: "Unlink a page", data: "Notes", expected: "Link is removed" },
  ];
  try {
    const atlas = await browser.newPage(),
      flow = await browser.newPage();
    const path = "/tasks/QS1-1";
    await atlas.route("**/*", (r) =>
      r.fulfill({ contentType: "text/html", body: "<main>Task</main>" }),
    );
    await atlas.goto("https://ap-wiki-dev.web.app" + path);
    const origin = observationTarget(atlas, "https://intra-hub-dev.web.app/", {
      owns: (p) => p === atlas,
    });
    await check(atlas, { type: "url", path }, origin);
    await atlas.setContent(
      "<div data-issue-table><p>Tasks · List of keys: QS1-1</p><p>No tasks found for these keys, or you do not have access to them.</p></div><div data-task-wiki-pages><button>Unlink Notes</button></div>",
    );
    const read = async () => [{ key: "QS1-1", source: "auto" }];
    const table = await savedTable(atlas, "QS1-1", read, steps[0]);
    expect(table?.row).toBe(false);
    expect(table?.warning).toContain("could not resolve");
    expect(
      await savedTable(atlas, "QS1-1", read, {
        ...steps[0],
        expected: "The task row is visible.",
      }),
    ).toBeUndefined();
    await expect(
      savedTable(
        atlas,
        "QS1-1",
        async () => {
          throw Error("Missing access");
        },
        steps[0],
      ),
    ).rejects.toThrow("Missing access");
    const checks: NonNullable<Awaited<ReturnType<typeof inspectManualView>>>[] =
      [];
    for (const view of ["panel", "full"] as const) {
      await flow.setContent(
        '<main><div data-testid="issue-panel"><button aria-label="Edit Summary">T-UNLINK-R</button><div data-testid="atlas-pages"><a href="#notes">Notes</a></div><button data-testid="issue-add-menu" onclick="add.hidden=!add.hidden">Add</button><button aria-label="More actions" onclick="more.hidden=!more.hidden">More</button><div role="menu" id="add" hidden><button role="menuitem">Linked work item</button></div><div role="menu" id="more" hidden><button role="menuitem">Clone</button></div><button onclick="dlg.showModal()">Link work item</button><dialog id="dlg" aria-label="Link work item"><input aria-label="Work item"><button onclick="dlg.close()">Close dialog</button></dialog></div></main><script>document.onkeydown=e=>{if(e.key==="Escape"){add.hidden=true;more.hidden=true}}</script>',
      );
      const target = { title: "Notes", unlink: true, task: "T", view };
      const observed = await inspectManualView(flow, atlas, target, "QS1-1");
      expect(observed?.missing).toBe("Unlink page");
      checks.push(observed!);
      await flow
        .getByTestId("atlas-pages")
        .evaluate((el) => el.append(document.createElement("button")));
      expect(
        await inspectManualView(flow, atlas, target, "QS1-1"),
      ).toBeUndefined();
    }
    const observations = [
      {
        step: 1,
        status: "Passed",
        expected: steps[0].expected,
        actual: table!.header,
        diagnostics: [table!.warning],
        evidence: [],
      },
      {
        step: 2,
        status: "Failed",
        expected: steps[1].expected,
        actual: "Required control unavailable",
        diagnostics: checks.map(
          (c) => c.view + " — " + c.missing + " unavailable in Flow",
        ),
        assertions: checks.map((observed) => ({
          type: "manualPageActionAvailable",
          observed,
          status: "Failed",
        })),
        evidence: [],
      },
    ];
    await withAIWorkspace(
      async (page) => {
        const stage = page.getByRole("button", {
          name: "FL-915 Test Executor",
          exact: true,
        });
        await stage.click();
        const results = page.locator(".browserResults");
        await expect(results).toContainText("0 Passed · 1 Failed · 0 Blocked");
        await page.reload();
        await stage.click();
        await results.getByText("Results and evidence").click();
        await results.getByText("Step 1 · Passed").click();
        await expect(
          results.getByText(/Atlas could not resolve/),
        ).toBeVisible();
        await results.getByText("Step 2 · Failed").click();
        for (const c of checks)
          await expect(
            results.getByText(c.view + " — Unlink page unavailable in Flow"),
          ).toBeVisible();
        const report = await (
          await page.request.get(
            new URL("/api/executions/" + execution + "/report", page.url())
              .href,
          )
        ).json();
        expect(report.steps[1].assertions.map((a: any) => a.observed)).toEqual(
          checks,
        );
      },
      {
        setup: async (c) => {
          await c.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-915','FL','owner','Wiki pages','Test','1')",
          );
          await c.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-915','Wiki links','v1',$2)",
            [caseId, JSON.stringify(steps)],
          );
          const {
            rows: [m],
          } = await c.query(
            "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL','FL-915','executor','user','/run') RETURNING id",
          );
          await c.query(
            "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','fixture','completed','Failed',$4,$5)",
            [
              execution,
              caseId,
              JSON.stringify({
                source_id: "FL-915",
                title: "Wiki links",
                revision: 1,
                functional_hash: "v1",
                steps,
                chatMessage: m.id,
              }),
              JSON.stringify(observations),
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
