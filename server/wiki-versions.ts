import { verifyComparison, retainedHistory } from "./wiki-history-checks";
import { expect, type Page } from "@playwright/test";
import { atlasOrigin, type AtlasFixtures } from "./atlas-fixtures";
import type { Operation } from "./executor-world";

// These are declared prerequisites, never inferences from a desired outcome.
export function versionSetup(data: string, initial?: string) {
  if (/\bunpublished\b/i.test(data) && !/\bnot unpublished\b/i.test(data)) {
    if (!initial) throw Error("A literal unpublished body is required");
    return { draft: true as const };
  }
  if (!/\bexisting isolated (?:history|versions) prepared\b/i.test(data))
    return;
  const values = data
    .match(
      /\bfirst(?: version)? "([^"]+)", second(?: version)? "([^"]+)", third(?:\/current)?(?: version)? "([^"]+)"/i,
    )
    ?.slice(1);
  if (
    !values ||
    values[0] !== initial ||
    values.some((v) => v.length > 120 || /[<>@\n\r]/.test(v))
  )
    throw Error("Missing literal version prerequisites");
  return { versions: values };
}

const editor = (page: Page) =>
  page.getByRole("main").locator('[contenteditable="true"]');
const edit = (page: Page) =>
  page.getByRole("main").getByRole("button", { name: "Edit", exact: true });
const pageBody = (page: Page) =>
  page.getByRole("main").locator("[role=textbox][contenteditable=false]");
function assertText(text: string) {
  if (!text.trim() || /[<>@\n\r]/.test(text) || text.length > 120)
    throw Error("Unsupported page body");
}
const lines = (text: string) => text.split("\\n");
async function exactBody(page: Page, text: string, editable: boolean) {
  const body = editable ? editor(page) : pageBody(page);
  await expect(body).toBeVisible({ timeout: 12000 });
  await expect(body.locator(":scope > p")).toHaveText(lines(text), {
    useInnerText: true,
    timeout: 12000,
  });
  await expect(body.locator(":scope > *")).toHaveCount(lines(text).length);
}

export async function enterDraft(page: Page, text: string) {
  assertText(text);
  if (!(await editor(page).isVisible()))
    await edit(page).click({ timeout: 15000 });
  const area = editor(page);
  await expect(area).toBeEditable();
  await area.press("ControlOrMeta+a");
  const rows = lines(text);
  for (const [i, row] of rows.entries()) {
    if (i) await area.press("Enter");
    if (row) await area.pressSequentially(row);
  }
  await exactBody(page, text, true);
}

export async function publishDraft(
  page: Page,
  atlas: AtlasFixtures,
  id: string,
  text: string,
  signal: AbortSignal,
  proof: string[],
) {
  assertText(text);
  const n = await atlas.publishedVersion(id);
  if (await editor(page).isVisible()) {
    await exactBody(page, text, true);
  } else await enterDraft(page, text);
  signal.throwIfAborted();
  await page
    .getByRole("main")
    .getByRole("button", { name: "Update", exact: true })
    .click();
  await expect(edit(page)).toBeVisible({ timeout: 15000 });
  await expect
    .poll(() => atlas.publishedVersion(id), { timeout: 15000 })
    .toBe(n + 1);
  await page.reload();
  await expect(edit(page)).toBeVisible({ timeout: 15000 });
  await exactBody(page, text, false);
  proof.push(
    "Published version " +
      (n + 1) +
      " from version " +
      n +
      " via Update. Verified full body after reload: " +
      text,
  );
}
export async function verifyHistory(page: Page, version: number) {
  await page
    .getByRole("main")
    .getByRole("button", { name: "Page history", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Version History",
    exact: true,
  });
  await expect(dialog.getByRole("checkbox")).toHaveCount(version, {
    timeout: 12000,
  });
  for (let i = 1; i <= version; i++) {
    await expect(
      dialog.getByRole("checkbox", {
        name: "Select version " + i,
        exact: true,
      }),
    ).toBeVisible();
  }
  return dialog;
}

export async function restoreFirst(
  page: Page,
  op: Operation,
  atlas: AtlasFixtures,
  id: string,
  signal: AbortSignal,
  proof: string[],
  source?: { expected: string },
) {
  const n = await atlas.publishedVersion(id);
  if (n < 2 || n > 10 || !op.text || op.role !== "editor")
    throw Error("Expected an earlier version");
  // Read the exact earlier text before an irreversible confirmation.
  const dialog = await verifyHistory(page, n);
  const row = dialog.getByRole("row").filter({
    has: page.getByRole("checkbox", {
      name: "Select version 1",
      exact: true,
    }),
  });
  await row.getByRole("button", { name: "v. 1", exact: true }).click();
  await expect(
    dialog.locator("[role=textbox][contenteditable=false]"),
  ).toHaveText(op.text, { useInnerText: true });
  await row.getByRole("button", { name: "Restore", exact: true }).click();
  const confirm = page.getByRole("dialog", {
    name: "Revert item",
    exact: true,
  });
  await expect(
    confirm.getByRole("textbox", { name: "Comment", exact: true }),
  ).toHaveValue("Reverted from v. 1");
  signal.throwIfAborted();
  await confirm.getByRole("button", { name: "OK", exact: true }).click();
  await expect
    .poll(() => atlas.publishedVersion(id), { timeout: 15000 })
    .toBe(n + 1);
  await page.goto(atlasOrigin + "/wiki/p/" + id);
  await exactBody(page, op.text, false);
  const after = await verifyHistory(page, n + 1);
  if (
    source?.expected ===
    "Restoration completes while all three original history entries remain present."
  )
    await retainedHistory(after, atlas, id, proof);
  proof.push(
    "Restored the verified read-only first version as version " +
      (n + 1) +
      ". Verified all version numbers and full body after reload: " +
      op.text,
  );
}

