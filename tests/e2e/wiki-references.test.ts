import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { withAIWorkspace } from "./support/ai-workspace";
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { ExecutorWorld, validateRecipe } from "../../server/executor-world";
import {
  referenceSetup,
  publishedReference,
  inspectTaskChip,
  TaskChipMismatch,
} from "../../server/wiki-references";
import { flowDev } from "../../server/headless-target";
import { atlasOrigin } from "../../server/atlas-fixtures";
import { check } from "../../server/browser-executor";

const pageHTML =
  "<main><h1>Case notes</h1><button>Account menu</button>" +
  '<button id="edit" onclick="area.contentEditable=true;edit.hidden=true;save.hidden=false;area.focus()">Edit</button>' +
  '<button id="save" hidden onclick="localStorage.version=1+Number(localStorage.version||0);localStorage.doc=area.innerHTML;area.contentEditable=false;edit.hidden=false;save.hidden=true">Update</button>' +
  '<div role="textbox" id="area" contenteditable="false"><p>Original text</p></div></main>' +
  "<script>if(localStorage.doc)area.innerHTML=localStorage.doc;" +
  // The production editor always retains a paragraph around replacement text.
  'area.addEventListener("input",()=>{if(!area.querySelector("p")){const p=document.createElement("p");p.textContent=area.innerText;area.replaceChildren(p);getSelection().collapse(p,p.childNodes.length)}});' +
  'area.addEventListener("paste",e=>{e.preventDefault();const input=e.clipboardData.getData("text/plain");area.querySelector("p").append(document.createTextNode(input));render(area.innerText.replaceAll("\\u00a0"," ").trim());});' +
  "function render(input){" +
  'if(input==="Original text QS1-1"||input==="Original text https://intra-hub-dev.web.app/browse/QS1-1"){' +
  'localStorage.input=input;area.innerHTML=\'<p>Original text <span data-issue-chip="QS1-1" contenteditable="false"><a href="/tasks/QS1-1">QS1-1</a></span></p>\';}}' +
  'area.addEventListener("input",e=>{if(e.data===" ")render(area.innerText.trim());});</script>';

