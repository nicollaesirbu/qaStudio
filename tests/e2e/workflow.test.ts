import { test } from "node:test";
import { expect, chromium } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { withAIWorkspace } from "./support/ai-workspace";
import { flowDev } from "../../server/headless-target";
import { coedit } from "../../server/wiki-collaboration";
import { atlasOrigin } from "../../server/atlas-fixtures";

test("owner imports a distinct batch, generates drafts and reviews only current untested cases for isolated execution", async () => {
  await withAIWorkspace(
    async (page) => {
      const workflow = page.getByRole("region", { name: "Test workflow" });
      const show = page.getByRole("button", {
        name: "Test workflow",
        exact: true,
      });
      await show.click();
      const scope = workflow.getByLabel("Flow issue keys");
      await scope.fill("JM3-7");
      await expect(workflow.getByRole("alert")).toContainText(
        "selected project",
      );
      await scope.fill("fl-901, FL-902 FL-901");
      await workflow
        .getByRole("button", { name: "Import missing (2)" })
        .click();
      await expect(workflow.getByRole("status")).toHaveText("Imported 2 of 2");
      const keys: string[] = [];
      await page.route("**/api/projects/FL/runs", async (r) => {
        if (r.request().method() !== "POST") return r.continue();
        keys.push(r.request().postDataJSON().requestKey);
        if (keys.length === 1)
          return r.fulfill({
            status: 429,
            headers: { "X-RateLimit-Remaining": "0", "Retry-After": "1" },
            json: { error: "Too many requests" },
          });
        return r.continue();
      });
      await workflow.getByRole("button", { name: "Analyze (2)" }).click();
      await expect(workflow.getByRole("status")).toContainText(
        "Request limit reached",
      );
      const review = workflow.getByLabel("I reviewed these cases");
      await expect(workflow.getByRole("link", { name: "Excel" })).toHaveCount(
        2,
        { timeout: 35000 },
      );
      expect(keys).toHaveLength(3);
      expect(keys[1]).toEqual(keys[0]);
      expect(keys[2]).not.toEqual(keys[1]);
      const start = workflow.getByRole("button", { name: "Run isolated (2)" });
      await expect(start).toBeDisabled();
      await review.check();
      await expect(start).toBeEnabled();
      await scope.fill("FL-901");
      await expect(review).not.toBeChecked();
      await review.check();
      const started = page.waitForResponse(
        (r) => r.url().endsWith("/FL-901/browser-runs") && r.ok(),
      );
      await workflow.getByRole("button", { name: "Run isolated (1)" }).click();
      const submitted = await started;
      const body = submitted.request().postDataJSON();
      expect(body.ownedOnly).toBe(true);
      expect(body.selection).toHaveLength(1);
      const headers = { origin: new URL(page.url()).origin };
      const repeat = await page.request.post(submitted.url(), {
        data: body,
        headers,
      });
      expect(await repeat.json()).toEqual(await submitted.json());
      const wrongStory = await page.request.post(
        submitted.url().replace("FL-901", "FL-902"),
        { data: { ...body, requestKey: randomUUID() }, headers },
      );
      expect(wrongStory.status()).toBe(409);
      await expect(
        page.getByRole("button", { name: "FL-901 Test Executor", exact: true }),
      ).toContainText("1Blocked", { timeout: 25000 });
      await page.reload();
      await page
        .getByRole("button", { name: "FL-901 Test Executor", exact: true })
        .click();
      const result = page.locator(".browserResults");
      await result.getByText("Results and evidence").click();
      await result.getByText("Step 1 · Blocked").click();
      await expect(result).toContainText("No isolated setup is available");
      await expect(
        result.getByRole("link", { name: "Screenshot" }),
      ).toHaveCount(0);
      await page.keyboard.press("Escape");
      await show.click();
      await expect(scope).toHaveValue("FL-901");
      await scope.fill("FL-901 FL-902");
      const summary = workflow.getByRole("group", { name: "Scope summary" });
      await expect(summary).toContainText("2 items · 4 cases");
      await expect(summary).toContainText("2 need clarification");
      await expect(summary).toContainText("1 untested");
      await expect(summary).toContainText("1 blocked");
      await expect(summary).toContainText("0 with browser evidence");
      await review.check();
      await workflow.getByRole("button", { name: "Close workflow" }).click();
      await show.click();
      await expect(scope).toHaveValue("FL-901, FL-902");
      await expect(review).not.toBeChecked();
      await expect(
        workflow.getByRole("button", { name: "Generate tests (0)" }),
      ).toBeDisabled();
      await expect(
        workflow.getByRole("button", { name: "Run isolated (1)" }),
      ).toBeVisible();
      const list = await (
        await page.request.get(headers.origin + "/api/projects/FL/stories")
      ).json();
      const draft = list
        .find((s: any) => s.id === "FL-902")
        .cases.find((c: any) => !c.needsClarification);
      const patch = await page.request.patch(
        headers.origin + "/api/cases/" + draft.id,
        {
          headers,
          data: {
            revision: draft.revision,
            sourceId: "FL-902",
            title: draft.title,
            steps: [
              {
                action: "Prepare isolated Wiki fixtures",
                data: "Empty Atlas space. Suppressed external notifications.",
                expected: "The space is empty.",
              },
            ],
          },
        },
      );
      expect(patch.ok()).toBe(true);
      await page.reload();
      await show.click();
      await review.check();
      await workflow.getByRole("button", { name: "Run isolated (1)" }).click();
      const executor = page.getByRole("button", {
        name: "FL-902 Test Executor",
        exact: true,
      });
      await expect(executor).toContainText("1Blocked", { timeout: 25000 });
      await executor.click();
      await result.getByText("Results and evidence").click();
      await result.getByText("Step 1 · Blocked").click();
      await expect(result).toContainText(
        "No verified notification suppression evidence",
      );
    },
    { analysis: true, webTarget: flowDev },
  );
});

