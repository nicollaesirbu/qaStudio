import { functionalHash } from "../../server/domain";
import { test } from "node:test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import { withAIWorkspace } from "./support/ai-workspace";

test("Excel analysis survives reload, keeps private drafts isolated and recovers after a failed export", async () => {
  await withAIWorkspace(
    async (page) => {
      const open = page.getByRole("button", {
        name: "FL-901 Test Analysis",
        exact: true,
      });
      await open.click();
      const excel = page.getByRole("link", { name: "Download Excel" });
      await expect(excel).toHaveCount(0);
      const path = "/api/projects/FL/stories/FL-901/analysis.xlsx";
      expect(
        (await page.request.get(new URL(path, page.url()).href)).status(),
      ).toBe(404);
      const format = page.getByLabel("Test case format");
      await format.selectOption("xlsx");
      const ask = page.getByLabel("Ask Test Analysis about FL-901");
      const send = page.getByRole("button", { name: "Send message" });
      await ask.fill("Generate test cases");
      await send.click();
      await expect(excel).toBeVisible({ timeout: 20000 });
      await page.reload();
      await open.click();
      await expect(format).toHaveValue("xlsx");
      await ask.fill("Generate renamed test cases");
      await send.click();
      await expect(
        page.getByText("Saved 0 new local test case(s).", { exact: false }),
      ).toBeVisible({ timeout: 20000 });
      await expect(
        page.getByText("Reviewed the saved specification steps.", {
          exact: false,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "All tests (2)" }),
      ).toBeVisible();
      await expect(
        page.getByRole("button", { name: "Needs clarification (1)" }),
      ).toBeVisible();
      await page.route(
        "**" + path,
        (route) =>
          route.fulfill({
            status: 503,
            json: { error: "Excel export is unavailable." },
          }),
        { times: 1 },
      );
      await excel.click();
      await expect(page.getByRole("alert")).toContainText(
        "Excel export is unavailable.",
      );
      await expect(
        page.getByRole("link", { name: "Download CSV" }),
      ).toBeVisible();
      const download = page.waitForEvent("download", { timeout: 20000 });
      await excel.click();
      const file = await download;
      expect(file.suggestedFilename()).toBe("FL-901_test_analysis.xlsx");
      expect(await file.failure()).toBeNull();
      await expect(page.getByRole("alert")).toHaveCount(0);
      const { stdout } = await promisify(execFile)("unzip", [
        "-p",
        (await file.path())!,
      ]);
      for (const value of [
        "Coverage",
        "Traceability",
        "Requirements",
        "AC1",
        "Pending clarification",
        "Steps",
        "fixture-v1",
        "A task links to its specification.",
        "What should a task without a linked specification show?",
        "The correct specification opens",
        "https://intra-hub-dev.web.app/browse/FL-901",
      ])
        expect(stdout).toContain(value);
      expect(stdout).not.toContain("Private scenario");
      expect(stdout).not.toContain("Renamed specification case");
      await page
        .getByRole("button", { name: "FL-902 Test Analysis", exact: true })
        .click();
      await expect(excel).toHaveCount(0);
    },
    {
      analysis: true,
      setup: async (client) => {
        await client.query(
          "INSERT INTO users(id,email,name) VALUES('other','private@example.test','Other tester')",
        );
        for (const user of ["owner", "other"])
          for (const id of ["FL-901", "FL-902"])
            await client.query(
              "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL',$2,'Specification access',$3,'fixture-v1')",
              [
                id,
                user,
                JSON.stringify({
                  description:
                    "<p>Acceptance criteria</p><ul><li>A task links to its specification.</li><li>Empty state is unspecified.</li></ul>",
                }),
              ],
            );
        await client.query(
          "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'other','FL','FL-901','Private scenario','secret',$2)",
          [
            randomUUID(),
            JSON.stringify([
              { action: "Private", data: "", expected: "Private" },
            ]),
          ],
        );
      },
    },
  );
});