export function publicationNumber(expected: string) {
  if (
    /\b(?:three (?:publication )?versions|third version contains)\b/i.test(
      expected,
    )
  )
    return 3;
  if (/\bsecond version contains\b/i.test(expected)) return 2;
  if (
    /\b(?:first version contains|creates exactly one version)\b/i.test(expected)
  )
    return 1;
}

export async function checkPublication(
  page: Page,
  atlas: AtlasFixtures,
  id: string,
  expected: string,
  proof: string[],
) {
  const n = publicationNumber(expected);
  if (!n) return;
  if ((await atlas.publishedVersion(id)) !== n)
    throw Error("Unexpected publication number");
  const history = await verifyHistory(page, n);
  const numbers = await history
    .getByRole("checkbox")
    .evaluateAll((els) => els.map((el) => el.getAttribute("aria-label")));
  const order = Array.from(
    { length: n },
    (_, i) => "Select version " + (n - i),
  );
  if (numbers.join("|") !== order.join("|"))
    throw Error("Unexpected history order");
  await expect(
    history.getByRole("button", {
      name: "CURRENT (v. " + n + ")",
      exact: true,
    }),
  ).toBeVisible();
  proof.push(
    "Verified published history in reverse chronological order: " +
      order.join(", ") +
      ".",
  );
  await page.goto(atlasOrigin + "/wiki/p/" + id);
  await expect(edit(page)).toBeVisible({ timeout: 15000 });
}
export function historicalVersion(action: string) {
  const match = action.match(
    /^Open the (?:original )?(first|second|third) version through the Wiki UI as QA Editor A$/,
  );
  return match
    ? ["first", "second", "third"].indexOf(match[1]) + 1
    : /^(?:Open the version created by restoration through the Wiki UI|Reload the restored version) as QA Editor A$/.test(
          action,
        )
      ? 4
      : undefined;
}
type Source = { action: string; data: string; expected: string };
export async function inspectVersion(
  page: Page,
  id: string,
  op: Operation,
  source: Source,
  atlas: AtlasFixtures,
  proof: string[],
) {
  const n = await atlas.publishedVersion(id);
  if (n < 1 || n > 10) throw Error("Unexpected history size");
  const dialog = await verifyHistory(page, n);
  const select = (i: number) =>
    dialog.getByRole("checkbox", { name: "Select version " + i, exact: true });
  const version = (i: number) =>
    dialog.getByRole("button", {
      name: i === n ? "CURRENT (v. " + i + ")" : "v. " + i,
      exact: true,
    });
  if (op.view === "history") {
    if (
      source.expected ===
      "The original three entries retain their identities, order, author and time values."
    ) {
      await retainedHistory(dialog, atlas, id, proof);
      return;
    }
    if (op.text && n !== 1)
      throw Error("A single known publication is required");
    if (!op.text && source.expected.includes("four versions") && n !== 4)
      throw Error("The restored history does not have four versions");
    if (n === 1 && op.text) {
      const row = dialog.getByRole("row").filter({
        has: page.getByRole("checkbox", {
          name: "Select version 1",
          exact: true,
        }),
      });
      await expect
        .poll(async () =>
          (await row.locator("p").allInnerTexts()).some((v) =>
            atlas.matchesAuthor("editor", v),
          ),
        )
        .toBe(true);
      await version(1).click();
      await expect(
        dialog.locator("[role=textbox][contenteditable=false]"),
      ).toHaveText(op.text, { useInnerText: true });
      proof.push(
        "Verified the editor as the displayed author of the first published version and checked its body.",
      );
    }
    proof.push("Verified " + n + " published version entries.");
    return;
  }
  if (op.view === "compareVersions") {
    if (n !== 3) throw Error("Expected three versions");
    await select(1).check();
    await select(3).check();
    await expect(select(2)).not.toBeChecked();
    await dialog
      .getByRole("button", { name: "Compare selected versions", exact: true })
      .click();
    await expect(
      dialog.getByText("Version 1 → version 3", { exact: true }),
    ).toBeVisible();
    await verifyComparison(dialog, source, proof);
    proof.push(
      "Compared the first and third versions without selecting the second.",
    );
    return;
  }
  const selected = historicalVersion(source.action);
  if (!selected || selected > n || !op.text)
    throw Error("Unsupported historical revision");
  await version(selected).click();
  const view = dialog.locator("[role=textbox][contenteditable=false]");
  await expect(view).toBeVisible({ timeout: 12000 });
  await expect(view).toHaveText(op.text, { useInnerText: true });
  await expect(dialog.locator("[contenteditable=true]")).toHaveCount(0);
  if ((await atlas.publishedVersion(id)) !== n)
    throw Error("Opening history created a version");
  proof.push(
    "Verified version " +
      selected +
      " is read-only with an unchanged publication count and body: " +
      op.text,
  );
}
