import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAnalysis, casesCsv, csvColumns } from "../server/test-analysis";
const item = {
  title: 'Open "page", safely',
  needsClarification: false,
  steps: [
    {
      action: "Open page",
      data: "Line 1\nLine 2",
      expected: "Page is visible",
    },
  ],
};
test("analysis validates ordered cases and preserves clarification without inventing verdicts", () => {
  const result = parseAnalysis(
    JSON.stringify({ message: "Review", cases: [item] }),
  );
  assert.deepEqual(result.cases[0], item);
  assert.deepEqual(
    parseAnalysis('```json\n{"message":"Question?","cases":[]}\n```').cases,
    [],
  );
  for (const value of [
    "invalid",
    { message: "", cases: [] },
    { message: "Review", cases: [{ ...item, steps: [] }] },
    { message: "Review", cases: [{ ...item, verdict: "Passed" }] },
  ])
    assert.throws(
      () =>
        parseAnalysis(
          typeof value === "string" ? value : JSON.stringify(value),
        ),
      /No cases were saved/,
    );
});
test("CSV keeps the sample columns, ordered multiline steps, Unicode and safe spreadsheet cells", () => {
  const csv = casesCsv([
    {
      ...item,
      id: "TC-001",
      source_id: "FL-1",
      revision: 1,
      needs_clarification: false,
    },
  ]);
  assert.ok(csv.startsWith("\uFEFF" + csvColumns.join(",") + "\r\n"));
  assert.ok(csv.includes('"Open ""page"", safely"'));
  assert.ok(csv.includes('"1. Line 1\nLine 2"'));
  assert.ok(csv.includes('"Not run","False","Not executed"'));
  assert.ok(!csv.includes("Passed"));
  for (const title of [
    "=HYPERLINK(1)",
    " +SUM(1)",
    "@SUM(1)",
    "-1",
    "\tformula",
  ])
    assert.ok(
      casesCsv([
        { ...item, title, steps: [], needs_clarification: true },
      ]).includes("\"'" + title + '"'),
    );
  assert.ok(
    casesCsv([
      { ...item, title: "Specificație / Страница", steps: [] },
    ]).includes("Specificație / Страница"),
  );
});

test("CSV preserves a recorded verdict and build supplied for the current functional revision", () => {
  const csv = casesCsv([
    { ...item, verdict: "Failed", build: "0.4.60", steps: [] },
  ]);
  assert.ok(csv.includes('"Failed","False","0.4.60"'));
  assert.ok(!csv.includes('"Not run"'));
});
