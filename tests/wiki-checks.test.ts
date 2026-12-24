import { test } from "node:test";
import assert from "node:assert/strict";
import { manualTargets, referenceOnly } from "../server/wiki-checks";
import type { Recipe } from "../server/executor-world";
import { ProjectFixture } from "../server/flow-fixtures";
import { ExecutorWorld } from "../server/executor-world";
import { chromium } from "@playwright/test";
import { observationTarget, openBrowser } from "../server/browser-executor";

test("only a saved reference may be verified without a rendered task row", () => {
  const request = {
    action: "Relate table fixtures to T",
    data: "Include T in a task table",
    expected:
      "Both pages contain T in a saved table. Access permissions remain unchanged.",
  };
  assert.equal(referenceOnly(request), true);
  assert.equal(
    referenceOnly({
      ...request,
      expected: "The saved fixtures provide one table relationship.",
    }),
    true,
  );
  for (const expected of [
    "The first row contains T.",
    "The table relationship is visible.",
    "The table shows the issue summary.",
    "The key resolves to a task.",
    "The task appears.",
    "A table exists.",
  ])
    assert.equal(referenceOnly({ ...request, expected }), false);
  assert.equal(
    referenceOnly({ ...request, action: "Display the table row" }),
    false,
  );
  assert.equal(referenceOnly(), false);
});
test("manual checks must bind two distinct declared task views and the exact pages", () => {
  const recipe: Recipe = {
    tasks: ["T-A", "T-B"],
    pages: ["A", "B"].map((id) => ({
      title: "Notes " + id,
      task: "T-" + id,
      relation: "none",
      section: "",
      restricted: false,
    })),
  };
  const setup = {
    action: "Prepare independent fixtures.",
    data: "Right-panel run: task T-A and page 'Notes A'. Full-page run: task T-B and page 'Notes B'. Account has permission to manage links.",
    expected: "Available",
  };
  const source = {
    action: "Manually link the page.",
    data: "T-A in the right panel and T-B on the full task page.",
    expected: "Page is linked.",
  };
  assert.deepEqual(
    manualTargets(recipe, setup, source).map((r) => [r.task, r.title, r.view]),
    [
      ["T-A", "Notes A", "panel"],
      ["T-B", "Notes B", "full"],
    ],
  );
  assert.deepEqual(
    manualTargets(
      recipe,
      { ...setup, data: setup.data.split("Account")[0] },
      source,
    ),
    [],
  );
  assert.deepEqual(
    manualTargets(recipe, setup, {
      ...source,
      data: "T-B in the right panel and T-A on the full task page.",
    }),
    [],
  );
  assert.deepEqual(
    manualTargets(recipe, setup, { ...source, action: "Review linked pages." }),
    [],
  );
  for (const page of recipe.pages) page.relation = "manual";
  const unlink = {
    action: "Unlink the selected page.",
    data: "Unlink 'Notes A' in the right panel and 'Notes B' on the full page.",
    expected: "Other pages remain.",
  };
  assert.equal(manualTargets(recipe, setup, unlink).length, 2);
  recipe.pages[0].restricted = true;
  assert.deepEqual(manualTargets(recipe, setup, unlink), []);
});

test("a lost create response and delayed project listing never replay the write", async () => {
  let created: any,
    submissions = 0,
    reads = 0;
  const fixture = new ProjectFixture(
    async () => {},
    async (...args: string[]) => {
      const op = args.slice(0, 2).join(" ");
      if (op === "whoami") return { uid: "owner" };
      if (op === "user list")
        return [
          { email: "edit", uid: "a" },
          { email: "read", uid: "b" },
        ];
      if (op === "project list") return created && ++reads > 1 ? [created] : [];
      if (op === "project create") {
        submissions++;
        created = { key: args[2], name: args[3], leadUid: "owner" };
        throw Error("response lost");
      }
      if (op === "project members") return { members: ["a", "b"] };
      if (op === "project role") return {};
      if (op === "issue create" || op === "issue show")
        return {
          key: created.key + "-1",
          projectKey: created.key,
          type: "task",
          title: "T · " + created.key,
        };
      throw Error("Unexpected command");
    },
    async () => ({ QA_A_LOGIN: "edit", DEV_B_LOGIN: "read" }),
    () => "owner",
  );
  await fixture.provision(["T"], new AbortController().signal);
  assert.equal(submissions, 1);
  assert.equal(fixture.ledger.issues.T, created.key + "-1");
  assert.equal(reads, 2);
});

test("the same Flow view must show a restricted link to its editor before a reader absence is conclusive", async () => {
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    const reader = await browser.newPage(),
      editor = await browser.newPage();
    const visible =
      '<div data-testid="atlas-pages"><a href="https://ap-wiki-dev.web.app/wiki/p/shared">Shared</a></div>';
    const both = visible.replace(
      "</div>",
      '<a href="https://ap-wiki-dev.web.app/wiki/p/private">Private</a></div>',
    );
    await reader.route("**/*", (route) =>
      route.fulfill({ contentType: "text/html", body: visible }),
    );
    await reader.goto("https://example.test/browse/TEST-1");
    await editor.setContent(both);
    const fixture = new ExecutorWorld(
      { page: editor } as any,
      "",
      new AbortController().signal,
      openBrowser,
    );
    fixture.project.ledger.issues.T = "TEST-1";
    const restricted = {
      title: "Private",
      task: "T",
      section: "Folder",
      restricted: true,
      relation: "manual",
    };
    Object.assign(fixture, {
      reader: { page: reader },
      config: { tasks: ["T"], pages: [restricted] },
      atlas: { spaces: [{ pages: [{ ...restricted, id: "private" }] }] },
    });
    fixture.open = async (op) => {
      assert.deepEqual(op, { role: "editor", view: "full", item: "T" });
      return editor;
    };
    const source = {
      action: "Inspect the task",
      data: "T",
      expected: "Private pages stay hidden.",
    };
    const valid = await fixture.checkRestrictedVisibility(reader, source);
    assert.equal(valid?.inconclusive, false);
    assert.equal(valid?.leak, false);
    await editor.setContent(visible);
    const ambiguous = await fixture.checkRestrictedVisibility(reader, source);
    assert.equal(ambiguous?.inconclusive, true);
    await reader.setContent(both);
    assert.equal(
      (await fixture.checkRestrictedVisibility(reader, source))?.leak,
      true,
    );
  } finally {
    await browser.close();
  }
});

test("relative assertions follow the approved Atlas page only inside a verified fixture", () => {
  const flow = "https://intra-hub-dev.web.app/";
  const atlas = "https://ap-wiki-dev.web.app";
  const page = {
    url: () => atlas + "/tasks/QS1-1",
  } as import("playwright").Page;
  assert.equal(observationTarget(page, flow), flow);
  assert.equal(observationTarget(page, flow, { owns: () => true }), atlas);
  assert.throws(
    () => observationTarget(page, flow, { owns: () => false }),
    /outside/,
  );
  assert.throws(
    () => observationTarget(page, "https://other.test", { owns: () => true }),
    /outside/,
  );
});