test("two browser sessions observe both independent edits and retain their proof in the QA Studio results", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  const proof: string[] = [];
  const action =
    "As two editors insert the supplied markers simultaneously in QA sample";
  const data = "Alpha text and Beta text";
  const expected = "The edits converge in two sessions.";
  const source = { action, data, expected };
  try {
    const pages = await Promise.all([browser.newPage(), browser.newPage()]);
    const markers = ["Alpha text", "Beta text"];
    const input = new Set<string>();
    for (const [i, p] of pages.entries()) {
      await p.exposeFunction("synchronize", async (value: string) => {
        if (value !== markers[i]) return;
        input.add(value);
        if (input.size === 2)
          await Promise.all(
            pages.map((q) =>
              q
                .locator(".ProseMirror p")
                .evaluate(
                  (el) => (el.textContent = "OriginalAlpha textBeta text"),
                ),
            ),
          );
      });
      await p.route("**/*", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<button onclick="document.querySelector(\'.ProseMirror\').hidden=false">Edit</button><div hidden contenteditable="true" class="ProseMirror" oninput="synchronize(event.data)"><p>Original</p><span class="collaboration-carets__caret" contenteditable="false">peer</span></div>',
        }),
      );
    }
    const args = {
      editor: pages[0],
      peer: pages[1],
      pageId: "isolated",
      op: { item: "QA sample", text: markers[0], peerText: markers[1] },
      source,
      proof,
      signal: AbortSignal.timeout(25000),
    };
    await expect(coedit({ ...args, peer: pages[0] })).rejects.toThrow(
      "isolated",
    );
    await expect(
      coedit({ ...args, source: { ...source, data: "" } }),
    ).rejects.toThrow("literal");
    await coedit(args);
    expect(input.size).toBe(2);
    expect(
      pages.every((p) => p.url() === atlasOrigin + "/wiki/p/isolated"),
    ).toBe(true);
  } finally {
    await browser.close();
  }
  await withAIWorkspace(
    async (page) => {
      await page
        .getByRole("button", { name: "FL-707 Test Executor", exact: true })
        .click();
      const result = page.locator(".browserResults");
      await result.getByText("Results and evidence").click();
      await result.getByText("Step 1 · Passed").click();
      await expect(result).toContainText("each literal insertion exactly once");
    },
    {
      setup: async (client) => {
        const id = randomUUID();
        await client.query(
          "INSERT INTO sources(id,user_id,project,title,body,revision) VALUES('FL-707','owner','FL','Editing','Collaborate','1')",
        );
        await client.query(
          "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-707','Two editors','v1',$2)",
          [id, JSON.stringify([source])],
        );
        const msg = (
          await client.query(
            "INSERT INTO messages(user_id,project,agent,story_id,role,body) VALUES('owner','FL','executor','FL-707','user','/run') RETURNING id",
          )
        ).rows[0];
        await client.query(
          "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,request_key,results) VALUES($1,'owner','FL',$2,$3,$4,'QA','fixture','completed','Passed',$5,$6)",
          [
            randomUUID(),
            id,
            {
              steps: [source],
              title: "Two editors",
              functional_hash: "v1",
              source_id: "FL-707",
              chatMessage: msg.id,
              chatExcluded: 0,
            },
            flowDev,
            randomUUID(),
            JSON.stringify([
              {
                step: 1,
                status: "Passed",
                actual: "Browser checks complete",
                expected,
                diagnostics: proof,
                evidence: [],
              },
            ]),
          ],
        );
      },
    },
  );
});

