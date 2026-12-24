import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { chromium, expect, type Page } from "@playwright/test";
import {
  AtlasApi,
  AtlasFixtures,
  atlasOrigin,
  encodeField,
} from "../../server/atlas-fixtures";
import { runWikiOperation } from "../../server/wiki-operations";
import { wikiInstruction } from "../../server/wiki-decisions";
import { check } from "../../server/browser-executor";
import { operation, permittedOperation } from "../../server/executor-world";
import { withAIWorkspace } from "./support/ai-workspace";

// Controlled target with native inputs and persisted state. No outside service,
// test account or personal environment is used for these page interactions.
const overview = `<main><h1>QA Fixture</h1><button onclick="pick.hidden=false">Create page</button>
<button hidden id="pick" role="menuitem" onclick="dlg.showModal()">Page</button></main>
<dialog id="dlg" aria-label="New page">
<input readonly id="choice" aria-label="Template" role="combobox" onclick="optionsList.hidden=false" value="Blank page — Start with an empty page">
<div hidden role="listbox" aria-label="Template" id="optionsList">
<button role="option" onclick="choice.value=this.innerText; titleBox.value='Sprint retrospective';optionsList.hidden=true">Sprint retrospective — Overview, goals, what went well, what to improve, actions</button>
</div>
<input aria-label="Title" id="titleBox">
<button onclick="localStorage.title=titleBox.value;location.href='/wiki/p/page1'">Create</button>
</dialog>`;
const article = `<main><h1 id="heading"></h1>
<div id="article" role="textbox" contenteditable="false"><h2>Sprint overview</h2><p>Sample section</p><h2>Goals</h2><ul><li>Delivery</li></ul></div>
<button id="edit" onclick="article.replaceChildren(article.querySelector('p'));article.contentEditable='true';edit.hidden=true;update.hidden=false">Edit</button>
<button id="update" hidden onclick="localStorage.body=article.innerText; article.contentEditable='false'; edit.hidden=false; update.hidden=true">Update</button>
<button onclick="panel.hidden=false">Comments</button></main>
<aside hidden id="panel" aria-label="Comments">
<button onclick="compose.hidden=false">Add a comment</button>
<div id="compose" hidden><textarea aria-label="Add a page comment" id="draft"></textarea>
<button onclick="localStorage.comment=draft.value;compose.hidden=true;render()">Comment</button></div>
<div hidden id="saved"><p>actor</p><p>12/24/2026, 12:20:30 PM</p><p id="content"></p><a aria-label="Link to this comment" href="#comment-1">Link</a></div>
</aside><script>
heading.innerText=localStorage.title;
if (localStorage.body){const p=document.createElement('p');p.innerText=localStorage.body;article.replaceChildren(p);}
function render(){ if(localStorage.comment){content.innerText=localStorage.comment; saved.hidden=false;} }
render();
</script>`;

