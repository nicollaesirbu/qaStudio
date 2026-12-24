import { FileBlob, SpreadsheetFile, Workbook } from "@oai/artifact-tool";
import assert from "node:assert/strict";
import fs from "node:fs/promises";

const { source, title, revision, cases, requirements } = JSON.parse(
  await fs.readFile("input.json", "utf8"),
);
assert.match(source, /^[A-Z][A-Z0-9]*-\d+$/);
assert.ok(cases.length);
const book = Workbook.create({ defaultFont: "Helvetica Neue" });
const coverage = book.worksheets.add("Coverage");
const steps = book.worksheets.add("Steps");
const links = book.worksheets.add("Traceability");
const green = "#124F40",
  tint = "#DFF2E9";
const font = { name: "Helvetica Neue", size: 10, color: "#213F38" };
// Keep formula-shaped data, ISO revisions, leading zeros and quoted literals as exact text.
const text = (v) => (typeof v === "string" && v.startsWith("=") ? "'" + v : v);
const records = [];

function rowHeight(values, widths) {
  const lines = values.map((value, index) =>
    String(value ?? "")
      .split("\n")
      .reduce(
        (sum, line) =>
          sum + Math.max(1, Math.ceil(line.length / (widths[index] * 0.87))),
        0,
      ),
  );
  return Math.min(400, Math.max(25, Math.max(...lines) * 14 + 7));
}
function table(sheet, heading, headers, widths, rows, numbers = []) {
  const count = widths.length;
  const area = (row, height = 1) =>
    sheet.getRangeByIndexes(row - 1, 1, height, count);
  sheet.showGridLines = false;
  sheet.getRange("A1").format.columnWidth = 2;
  area(1, rows.length + 8).format.font = font;
  widths.forEach((width, i) => {
    sheet.getCell(0, i + 1).format.columnWidth = width;
  });
  sheet.getRange("B2").values = [[heading]];
  area(2).format.font = { ...font, size: 14, bold: true, color: green };
  area(2).format.rowHeight = 24;
  area(2).format.borders = { bottom: { style: "thin", color: "#91C1B1" } };
  sheet.getRange("B3").values = [[sheet.name]];
  sheet.getRange("A8").values = [["x"]];
  sheet.getRange("A8").format.font = { ...font, color: "#B0C8BD" };
  const data = area(8, rows.length + 1);
  data.setNumberFormat("@");
  data.values = [headers, ...rows.map((row) => row.map(text))];
  const list = sheet.tables.add(data, true, sheet.name + "Data");
  list.style = "TableStyleLight9";
  list.showFilterButton = true;
  data.format.font = font;
  data.format.wrapText = true;
  data.format.verticalAlignment = "center";
  area(8).format.fill = tint;
  area(8).format.font = { ...font, bold: true, color: green };
  area(8).format.horizontalAlignment = "center";
  area(8).format.rowHeight = 33;
  for (const index of numbers) {
    const column = sheet.getRangeByIndexes(8, index + 1, rows.length, 1);
    column.format.horizontalAlignment = "right";
    column.setNumberFormat("#,##0");
  }
  rows.forEach((row, i) => {
    area(i + 9).format.rowHeight = rowHeight(row, widths);
  });
  sheet.freezePanes.freezeRows(8);
  sheet.freezePanes.freezeColumns(2);
  records.push({ name: sheet.name, headers, rows });
}

const allSteps = cases.flatMap((c) =>
  c.steps.map((s, i) => [c.label, i + 1, s.action, s.data, s.expected]),
);
const last = cases.length + 8;
table(
  coverage,
  `Test analysis for ${source}`,
  [
    "Test case",
    "Scenario",
    "Design status",
    "Source excerpt",
    "Open decision",
    "Steps",
  ],
  [20, 43, 23, 48, 40, 13],
  cases.map((c) => [
    c.label,
    c.title,
    c.status,
    c.criterion,
    c.decision,
    c.steps.length,
  ]),
  [5],
);
table(
  steps,
  `Test procedure for ${source}`,
  ["Test case", "Step", "Action", "Test data", "Expected result"],
  [18, 12, 38, 57, 54],
  allSteps,
  [1],
);
table(
  links,
  `Source and case versions for ${source}`,
  [
    "Test case",
    "Source revision at analysis",
    "Compared with imported item",
    "Case revision",
    "Test case ID",
    "Functional hash",
    "Original functional hash",
    "Manual confirmation (UTC)",
  ],
  [20, 31, 31, 17, 42, 38, 38, 30],
  cases.map((c) => [
    c.label,
    c.sourceRevision,
    c.match,
    c.revision,
    c.id,
    c.hash,
    c.originalHash ?? null,
    c.confirmedAt ?? null,
  ]),
  [3],
);