test("A local owner can confirm an edited criterion once, with revision checks and persistent Excel traceability", async () => {
  const id = randomUUID();
  const otherSession = randomUUID();
  const sourceId = "FL-906",
    sourceRevision = "fixture-v1";
  const criterion = "A task links to its specification.";
  const title = "Read the linked specification";
  const initial = [
    {
      action: "Set up a task",
      data: "Disposable task",
      expected: "Task exists",
    },
    {
      action: "Open the link",
      data: "Specification",
      expected: "The correct page opens",
    },
  ];
  const steps = [
    { ...initial[0], data: "Disposable task and a reader" },
    initial[1],
  ];
  const originalHash = functionalHash(initial);
  const analysisOrigin = {
    revision: sourceRevision,
    criterion,
    clarification: null,
    functionalHash: originalHash,
  };
  const description =
    "<p>Acceptance criteria</p><ul><li>" +
    criterion +
    " Only readers can see the link.</li></ul>";
  await withAIWorkspace(
    async (page) => {
      const origin = new URL(page.url()).origin;
      const headers = { origin };
      const path = origin + "/api/projects/FL/cases/" + id + "/criterion";
      const edit = async (revision: number) => {
        const response = await page.request.patch(origin + "/api/cases/" + id, {
          headers,
          data: { revision, title, steps, sourceId },
        });
        expect(response.status()).toBe(200);
        const saved = await response.json();
        expect(saved.analysis_origin).toEqual(analysisOrigin);
        expect(saved.functional_hash).toBe(functionalHash(steps));
        return saved;
      };
      const read = async () =>
        (await (await page.request.get(path)).json()).review;
      expect(await read()).toBeNull();
      const updated = await edit(1);
      const input = {
        caseId: id,
        sourceId,
        sourceRevision,
        revision: 2,
        functionalHash: updated.functional_hash,
        criterion,
        confirm: true,
      };
      const post = (data: object) => page.request.post(path, { headers, data });
      for (const stale of [
        { revision: 1 },
        { caseId: randomUUID() },
        { functionalHash: originalHash },
        { sourceId: "FL-907" },
        { sourceRevision: "fixture-v2" },
        { criterion: "Different quote" },
      ]) {
        expect((await post({ ...input, ...stale })).status()).toBe(409);
      }
      expect((await post({ ...input, confirm: false })).status()).toBe(400);
      expect(
        (
          await page.request.post(path, {
            headers: { ...headers, cookie: "session=" + otherSession },
            data: input,
          })
        ).status(),
      ).toBe(403);
      const mark = async (needsClarification: boolean) => {
        const response = await page.request.patch(
          path.replace("/criterion", "/clarification"),
          { headers, data: { revision: 2, needsClarification } },
        );
        expect(response.status()).toBe(200);
      };
      await mark(true);
      expect(await read()).toBeNull();
      expect((await post(input)).status()).toBe(409);
      await mark(false);
      expect((await read()).confirmed).toBe(false);
      const open = async () => {
        await page.reload();
        await page
          .getByRole("button", { name: "FL-906 Test Analysis", exact: true })
          .click();
        await page.getByRole("button", { name: new RegExp(title) }).click();
        await expect(
          page.getByText(steps[0].data, { exact: false }),
        ).toBeVisible();
        await expect(
          page.getByText(criterion + " Only readers can see the link."),
        ).toBeVisible();
      };
      await open();
      await page
        .getByRole("button", { name: "Confirm criterion for v2" })
        .click();
      const confirmation = page.getByText("Manually confirmed for v2");
      await expect(confirmation).toBeVisible();
      const receipt = await read();
      expect(receipt.confirmed).toBe(true);
      expect(receipt.originalHash).toBe(originalHash);
      expect(receipt.confirmedAt).toBeTruthy();
      expect((await (await post(input)).json()).review).toEqual(receipt);
      await open();
      await expect(confirmation).toBeVisible();
      const download = page.waitForEvent("download", { timeout: 20000 });
      await page.getByRole("link", { name: "Download Excel" }).click();
      const file = await download;
      expect(await file.failure()).toBeNull();
      const { stdout } = await promisify(execFile)("unzip", [
        "-p",
        (await file.path())!,
      ]);
      for (const value of [
        "Manually confirmed",
        originalHash,
        updated.functional_hash,
        receipt.confirmedAt,
        "Quoted",
      ])
        expect(stdout).toContain(value);
      expect(stdout).not.toContain(">Review mapping<");
      await edit(2);
      expect((await post(input)).status()).toBe(409);
      expect((await read()).confirmed).toBe(false);
      await open();
      await expect(confirmation).toHaveCount(0);
      await expect(
        page.getByRole("button", { name: "Confirm criterion for v3" }),
      ).toBeVisible();
    },
    {
      setup: async (client) => {
        await client.query(
          "INSERT INTO users(id,email,name) VALUES('other','other@example.test','Other')",
        );
        await client.query(
          "INSERT INTO memberships VALUES('other','FL','lead')",
        );
        await client.query(
          "INSERT INTO sessions VALUES($1,'other',now()+interval '10 minutes')",
          [otherSession],
        );
        await client.query(
          "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL','owner','Specification access',$2,$3)",
          [sourceId, JSON.stringify({ description }), sourceRevision],
        );
        await client.query(
          "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps,analysis_origin) VALUES($1,'owner','FL',$2,$3,$4,$5,$6)",
          [
            id,
            sourceId,
            title,
            originalHash,
            JSON.stringify(initial),
            analysisOrigin,
          ],
        );
      },
    },
  );
});
