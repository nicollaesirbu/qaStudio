import { parseDecision } from "../server/live-browser";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  taskTableSetup,
  taskTableTurn,
  selectedTaskAliases,
  tableOperation,
  inspectKeyConfiguration,
  inspectTaskRows,
  checkEmptyTable,
  emptyTableText,
  TaskRowsMismatch,
} from "../server/wiki-task-table";
import { validateRecipe } from "../server/executor-world";
import { persistentTableSteps, listTableSteps } from "./support/task-table";
import { chromium } from "@playwright/test";
test("key-table fixtures preserve exact titles, data, selectors and operation order", () => {
  for (const steps of [persistentTableSteps, listTableSteps]) {
    const r = taskTableSetup(steps[0]);
    assert.ok(r);
    assert.deepEqual(validateRecipe(JSON.stringify(r), steps[0]), r);
    const first = taskTableTurn(steps, 1, []) as any;
    assert.equal(first.open.view, "keyTable");
    assert.equal(tableOperation(first.open, steps[1]), true);
    assert.equal(
      tableOperation({ ...first.open, role: "reader" }, steps[1]),
      false,
    );
    const finished = taskTableTurn(steps, 1, [
      { kind: "open", operation: first.open },
    ]);
    assert.equal(finished?.expected, steps[1].expected);
    assert.ok(
      parseDecision(
        JSON.stringify(finished),
        steps[1],
        "https://ap-wiki-dev.web.app/",
      ),
    );
    assert.ok(
      parseDecision(
        JSON.stringify(taskTableTurn(steps, 0, [])),
        steps[0],
        "https://intra-hub-dev.web.app/",
      ),
    );
    assert.equal(
      taskTableTurn(steps, 1, [
        { kind: "open", operation: { ...first.open, text: "T-OTHER" } },
      ]),
      undefined,
    );
  }
  assert.deepEqual(selectedTaskAliases("keys [${T.key}, ${T-NEXT.key}]"), [
    "T",
    "T-NEXT",
  ]);
  assert.equal(selectedTaskAliases("keys [FL-1]"), undefined);
  assert.equal(
    taskTableSetup({
      ...persistentTableSteps[0],
      data: persistentTableSteps[0].data + " Create sprint S.",
    }),
    undefined,
  );
  assert.equal(
    taskTableTurn(
      [
        ...persistentTableSteps.slice(0, 2),
        {
          ...persistentTableSteps[2],
          expected: "Additionally verify all rows rendered.",
        },
      ],
      2,
      [],
    ),
    undefined,
  );
});
test("real browser distinguishes saved configuration from exact rendered rows", async () => {
  const browser = await chromium.launch({
      channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
    }),
    page = await browser.newPage();
  try {
    await page.setContent(
      `<button>Edit</button><div data-issue-table><button aria-label="Task table settings"></button><p>No tasks found for these keys, or you do not have access to them.</p></div><input role="combobox" aria-label="Source" value="List of keys"><input aria-label="Value" value="QS1-1, QS1-2">`,
    );
    await inspectKeyConfiguration(page, ["QS1-1", "QS1-2"]);
    await page
      .locator("[data-issue-table]")
      .evaluate(
        (el) =>
          (el.innerHTML =
            '<div data-issue-row="QS1-2">QS1-2 Second</div><div data-issue-row="QS1-1">QS1-1 First</div>'),
      );
    await inspectTaskRows(
      page,
      [
        { key: "QS1-1", title: "First" },
        { key: "QS1-2", title: "Second" },
      ],
      ["QS1-3"],
    );
  } finally {
    await browser.close();
  }
});

test("only a verified empty response bound to the exact saved selection proves missing rows", () => {
  const selected = ["QA-1", "QA-2"],
    header = "Tasks · List of keys: QA-1, QA-2";
  assert.throws(
    () => checkEmptyTable(selected, 0, header, emptyTableText),
    TaskRowsMismatch,
  );
  checkEmptyTable(selected, 1, header, emptyTableText);
  checkEmptyTable(selected, 0, header, "Loading");
  checkEmptyTable(["QA-1"], 0, header, emptyTableText);
});