if (requirements.length) {
  const sheet = book.worksheets.add("Requirements");
  table(
    sheet,
    `Acceptance criteria for ${source}`,
    [
      "Reference",
      "Imported criterion",
      "Ready cases",
      "Cases needing clarification",
      "Source mapping",
    ],
    [17, 62, 36, 36, 28],
    requirements.map(({ reference, text, ready, pending }) => [
      reference,
      text,
      ready.join("\n"),
      pending.join("\n"),
      ready.length
        ? "Quoted"
        : pending.length
          ? "Pending clarification"
          : "Review mapping",
    ]),
  );
  sheet.getRange("B5").values = [
    ["Each reference follows the list order in the imported Flow item."],
  ];
  sheet.getRange("B6").values = [
    [
      "Only unique excerpts from the same source revision link cases here. Review the full steps to confirm coverage.",
    ],
  ];
  sheet
    .getRange(`F9:F${requirements.length + 8}`)
    .conditionalFormats.add("containsText", {
      text: "Review mapping",
      format: { fill: "#FFF1CC", font: { color: "#774F0E", bold: true } },
    });
}

const summary = coverage.getRange("B5:E6");
coverage.getRange("B5:E5").values = [
  ["Cases", "Ready", "Needs clarification", "Steps"],
];
coverage.getRange("B6:E6").formulas = [
  [
    `=COUNTA(B9:B${last})`,
    `=COUNTIF(D9:D${last},"Ready")`,
    `=COUNTIF(D9:D${last},"Needs clarification")`,
    `=COUNT(Steps!C9:C${allSteps.length + 8})`,
  ],
];
summary.format.horizontalAlignment = "center";
summary.format.verticalAlignment = "center";
summary.format.rowHeight = 18;
coverage.getRange("B6:E6").format.font = { ...font, bold: true, color: green };
coverage.getRange("B6:E6").setNumberFormat("#,##0");
coverage.getRange(`D9:D${last}`).conditionalFormats.add("containsText", {
  text: "Needs clarification",
  format: { fill: "#FFF1CC", font: { color: "#774F0E", bold: true } },
});
steps.getRange("B5").values = [
  ["Setup and actions appear in execution order for each case."],
];
steps.getRange("B6").values = [
  ["Refer to Coverage for open decisions before running a case."],
];
links.getRange("B5").formulas = [
  [`=HYPERLINK("https://intra-hub-dev.web.app/browse/${source}","${source}")`],
];
links.getRange("B5").format.font = {
  ...font,
  color: "#166248",
  underline: "single",
};
links.getRange("C5:C6").setNumberFormat("@");
links.getRange("C5").values = [[text(title)]];
links.getRange("B6").values = [["Imported revision"]];
links.getRange("C6").values = [[text(revision)]];
links.getRange("C5:C6").format.wrapText = false;
book.recalculate();
await (await SpreadsheetFile.exportXlsx(book)).save("report.xlsx");

// Reopen each download. Never return a partial workbook, a lost step or an injected formula.
const saved = await SpreadsheetFile.importXlsx(
  await FileBlob.load("report.xlsx"),
);
for (const [index, { name, headers, rows }] of records.entries()) {
  const sheet = saved.worksheets.getItemAt(index);
  assert.equal(sheet.name, name);
  const area = sheet.getRangeByIndexes(7, 1, rows.length + 1, headers.length);
  assert.ok(area.formulas.flat().every((f) => !f));
  const [header, ...body] = area.values;
  assert.deepEqual(header, headers);
  rows.forEach((row, i) =>
    row.forEach((value, j) => {
      const actual = body[i][j];
      assert.ok(
        actual === value || (value === "" && actual === null),
        "Workbook cell mismatch",
      );
    }),
  );
}
const waiting = cases.filter((c) => c.status === "Needs clarification").length;
assert.deepEqual(
  saved.worksheets.getItem("Coverage").getRange("B6:E6").values[0],
  [cases.length, cases.length - waiting, waiting, allSteps.length],
);
assert.equal(
  saved.worksheets.getItem("Traceability").getRange("B5").values[0][0],
  source,
);
if (process.argv.includes("--verify")) {
  for (const { name, headers, rows } of records) {
    const range = `A1:${String.fromCharCode(65 + headers.length)}${8 + Math.min(rows.length, 5)}`;
    const inspect = await saved.inspect({
      kind: "table",
      sheetId: name,
      range,
      include: "values,formulas",
      maxChars: 450,
    });
    console.log(inspect.ndjson);
    const png = await saved.render({
      sheetName: name,
      range,
      scale: 1,
      format: "png",
    });
    await fs.writeFile(name + ".png", new Uint8Array(await png.arrayBuffer()));
  }
  console.log(
    (
      await saved.inspect({
        kind: "match",
        searchTerm:
          "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
        options: { useRegex: true, maxResults: 10 },
      })
    ).ndjson,
  );
}
