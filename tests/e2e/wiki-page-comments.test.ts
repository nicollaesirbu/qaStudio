import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { chromium, expect, type Page } from "@playwright/test";
import { membershipTarget } from "../support/atlas-membership";
import { ownSteps } from "../support/wiki-page-comments";
import { atlasOrigin } from "../../server/atlas-fixtures";
import {
  explicitWikiRecipe,
  wikiInstruction,
} from "../../server/wiki-decisions";
import { seedOwnComment } from "../../server/wiki-comments";
import {
  CommentPlacementMismatch,
  verifyUnderArticle,
} from "../../server/wiki-page-comments";
import { runWikiOperation } from "../../server/wiki-operations";
import { check } from "../../server/browser-executor";
import { withAIWorkspace } from "./support/ai-workspace";

const html = `<style>main{width:400px}aside{position:absolute;left:510px;top:0}</style>
<main><h1>Plan</h1><div role="textbox" contenteditable="false"><p>Summary</p></div><button onclick="feed.hidden=false">Comments</button></main>
<aside hidden id="feed" aria-label="Comments">
<button onclick="feed.hidden=true">Close comments</button>
<div id="slot"></div>
<button onclick="compose.hidden=false">Add a comment</button>
<div hidden id="compose"><textarea aria-label="Add a page comment" id="draft"></textarea>
<button onclick="localStorage.message=draft.value;draft.value='';compose.hidden=true;render()">Comment</button></div>
</aside>
<script>
function render(){
 if(!localStorage.message){slot.innerHTML='<p>Be the first to comment</p>';return;}
 slot.innerHTML='<p>Actor A</p><p>12/24/2026, 12:20:30 PM'+(localStorage.edited?' · edited':'')+'</p><p id="shown"></p><a aria-label="Link to this comment" href="#comment-original">Link</a><button id="edit">Edit</button><button id="removeNote">Delete</button>';
 shown.innerText=localStorage.message;
 edit.onclick=()=>{
   slot.innerHTML='<textarea id="revision" aria-label="Edit comment"></textarea><button id="saveEdit">Save</button>';
   revision.value=localStorage.message;
   saveEdit.onclick=()=>{localStorage.message=revision.value;localStorage.edited='yes';render()};
 };
 removeNote.onclick=()=>{if(confirm(localStorage.prompt||'Delete this comment?')){localStorage.removeItem('message');render()}};
}
render();
</script>`;
async function exercise(
  page: Page,
  remove: boolean,
  wrongConfirmation = false,
) {
  const sig = new AbortController().signal;
  const { atlas, checks, records } = membershipTarget(() => {});
  atlas.matchesAuthor = (who, v) => who === "editor" && v === "Actor A";
  const steps = ownSteps(remove),
    cfg = explicitWikiRecipe(steps[0])!;
  const results = [];
  try {
    await atlas.prepare(cfg.pages, sig);
    const pageId = atlas.spaces[0].pages[0].id;
    const url = atlasOrigin + "/wiki/p/" + pageId;
    await page.route("**/*", (route) =>
      route.request().url() === url
        ? route.fulfill({ body: html, contentType: "text/html;charset=utf-8" })
        : route.abort(),
    );
    await page.goto(url);
    if (wrongConfirmation)
      await page.evaluate(() => (localStorage.prompt = "Delete this space?"));
    for (const [index, source] of steps.entries()) {
      const events = [],
        proof: string[] = [];
      if (!index) {
        await seedOwnComment(
          page,
          atlas,
          proof,
          sig,
          "Plan",
          cfg.initialComment!,
        );
        if (!remove) {
          const diagnostic: string[] = [];
          await expect(
            verifyUnderArticle(page, "Initial note", diagnostic),
          ).rejects.toBeInstanceOf(CommentPlacementMismatch);
          expect(diagnostic.at(-1)).toContain("panel closed: 0");
          // A genuine feed below the document should satisfy the same check.
          await page
            .getByRole("complementary")
            .evaluate((el) => (el.style.cssText = "top:200px;left:20px"));
          await verifyUnderArticle(page, "Initial note", diagnostic);
          expect(diagnostic.at(-1)).toContain('"underArticle":1');
        }
      } else {
        const next = wikiInstruction(steps, index, "Owned", []);
        if (!next || !("open" in next)) throw Error("Missing operation");
        const op = next.open;
        const params = {
          wiki: page,
          op,
          source,
          atlas,
          pageId,
          proof,
          signal: sig,
        };
        if (wrongConfirmation) {
          await expect(runWikiOperation(params)).rejects.toThrow(
            "Exact comment confirmation unavailable",
          );
          expect(await page.evaluate(() => localStorage.message)).toEqual(
            "Initial note",
          );
          return { steps, results };
        }
        await runWikiOperation(params);
        events.push({ kind: "open", operation: op });
      }
      const finish = wikiInstruction(steps, index, "Owned", events);
      if (!finish || !("assertions" in finish)) throw Error("Missing checks");
      const assertions = [];
      for (const a of finish.assertions) {
        await check(page, a, atlasOrigin);
        assertions.push({ ...a, status: "Passed" });
      }
      results.push({
        step: index + 1,
        status: "Passed",
        role: "editor",
        operations: events.map((e) => e.operation),
        actions: [],
        assertions,
        diagnostics: proof,
        expected: source.expected,
        actual: proof.at(-1),
        evidence: [],
      });
    }
    expect(await page.evaluate(() => localStorage.message)).toBe(
      remove ? undefined : "Rewritten note",
    );
    expect(checks[0]).toContain("QA-only membership verified");
    return { steps, results };
  } finally {
    await atlas.cleanup();
    expect(records.size).toBe(0);
    expect(atlas.spaces[0].cleanup).toBe("Verified absent");
  }
}