test("An owned Flow reference survives publication, is read in both directions, and opens from the reader task card", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const editor = await browser.newContext(),
      reader = await browser.newContext();
    const page = await editor.newPage(),
      readerTask = await reader.newPage();
    const readerWiki = await reader.newPage();
    const wiki = atlasOrigin + "/wiki/p/p1";
    for (const context of [editor, reader])
      await context.route("**/*", (route) => {
        const url = route.request().url();
        if (url === wiki)
          return route.fulfill({
            contentType: "text/html",
            body: pageHTML.replace(
              "Original text</p>",
              context === reader
                ? 'Original text <span data-issue-chip="QS1-1"><a href="/tasks/QS1-1">QS1-1</a></span></p>'
                : "Original text</p>",
            ),
          });
        if (url === flowDev + "browse/QS1-1")
          return route.fulfill({
            contentType: "text/html",
            body:
              '<div data-testid="atlas-pages"><a href="' +
              wiki +
              '">Case notes</a></div>',
          });
        return route.abort();
      });
    await page.goto(wiki);
    const source = {
      action: "Prepare isolated Flow and Wiki fixtures",
      data: 'Create task alias T, title "Sample task". Create Wiki page "Case notes" with body "Original text". Configure automatic cleanup.',
      expected: "One unlinked page",
    };
    const recipe = validateRecipe(
      JSON.stringify(referenceSetup(source)),
      source,
    );
    const created = {
      title: "Case notes",
      id: "p1",
      section: "",
      restricted: false,
    };
    const world = new ExecutorWorld(
      { page, context: editor, close: () => editor.close() },
      "",
      new AbortController().signal,
      async () => {
        throw Error("Unexpected session");
      },
    );
    const queries: string[] = [];
    const links = async () =>
      (await page.evaluate(() => localStorage.doc?.includes("data-issue-chip")))
        ? [{ key: "QS1-1", source: "auto" }]
        : [];
    Object.assign(world, {
      config: recipe,
      reader: { page: readerTask },
      app: { editor: page, reader: readerWiki },
      atlas: {
        spaces: [{ id: "s1", pages: [created] }],
        links: async (id: string) => {
          queries.push(id);
          return links();
        },
        pagesForTask: async (id: string, key: string) => {
          queries.push(id + " " + key);
          return (await links()).length ? [{ pageId: id, source: "auto" }] : [];
        },
        publishedVersion: async () =>
          page.evaluate(() => Number(localStorage.version)),
        verifyAccess: async () => ({ editor: 200, reader: 200 }),
      },
    });
    Object.assign(world.project.ledger, {
      issues: { T: "QS1-1" },
      titles: { T: "Sample task" },
      metadata: { T: { url: flowDev + "browse/QS1-1" } },
    });
    const op = { role: "editor" as const, item: created.title, task: "T" };
    for (const byUrl of [false, true]) {
      if (byUrl) await page.evaluate(() => localStorage.clear());
      await world.open(
        { ...op, view: "mention" },
        {
          action:
            'Insert a task mention for T on Wiki page "Case notes" and publish',
          data:
            "As editor, insert " +
            (byUrl ? "canonical URL U" : "actual key K") +
            ' for alias T, exact title "Sample task", after "Original text".',
          expected:
            "The page publishes successfully with the inserted task reference.",
        },
      );
      await expect(page.getByRole("textbox")).toContainText("Original text");
      assert.equal(
        await page.evaluate(() => localStorage.input),
        "Original text " + (byUrl ? flowDev + "browse/QS1-1" : "QS1-1"),
      );
      await publishedReference(page, "QS1-1", "Original text");
      await assert.rejects(
        publishedReference(page, "QS1-1", "Different text"),
        /before the task chip changed/,
      );
    }
    await world.open(
      { ...op, view: "readIndex" },
      {
        action: "Read the persisted relationship index through a fresh read",
        data: 'Read-only queries: tasks for the recorded "Case notes" page ID; pages for T’s actual task key. Inspect the stored page–task pair independently of rendered Wiki or Flow views.',
        expected:
          'Exactly one stored pair connects the recorded page ID to T’s actual key. Tasks for "Case notes" has key set [T.actualKey]; pages for T has page-ID set [Case notes.pageId].',
      },
    );
    assert.deepEqual(queries.slice(-2), ["p1", "p1 QS1-1"]);
    await readerTask.goto(flowDev + "browse/QS1-1");
    const target = await world.open(
      { ...op, role: "reader", view: "followPage" },
      {
        action: 'As reader, follow the "Case notes" page entry',
        data: 'Use the entry displayed in T’s task card for the recorded "Case notes" page.',
        expected: "The original page opens.",
      },
    );
    await check(
      target,
      {
        type: "visible",
        locator: { by: "role", value: "heading", name: "Case notes" },
      },
      atlasOrigin,
    );
    await expect(target).toHaveURL(wiki);
    recipe.pages[0].relation = "mention";
    await world.open(
      { ...op, view: "changeMention" },
      {
        action:
          'As editor, republish Wiki page "Case notes" without changing its task mentions',
        data: 'Page: "Case notes", recorded page ID. Retain "Original text" and the single mention of T, actual key, title "Sample task".',
        expected:
          "Repeat publication completes with the same page identity and the same task mention.",
      },
    );
    assert.equal(await page.evaluate(() => localStorage.version), "2");
    await publishedReference(page, "QS1-1", "Original text");
    await world.open(
      { ...op, view: "changeMention" },
      {
        action:
          'As editor, remove the task mention for T from Wiki page "Case notes" and publish',
        data: 'Page: "Case notes", recorded page ID. Remove its sole mention of T, actual resolved key, title "Sample task". New page body: "Original text".',
        expected:
          'Publication completes with body "Original text" and no remaining mention of T.',
      },
    );
    assert.equal(await page.evaluate(() => localStorage.version), "3");
    await expect(page.getByRole("textbox")).toHaveText("Original text");
    await world.open(
      { ...op, view: "readIndex" },
      {
        action: "Read the persisted relationship index through a fresh read",
        data: 'Read-only queries: tasks for "Case notes" by recorded page ID; pages for T by actual task key.',
        expected:
          'No stored pair connects the page and T. Tasks for "Case notes" returns []; pages for T returns [].',
      },
    );
    assert.deepEqual(await links(), []);
    await readerWiki.setContent(
      '<main><div role="textbox" contenteditable="false">Original text https://intra-hub-dev.web.app/browse/QS1-1</div></main>',
    );
    await target.setContent(
      '<main><div role="textbox" contenteditable="false">Original text <span data-issue-chip="QS1-1"><a href="https://jolly.atlassian.net/browse/QS1-1">QS1-1</a></span></div></main>',
    );
    let mismatch: TaskChipMismatch | undefined;
    await Promise.all([
      assert.rejects(
        inspectTaskChip(
          readerWiki,
          "QS1-1",
          "Original text",
          "Sample task",
          "To Do",
          flowDev + "browse/QS1-1",
        ),
        (e: unknown) =>
          e instanceof TaskChipMismatch &&
          e.observed.destination === "Unconverted Flow URL",
      ),
      assert.rejects(
        inspectTaskChip(
          target,
          "QS1-1",
          "Original text",
          "Sample task",
          "To Do",
        ),
        (e: unknown) => {
          if (!(e instanceof TaskChipMismatch)) return false;
          mismatch = e;
          return e.observed.destination === "Legacy Jira";
        },
      ),
    ]);
    await readerWiki.setContent(
      '<main><div role="textbox" contenteditable="false">Original text <span data-issue-chip="QS1-1"><a href="/tasks/QS1-1"><svg class="tabler-icon-checkbox" width="10" height="10"></svg><span>QS1-1</span><span>Sample task</span><span>To Do</span></a></span></div></main>',
    );
    await inspectTaskChip(
      readerWiki,
      "QS1-1",
      "Original text",
      "Sample task",
      "To Do",
    );
    assert.ok(mismatch);
    await reviewEvidence(world.proof, mismatch);
  } finally {
    await browser.close();
  }
});

