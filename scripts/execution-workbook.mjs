import { Workbook, SpreadsheetFile, FileBlob } from "@oai/artifact-tool";
import fs from "node:fs/promises";
import assert from "node:assert/strict";
const tables = JSON.parse(await fs.readFile("input.json", "utf8"));
const book = Workbook.create({ defaultFont: "Helvetica Neue" });
for (const [n, { name, widths, rows }] of tables.entries()) {
  const sheet = book.worksheets.add(name);
  const range = sheet.getRangeByIndexes(0, 0, rows.length, widths.length);
  range.values = rows.map((row) =>
    row.map((value) =>
      typeof value === "string" && value.startsWith("=") ? "'" + value : value,
    ),
  );
  if (rows.length > 1) {
    const table = sheet.tables.add(range, true, "ExecutionData" + n);
    table.style = "TableStyleLight9";
    table.showFilterButton = true;
  }
  range.format.font = { name: "Helvetica Neue", size: 10, color: "#193B35" };
  range.format.verticalAlignment = "center";
  range.format.wrapText = true;
  const header = sheet.getRangeByIndexes(0, 0, 1, widths.length);
  header.format.fill = "#DCF1E8";
  header.format.font = {
    name: "Helvetica Neue",
    size: 10,
    bold: true,
    color: "#123F38",
  };
  header.format.horizontalAlignment = "center";
  header.format.rowHeight = 34;
  widths.forEach((width, i) => {
    const col = sheet.getRangeByIndexes(0, i, rows.length, 1);
    col.format.columnWidth = width;
    if (rows.length < 2) return;
    const body = sheet.getRangeByIndexes(1, i, rows.length - 1, 1);
    if (rows[0][i].endsWith("(UTC)")) {
      body.values = rows.slice(1).map((r) => [r[i] ? new Date(r[i]) : null]);
      body.setNumberFormat("yyyy-mm-dd hh:mm:ss");
    }
    if (rows[0][i] === "Execution status") {
      for (const [value, fill] of [
        ["Failed", "#FEE2E2"],
        ["Blocked", "#FEF3C7"],
        ["Passed", "#DCFCE7"],
      ])
        body.conditionalFormats.add("containsText", {
          text: value,
          format: { fill },
        });
    }
  });
  for (let i = 1; i < rows.length; i++) {
    const lines = Math.max(
      ...rows[i].map((v, j) =>
        String(v ?? "")
          .split("\n")
          .reduce(
            (sum, s) =>
              sum + Math.max(1, Math.ceil(s.length / (widths[j] * 0.77))),
            0,
          ),
      ),
    );
    sheet.getRangeByIndexes(i, 0, 1, widths.length).format.rowHeight = Math.min(
      400,
      Math.max(34, lines * 16 + 7),
    );
  }
  sheet.freezePanes.freezeRows(1);
  sheet.freezePanes.freezeColumns(n === 2 ? 1 : 2);
}
book.recalculate();
await (await SpreadsheetFile.exportXlsx(book)).save("report.xlsx");
const reopened = await SpreadsheetFile.importXlsx(
  await FileBlob.load("report.xlsx"),
);
for (const [n, { name, widths, rows }] of tables.entries()) {
  const sheet = reopened.worksheets.getItemAt(n);
  assert.equal(sheet.name, name);
  const range = sheet.getRangeByIndexes(0, 0, rows.length, widths.length);
  assert.deepEqual(range.values[0], rows[0]);
  const saved = range.values;
  for (let i = 1; i < rows.length; i++) assert.equal(saved[i][0], rows[i][0]);
  if (process.argv.includes("--verify")) {
    const range = "A1:D" + Math.min(rows.length, 4);
    const check = await reopened.inspect({
      kind: "table",
      sheetId: name,
      range,
      include: "values,formulas",
      tableMaxRows: 4,
      tableMaxCols: 4,
      maxChars: 440,
    });
    console.log(name, rows.length - 1, check.ndjson.slice(0, 140));
    const png = await reopened.render({
      sheetName: name,
      range,
      scale: 0.8,
      format: "png",
    });
    await fs.writeFile(
      "sheet-" + n + ".png",
      new Uint8Array(await png.arrayBuffer()),
    );
  }
}
if (process.argv.includes("--verify")) {
  console.log(
    (
      await reopened.inspect({
        kind: "match",
        searchTerm:
          "#REF!|#DIV/0!|#VALUE!|#NAME\\?|#N/A|#NUM!|#NULL!|#SPILL!|#CALC!",
        options: { useRegex: true, maxResults: 10 },
      })
    ).ndjson.slice(0, 300),
  );
}
