import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import { historyCases } from "./support/history-cases";
import { wikiInstruction, explicitWikiRecipe } from "../server/wiki-decisions";
import { parseDecision } from "../server/live-browser";
import {
  comparisonKind,
  verifyComparison,
  rememberHistory,
  retainedHistory,
} from "../server/wiki-history-checks";
test("history decisions retain every comparison and restoration obligation and refuse extra outcomes", () => {
  for (const c of historyCases.filter((c) => !c.id.startsWith("aa802"))) {
    assert.ok(explicitWikiRecipe(c.steps[0]));
    for (let i = 0; i < c.steps.length; i++) {
      const first = wikiInstruction(c.steps, i, "Owned", []);
      assert.ok(first, c.title + " step " + i);
      parseDecision(
        JSON.stringify(first),
        c.steps[i],
        "https://ap-wiki-dev.web.app/",
      );
      if ("open" in first) {
        const done = wikiInstruction(c.steps, i, "Owned", [
          { kind: "open", operation: first.open },
        ]);
        assert.ok(done && "assertions" in done);
        assert.equal(done.expected, c.steps[i].expected);
        parseDecision(
          JSON.stringify(done),
          c.steps[i],
          "https://ap-wiki-dev.web.app/",
        );
      }
    }
  }
  assert.equal(
    comparisonKind({
      ...historyCases[0].steps[1],
      expected: historyCases[0].steps[1].expected + " Also preserve comments.",
    }),
    undefined,
  );
  const time = historyCases.find((c) => c.id.startsWith("aa802"))!;
  assert.equal(wikiInstruction(time.steps, 3, "Owned", []), undefined);
});
test("real browser verifies visible diff semantics and immutable original history metadata", async () => {
  const browser = await chromium.launch({
      channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
    }),
    page = await browser.newPage();
  try {
    await page.setContent(
      '<div role="dialog"><p>Version 1 → version 3</p><div data-diff="same">First text</div><div data-diff="added" style="background:lightgreen">+ Second text</div><div data-diff="added" style="background:lightgreen">+ Third text</div></div>',
    );
    const dialog = page.getByRole("dialog"),
      proof: string[] = [];
    await verifyComparison(dialog, historyCases[0].steps[1], proof);
    assert.match(proof[0], /not added/);
    await page.setContent(
      '<div role="dialog"><p>Version 1 → version 3</p><div data-diff="removed" style="background:pink">− First text</div><div data-diff="added" style="background:lightgreen">+ Third text</div></div>',
    );
    await verifyComparison(dialog, historyCases[1].steps[1], proof);
    assert.match(proof[1], /unselected/);
    const row = (n: number) =>
      `<tr><td><input type="checkbox" aria-label="Select version ${n}"></td><td>v. ${n}</td><td>Original time ${n}</td><td><p>editor@example.test</p></td></tr>`;
    await page.setContent(
      '<div role="dialog"><table><thead><tr><th></th><th>Version</th><th>Published</th><th>Changed By</th></tr></thead><tbody>' +
        [3, 2, 1].map(row).join("") +
        "</tbody></table></div>",
    );
    const atlas = {
      matchesAuthor: (role: string, name: string) =>
        role === "editor" && name === "editor@example.test",
    } as any;
    await rememberHistory(dialog, atlas, "owned", proof);
    await page
      .locator("tbody")
      .evaluate((e, r) => e.insertAdjacentHTML("afterbegin", r), row(4));
    await retainedHistory(dialog, atlas, "owned", proof);
    await page
      .getByRole("cell", { name: "Original time 2", exact: true })
      .evaluate((e) => (e.textContent = "Changed time"));
    await assert.rejects(retainedHistory(dialog, atlas, "owned", []));
    await assert.rejects(
      retainedHistory(dialog, atlas, "foreign", []),
      /not captured/,
    );
  } finally {
    await browser.close();
  }
});