async function reviewEvidence(proof: string[], mismatch: TaskChipMismatch) {
  const id = randomUUID();
  const steps = [
    {
      action: "Read the persisted relationship index through a fresh read",
      data: "Case notes",
      expected: "One automatic pair.",
    },
    {
      action: "Inspect the reference as reader",
      data: "Sample task",
      expected: "Visible task icon, key, title and status.",
    },
  ];
  const observations = proof.filter((s) =>
    s.startsWith("Fresh persisted index reads confirmed exactly one"),
  );
  assert.equal(observations.length, 1);
  const results = [
    {
      step: 1,
      role: "editor",
      status: "Passed",
      actual: observations[0],
      expected: steps[0].expected,
      operations: [
        { role: "editor", view: "readIndex", task: "T", item: "Case notes" },
      ],
      actions: [],
      assertions: [],
      diagnostics: observations,
      evidence: [],
    },
    {
      step: 2,
      role: "reader",
      status: "Failed",
      actual: mismatch.message,
      expected: steps[1].expected,
      operations: [],
      actions: [],
      assertions: [
        {
          type: "taskChipDetails",
          observed: mismatch.observed,
          status: "Failed",
        },
      ],
      diagnostics: [mismatch.message],
      evidence: [],
    },
  ];
  await withAIWorkspace(
    async (page) => {
      const stage = page.getByRole("button", {
        name: "FL-918 Test Executor",
        exact: true,
      });
      await stage.click();
      const detail = page.locator(".browserResults");
      await expect(detail).toContainText("0 Passed · 1 Failed · 0 Blocked");
      await page.reload();
      await stage.click();
      await detail.getByText("Results and evidence").click();
      await detail.getByText("Step 1 · Passed").click();
      await expect(detail).toContainText("Fresh persisted index reads");
      await detail.getByText("Step 2 · Failed").click();
      await expect(detail).toContainText("Legacy Jira");
      const href = await detail
        .getByRole("link", { name: "Download report" })
        .getAttribute("href");
      const report = await (
        await page.request.get(new URL(href!, page.url()).href)
      ).json();
      assert.deepEqual(report.steps[0].operations, results[0].operations);
      assert.deepEqual(
        report.steps[1].assertions[0].observed,
        mismatch.observed,
      );
    },
    {
      setup: async (client) => {
        await client.query(
          "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-918','FL','owner','Wiki references','Test','1')",
        );
        await client.query(
          "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-918','Wiki references','v1',$2)",
          [id, JSON.stringify(steps)],
        );
        const {
          rows: [message],
        } = await client.query(
          "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL','FL-918','executor','user','/run') RETURNING id",
        );
        await client.query(
          "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','controlled-target','completed','Failed',$4,$5)",
          [
            randomUUID(),
            id,
            JSON.stringify({
              source_id: "FL-918",
              title: "Wiki references",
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
}
