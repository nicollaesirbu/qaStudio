import { expect, type Page, type Locator } from "@playwright/test";
import type { AtlasFixtures } from "./atlas-fixtures";
type Step = { action: string; data: string; expected: string };
export const additionsExpected =
  'The comparison identifies the selected first and third versions. "Second text" and "Third text" are visibly highlighted as additions. Unchanged "First text" is not marked as added. No particular highlight color or layout is assumed.';
export const deletionsExpected =
  '"First" is visibly represented as removed, whether highlighting operates on characters, words or the full changed line. The comparison identifies the first and third versions. "Second text", present only in the unselected second version, is absent from the comparison.';
export function comparisonKind(source: Step) {
  if (
    source.action !==
    "Compare the first version with the third through the Wiki UI as QA Editor A"
  )
    return;
  if (
    source.expected === additionsExpected &&
    /; comparison view; baseline first version "First text"; target third version "First text\\nSecond text\\nThird text"\.$/.test(
      source.data,
    )
  )
    return "added";
  if (
    source.expected === deletionsExpected &&
    /; comparison view; baseline first version "First text"; target third version "Third text"\.$/.test(
      source.data,
    )
  )
    return "removed";
}
async function visiblyMarked(row: Locator) {
  await expect(row).toBeVisible();
  await expect
    .poll(() =>
      row.evaluate((el) => {
        const s = getComputedStyle(el),
          p = el.parentElement ? getComputedStyle(el.parentElement) : null;
        return (
          (s.backgroundColor !== p?.backgroundColor &&
            !["transparent", "rgba(0, 0, 0, 0)"].includes(s.backgroundColor)) ||
          s.textDecorationLine.includes("line-through") ||
          (parseFloat(s.borderLeftWidth) > 0 && s.borderLeftStyle !== "none")
        );
      }),
    )
    .toBe(true);
}
export async function verifyComparison(
  dialog: Locator,
  source: Step,
  proof: string[],
) {
  const kind = comparisonKind(source);
  if (!kind) return;
  await expect(
    dialog.getByText("Version 1 → version 3", { exact: true }),
  ).toBeVisible();
  const rows = dialog.locator("[data-diff]");
  await expect(rows).not.toHaveCount(0);
  if (kind === "added") {
    for (const text of ["Second text", "Third text"]) {
      const row = dialog.locator("[data-diff=added]").filter({ hasText: text });
      await expect(row).toHaveCount(1);
      await expect(row).toHaveText("+ " + text);
      await visiblyMarked(row);
    }
    await expect(dialog.locator("[data-diff=same]")).toHaveText("First text", {
      useInnerText: true,
    });
    await expect(
      dialog.locator("[data-diff=added]").filter({ hasText: "First text" }),
    ).toHaveCount(0);
    proof.push(
      "Verified Second text and Third text are visibly marked as additions; unchanged First text is marked same, not added.",
    );
  } else {
    const removed = dialog
      .locator("[data-diff=removed]")
      .filter({ hasText: "First" });
    await expect(removed).toHaveCount(1);
    await visiblyMarked(removed);
    await expect(rows.filter({ hasText: "Second text" })).toHaveCount(0);
    proof.push(
      "Verified First is visibly marked removed and Second text from the unselected version is absent.",
    );
  }
}
type Metadata = { version: number; published: string; author: string };
const originals = new WeakMap<AtlasFixtures, Map<string, Metadata[]>>();
export async function historyMetadata(dialog: Locator, atlas: AtlasFixtures) {
  const headers = await dialog.getByRole("columnheader").allInnerTexts(),
    published = headers.indexOf("Published"),
    author = headers.indexOf("Changed By");
  if (published < 0 || author < 0)
    throw Error("History metadata columns unavailable");
  const rows = dialog
    .getByRole("row")
    .filter({ has: dialog.page().getByRole("checkbox") });
  const result: Metadata[] = [];
  for (const row of await rows.all()) {
    const label = await row.getByRole("checkbox").getAttribute("aria-label"),
      version = Number(label?.match(/^Select version (\d+)$/)?.[1]);
    const date = row.getByRole("cell").nth(published),
      writer = row.getByRole("cell").nth(author).locator("p");
    await expect(date).toBeVisible();
    await expect(writer).toBeVisible();
    const time = (await date.innerText()).trim(),
      name = (await writer.innerText()).trim();
    if (!version || !time || !atlas.matchesAuthor("editor", name))
      throw Error("Unverified original history metadata");
    result.push({ version, published: time, author: name });
  }
  return result;
}
export async function rememberHistory(
  dialog: Locator,
  atlas: AtlasFixtures,
  id: string,
  proof: string[],
) {
  const snapshot = await historyMetadata(dialog, atlas);
  if (
    snapshot.length !== 3 ||
    snapshot.map((v) => v.version).join(",") !== "3,2,1"
  )
    throw Error("Expected three ordered original versions");
  let map = originals.get(atlas);
  if (!map) {
    map = new Map();
    originals.set(atlas, map);
  }
  if (map.has(id)) throw Error("Original history already captured");
  map.set(id, snapshot);
  proof.push(
    "Captured original version identities 3, 2, 1 with verified editor author and displayed publication times for later comparison.",
  );
}
export async function retainedHistory(
  dialog: Locator,
  atlas: AtlasFixtures,
  id: string,
  proof: string[],
) {
  const before = originals.get(atlas)?.get(id);
  if (!before) throw Error("Original history metadata was not captured");
  const current = await historyMetadata(dialog, atlas);
  if (current.length !== 4 || current[0].version !== 4)
    throw Error("Restoration did not create a distinct fourth entry");
  expect(current.slice(1)).toEqual(before);
  proof.push(
    "After restoration and reload, original version identities 3, 2, 1 retain their exact order, editor author and displayed publication time values.",
  );
}
