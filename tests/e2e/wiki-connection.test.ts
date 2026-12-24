import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { chromium, expect, type Page } from "@playwright/test";
import {
  WikiConnection,
  connectionSetup,
  verifyReconnection,
} from "../../server/wiki-connection";
import { wikiInstruction } from "../../server/wiki-decisions";
import { atlasOrigin } from "../../server/atlas-fixtures";
import { check } from "../../server/browser-executor";
import { online, offline } from "../support/wiki-connection";
import { withAIWorkspace } from "./support/ai-workspace";

const address = atlasOrigin + "/wiki/p/owned";
async function prepare(page: Page) {
  await page.route("**/*", (route) =>
    route.request().url() === address
      ? route.fulfill({
          contentType: "text/html",
          body: `<main><h1>News</h1><div role="textbox" contenteditable="false"><p>Baseline</p></div><div role="status" id="notice">Online</div></main>
  <script>
  addEventListener('offline',()=>notice.textContent='Connection lost. Showing the last loaded data; your changes will sync when the connection is back.');
  addEventListener('online',()=>notice.textContent='Back online. Data is up to date.');
  </script>`,
        })
      : route.abort(),
  );
  await page.goto(address);
}

async function exercise(a: Page, b: Page, steps: typeof offline) {
  const proof: string[] = [];
  const controller = new AbortController();
  const config = connectionSetup(steps[0])!;
  expect(
    () => new WikiConnection(config, a, a, "owned", proof, controller.signal),
  ).toThrow("Distinct owned sessions");
  const session = new WikiConnection(
    config,
    a,
    b,
    "owned",
    proof,
    controller.signal,
  );
  const receipts = [];
  try {
    for (const [index, step] of steps.entries()) {
      const prior = proof.length;
      const events = [];
      if (index === 0) await session.verifySetup();
      else {
        const turn = wikiInstruction(steps, index, "Owned", []);
        if (!turn || !("open" in turn))
          throw Error("Expected a verified operation");
        await expect(
          session.run({ ...turn.open, role: "reader" }, step),
        ).rejects.toThrow("Unexpected connection operation");
        await session.run(turn.open, step);
        await expect(session.run(turn.open, step)).rejects.toThrow(
          "Unexpected connection operation",
        );
        events.push({ kind: "open", operation: turn.open });
      }
      const finish = wikiInstruction(steps, index, "Owned", events);
      if (!finish || !("assertions" in finish))
        throw Error("Expected a verified assertion");
      expect(finish.expected).toBe(step.expected);
      const assertions = [];
      for (const assertion of finish.assertions) {
        await check(a, assertion, atlasOrigin);
        assertions.push({ ...assertion, status: "Passed" });
      }
      receipts.push({
        step: index + 1,
        status: "Passed",
        role: "editor",
        operations: events.map((e) => e.operation),
        actions: [],
        assertions,
        diagnostics: proof.slice(prior),
        expected: step.expected,
        actual: proof.at(-1),
        evidence: [],
      });
    }
    expect(await b.evaluate(() => navigator.onLine)).toBe(true);
    await expect(b.getByRole("status")).toHaveText("Online");
    expect(await a.evaluate(() => navigator.onLine)).toBe(steps === online);
  } finally {
    controller.abort();
    await session.restore();
    expect(await a.evaluate(() => navigator.onLine)).toBe(true);
    await session.restore();
  }
  return receipts;
}

test("an executor can verify isolated offline state, restore the actor on cancellation and reopen the observations in QA Studio", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const a = await browser.newPage(),
      b = await browser.newPage();
    await Promise.all([prepare(a), prepare(b)]);
    const healthy = await exercise(a, b, online);
    expect(healthy[1].diagnostics).toContain(
      "The connected state is visible: Online",
    );
    const results = await exercise(a, b, offline);
    await expect(a.getByRole("status")).toHaveText(
      "Back online. Data is up to date.",
    );
    const caseId = randomUUID();
    await withAIWorkspace(
      async (page) => {
        const stage = page.getByRole("button", {
          name: "FL-916 Test Executor",
          exact: true,
        });
        await stage.click();
        const detail = page.locator(".browserResults");
        await expect(detail).toContainText("1 Passed · 0 Failed · 0 Blocked");
        await page.reload();
        await stage.click();
        await detail.getByText("Results and evidence").click();
        await detail.getByText("Step 3 · Passed").click();
        await expect(detail).toContainText(
          "Session A browser offline, B still online.",
        );
        await expect(detail).toContainText("Connection lost.");
        const href = await detail
          .getByRole("link", { name: "Download report" })
          .getAttribute("href");
        const report = await (
          await page.request.get(new URL(href!, page.url()).href)
        ).json();
        expect(report.steps[2].operations).toEqual([
          { role: "editor", item: "News", view: "disconnectA" },
        ]);
        expect(report.steps[2].diagnostics).toEqual(results[2].diagnostics);
      },
      {
        setup: async (client) => {
          await client.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-916','FL','owner','Connection','Test','1')",
          );
          await client.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-916','Connection','v1',$2)",
            [caseId, JSON.stringify(offline)],
          );
          const {
            rows: [message],
          } = await client.query(
            "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL','FL-916','executor','user','/run') RETURNING id",
          );
          await client.query(
            "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','controlled-target','completed','Passed',$4,$5)",
            [
              randomUUID(),
              caseId,
              JSON.stringify({
                source_id: "FL-916",
                title: "Connection",
                revision: 1,
                functional_hash: "v1",
                steps: offline,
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

test("two editors with restored peer cursors must still have the exact ordered paragraphs after reconnect", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  const required = ["B connected", "Baseline", "A local"];
  const render = async (page: Page, ordered: string[]) =>
    page.setContent(
      '<main><div class="ProseMirror" contenteditable="true">' +
        ordered
          .map(
            (text, i) =>
              "<p>" +
              text +
              (i === 2
                ? '<span class="collaboration-carets__caret">untrusted peer account</span>'
                : "") +
              "</p>",
          )
          .join("") +
        "</div></main>",
    );
  try {
    const a = await browser.newPage(),
      b = await browser.newPage();
    await Promise.all([render(a, required), render(b, required)]);
    const healthy: string[] = [];
    await verifyReconnection(a, b, required, healthy, () => 60001);
    expect(healthy.join(" ")).toContain('"comparison":"exact"');
    expect(healthy.join(" ")).not.toContain("untrusted peer account");
    const swapped = [required[0], required[2], required[1]];
    await render(a, swapped);
    const proof: string[] = [];
    await expect(
      verifyReconnection(a, b, required, proof, () => 71000),
    ).rejects.toThrow("paragraph count, order and exact text");
    const cause = proof.at(-1)!;
    expect(cause).toContain("same paragraphs in a different order");
    expect(cause).not.toContain("untrusted peer account");
    const state = JSON.parse(cause.split("Last observed state: ")[1]);
    expect(state.A).toMatchObject({
      paragraphs: 3,
      order: swapped,
      exactCounts: [1, 1, 1],
      peerCursors: 1,
    });
    expect(state.B).toMatchObject({
      paragraphs: 3,
      order: required,
      exactCounts: [1, 1, 1],
      peerCursors: 1,
    });
  } finally {
    await browser.close();
  }
});