async function exerciseWiki(page: Page) {
  const editor = new AtlasApi("owner", "fixture", "actor"),
    reader = new AtlasApi("other", "fixture");
  const clean: string[] = [];
  const atlas = new AtlasFixtures(editor, reader, async () => {});
  const space = {
    key: "QS1",
    name: "QA Fixture",
    id: "owned",
    secondRole: "viewer" as const,
    cleanup: "Pending",
    pages: [],
  };
  atlas.spaces.push(space);
  editor.read = async (kind) => ({
    status: 200,
    data: {
      fields: encodeField(
        kind === "spaces"
          ? { key: space.key, name: space.name, createdBy: "owner" }
          : {
              title: "Review",
              createdBy: "owner",
              spaceId: "owned",
              archived: false,
              bodyVersion: await page.evaluate(() =>
                localStorage.body ? 2 : 1,
              ),
            },
      ).mapValue.fields,
    },
  });
  reader.read = async () => ({ status: 200, data: {} });
  editor.remove = async (s) => {
    await editor.verifySpace(s);
    clean.push(s.id);
  };
  await page.route("**/*", (r) => {
    const url = r.request().url();
    if (
      url === atlasOrigin + "/wiki/QS1" ||
      url === atlasOrigin + "/wiki/p/page1"
    )
      return r.fulfill({
        contentType: "text/html; charset=utf-8",
        body: url.endsWith("QS1") ? overview : article,
      });
    return r.abort();
  });
  const signal = new AbortController().signal;
  const setup = {
    action: "Prepare isolated Wiki fixtures",
    data: "Empty Atlas space; actor: test account qa-editor with editor permission and the source's author role.",
    expected: "An isolated space is accessible.",
  };
  const steps = [
    {
      action: "As qa-editor, select Sprint retrospective.",
      data: "Template: Sprint retrospective.",
      expected: "A proposed title is displayed and available for editing.",
    },
    {
      action:
        "As qa-editor, create a page from Sprint retrospective through the Wiki UI.",
      data: "Template: Sprint retrospective; title: Review.",
      expected:
        "The created page is titled Review and contains 2 identifiable sections: Sprint overview, and Goals. Each is represented by a heading and section.",
    },
    {
      action: "Publish the page",
      data: "Review; Published text",
      expected: "Published text remains visible on reload.",
    },
    {
      action: "Enter a comment",
      data: "Review; Ready to review",
      expected: "The comment remains a draft.",
    },
    {
      action: "Save the comment",
      data: "Review; Ready to review",
      expected: "The saved comment survives reload with its permanent link.",
    },
  ];
  const results = [];
  const ops = [
    { view: "chooseTemplate", item: "space", text: "Sprint retrospective" },
    { view: "createPage", text: "Sprint retrospective" },
    { view: "publish", text: "Published text" },
    { view: "commentDraft", text: "Ready to review" },
    { view: "submitComment", text: "Ready to review" },
  ];
  try {
    for (const [i, input] of ops.entries()) {
      const op = operation.parse({ role: "editor", item: "Review", ...input });
      const diagnostics: string[] = [];
      const source = steps[i];
      if (i < 2)
        expect(wikiInstruction([setup, source], 1, space.name, [])).toEqual({
          open: op,
        });
      expect(permittedOperation(op, steps[i], [])).toBe(true);
      await runWikiOperation({
        wiki: page,
        op,
        source,
        atlas,
        proof: diagnostics,
        signal,
        pageId: i >= 2 ? "page1" : undefined,
      });
      const assertions = [];
      if (i < 2) {
        const decision = wikiInstruction([setup, source], 1, space.name, [
          { kind: "open", operation: op },
        ]);
        if (!decision || !("assertions" in decision))
          throw Error("No matching assertion");
        expect(decision.expected).toEqual(source.expected);
        for (const assertion of decision.assertions) {
          await check(page, assertion, atlasOrigin);
          assertions.push({ ...assertion, status: "Passed" });
        }
      }
      if (i === 0)
        await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue(
          "Sprint retrospective",
        );
      if (i === 1)
        await expect(page.getByText("Sprint overview")).toBeVisible();
      if (i === 2) await expect(page.getByText("Published text")).toBeVisible();
      if (i === 3)
        expect(await page.evaluate(() => localStorage.comment)).toBeUndefined();
      if (i === 4) {
        await expect(page.getByText("Ready to review")).toBeVisible();
        expect(diagnostics).toContain(
          "Displayed author matches the verified editor account.",
        );
      }
      results.push({
        step: i + 1,
        status: "Passed",
        role: "editor",
        operations: [op],
        actions: [],
        assertions,
        diagnostics,
        expected: steps[i].expected,
        actual: diagnostics.at(-1),
        evidence: [],
      });
    }
    await expect(
      runWikiOperation({
        wiki: page,
        atlas,
        signal,
        pageId: "foreign",
        proof: [],
        op: operation.parse({
          view: "publish",
          role: "editor",
          item: "Review",
          text: "Unexpected",
        }),
      }),
    ).rejects.toThrow("Unknown page");
    await expect(page.getByText("Published text")).toBeVisible();
  } finally {
    await atlas.cleanup();
  }
  expect(clean).toEqual(["owned"]);
  expect(space.cleanup).toBe("Verified absent");
  return { steps, results };
}