import { checkMarkers } from "../../server/wiki-markers";

test("review matches synthetic markers to the correct visible bodies in the browser", async () => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const p = await browser.newPage();
    const pages = ["password", "пароль", "token", "api key", "secret"].map(
      (v, i) => ({
        title: "QA " + i,
        content: v + ": QA-DUMMY-" + i,
        relation: "none" as const,
        restricted: false,
        section: "",
        task: "",
      }),
    );
    const proof: string[] = [];
    await checkMarkers(
      { tasks: [], pages },
      async (title) => {
        const page = pages.find((item) => item.title === title)!;
        await p.setContent(
          `<main><h1>${page.title}</h1><div role="textbox" contenteditable="false">${page.content}</div></main>`,
        );
        return p;
      },
      proof,
    );
    expect(proof).toHaveLength(5);
    expect(proof[1]).toContain("пароль in the current body of QA 1");
  } finally {
    await browser.close();
  }
});

test("a sprint bound to an empty space reports a missing sprint snapshot after reload", async () => {
  await withAIWorkspace(
    async (page) => {
      const origin = new URL(page.url()).origin;
      const source = await page.request.post(
        origin + "/api/projects/FL/sources",
        {
          headers: { origin },
          data: { key: "FL-901" },
        },
      );
      expect(source.ok()).toBe(true);
      const saved = await page.request.post(origin + "/api/projects/FL/cases", {
        headers: { origin },
        data: {
          sourceId: "FL-901",
          title: "Review the closed sprint in the linked space",
          steps: [
            {
              action: "Prepare isolated Wiki fixtures",
              data: "Project bound to Empty Atlas marketing space. Disposable completed sprint.",
              expected:
                "The exact sprint membership and its closed state are verified.",
            },
          ],
        },
      });
      expect(saved.status()).toBe(201);
      await page.reload();
      await page
        .getByRole("button", { name: "Test workflow", exact: true })
        .click();
      const panel = page.getByRole("region", { name: "Test workflow" });
      await panel.getByLabel("Flow issue keys").fill("FL-901");
      await panel.getByLabel("I reviewed these cases").check();
      await panel.getByRole("button", { name: "Run isolated (1)" }).click();
      const executor = page.getByRole("button", {
        name: "FL-901 Test Executor",
        exact: true,
      });
      await expect(executor).toContainText("1Blocked", { timeout: 25000 });
      await page.reload();
      await executor.click();
      const result = page.locator(".browserResults");
      await result.getByText("Results and evidence").click();
      await result.getByText("Step 1 · Blocked").click();
      await expect(result).toContainText("sprint and verified task snapshot");
      await expect(result).not.toContainText("migration sample");
      await expect(
        result.getByRole("link", { name: "Screenshot" }),
      ).toHaveCount(0);
    },
    { analysis: true, webTarget: flowDev },
  );
});