test("a tester can inspect the persisted edit and deletion checks and the executor refuses an unrelated confirmation", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const edit = await exercise(await browser.newPage(), false);
    const removal = await exercise(await browser.newPage(), true);
    await exercise(await browser.newPage(), true, true);
    const scenarios = [
      {
        ...edit,
        key: "FL-919",
        message: "Reopened the edited comment with unchanged author and link",
      },
      {
        ...removal,
        key: "FL-920",
        message:
          "The original message and comment link remain absent after reload.",
      },
    ];
    await withAIWorkspace(
      async (page) => {
        for (const { key, steps, message } of scenarios) {
          await page.reload();
          await page
            .getByRole("button", { name: key + " Test Executor", exact: true })
            .click();
          const detail = page.locator(".browserResults");
          await expect(detail).toContainText("1 Passed · 0 Failed · 0 Blocked");
          await detail.getByText("Results and evidence").click();
          await detail.getByText("Step " + steps.length + " · Passed").click();
          await expect(detail).toContainText(message);
        }
      },
      {
        setup: async (client) => {
          for (const { key, steps, results } of scenarios) {
            const id = randomUUID();
            await client.query(
              "INSERT INTO sources(id,project,user_id,title,body,revision) VALUES($1,'FL','owner','Page comments','Test','1')",
              [key],
            );
            await client.query(
              "INSERT INTO cases(id,user_id,project,source_id,title,functional_hash,steps) VALUES($1,'owner','FL',$2,'Page comments',$3,$4)",
              [id, key, key, JSON.stringify(steps)],
            );
            const {
              rows: [message],
            } = await client.query(
              "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES('owner','FL',$1,'executor','user','/run') RETURNING id",
              [key],
            );
            await client.query(
              "INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,state,verdict,results,request_key) VALUES($1,'owner','FL',$2,$3,'https://example.test/','QA','controlled-target','completed','Passed',$4,$5)",
              [
                randomUUID(),
                id,
                JSON.stringify({
                  source_id: key,
                  title: "Page comments",
                  revision: 1,
                  functional_hash: key,
                  steps,
                  chatMessage: message.id,
                }),
                JSON.stringify(results),
                randomUUID(),
              ],
            );
          }
        },
      },
    );
  } finally {
    await browser.close();
  }
});