test("a tester reviews actual Wiki template, publication and saved comment observations after reloading QA Studio", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const { steps, results } = await exerciseWiki(await browser.newPage());
    const caseId = randomUUID(),
      execution = randomUUID();
    await withAIWorkspace(
      async (page) => {
        const stage = page.getByRole("button", {
          name: "FL-914 Test Executor",
          exact: true,
        });
        await stage.click();
        const detail = page.locator(".browserResults");
        await expect(detail).toContainText("1 Passed · 0 Failed · 0 Blocked");
        await page.reload();
        await stage.click();
        await detail.getByText("Results and evidence").click();
        for (const [n, receipt] of [
          [1, "Proposed title: Sprint retrospective"],
          [
            2,
            "Verified heading and section content after reopening: Sprint overview",
          ],
          [3, "Published version 2 from version 1"],
          [4, "entered an unsent page comment"],
          [5, "permanent link after reload"],
        ] as const) {
          await detail.getByText("Step " + n + " · Passed").click();
          await expect(detail).toContainText(receipt);
        }
        const href = await detail
          .getByRole("link", { name: "Download report" })
          .getAttribute("href");
        const data = await (
          await page.request.get(new URL(href!, page.url()).href)
        ).json();
        expect(data.steps.map((s: any) => s.operations)).toEqual(
          results.map((s) => s.operations),
        );
      },
      {
        setup: async (client) => {
          await client.query(
            "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES('FL-914','FL','owner','Wiki review','Test','1')",
          );
          await client.query(
            "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL','FL-914','Wiki review','v1',$2)",
            [caseId, JSON.stringify(steps)],
          );
          const {
            rows: [message],
          } = await client.query(
            "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL','FL-914','executor','user','/run') RETURNING id",
          );
          await client.query(
            "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','controlled-target','completed','Passed',$4,$5)",
            [
              execution,
              caseId,
              JSON.stringify({
                source_id: "FL-914",
                title: "Wiki review",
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

test("the initial space view refuses foreign links and checks starter controls without creating substitute sections", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  const page = await browser.newPage();
  const { openFromSpace, baselineLink } =
    await import("../../server/wiki-baseline");
  const { inspectStarter } = await import("../../server/wiki-starter");
  const atlas = new AtlasFixtures(
    new AtlasApi("owner", "fixture"),
    new AtlasApi("other", "fixture"),
    async () => {},
  );
  const space = {
    id: "space",
    key: "QS1",
    name: "Owned",
    pages: [{ title: "Project", section: "", restricted: false, id: "own" }],
    secondRole: "editor" as const,
    cleanup: "Pending",
  };
  atlas.spaces.push(space);
  let visits = 0;
  try {
    await page.route("**/*", (r) => {
      const url = r.request().url();
      if (url === atlasOrigin + "/wiki/QS1")
        return r.fulfill({
          contentType: "text/html",
          body: '<main><h1>Owned</h1><p>No pages yet.</p><button>Apply starter structure</button><a href="/wiki/p/other">Project</a></main>',
        });
      if (url === atlasOrigin + "/wiki/p/own") {
        visits++;
        return r.fulfill({
          contentType: "text/html",
          body: "<main><h1>Project</h1></main>",
        });
      }
      return r.abort();
    });
    await page.goto(atlasOrigin + "/wiki/QS1");
    expect(await inspectStarter(page, space, [])).toBeUndefined();
    await expect(baselineLink(page, atlas)).rejects.toThrow(
      "Unexpected space link",
    );
    expect(visits).toBe(0);
    await page
      .getByRole("link")
      .evaluate((a) => a.setAttribute("href", "/wiki/p/own"));
    const proof: string[] = [];
    await openFromSpace(
      page,
      atlas,
      { role: "editor", view: "openFromSpace", item: "Project" },
      new AbortController().signal,
      proof,
    );
    expect(visits).toBe(1);
    expect(proof[0]).toContain("Project");
  } finally {
    await browser.close();
  }
});
