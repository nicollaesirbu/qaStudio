import { expect, type Page } from "@playwright/test";
import { atlasOrigin } from "./atlas-fixtures";

// A named empty, linked test project is distinct from an already prepared
// starter tree. The project and space aliases are replaced by owned IDs.
export function starterSetup(data: string) {
  return /^Empty Atlas space\. Owned test project "[^"@<>\n\r]{1,100}"; space "Atlas"\. Independent test accounts: "QA-ADMIN", administrator with editing permission, in session A; "QA-READER", reader, in session B\. No imports, demonstration pages or starter sections\. Automatic cleanup enabled; no real notification recipients\.$/.test(
    data,
  );
}
export const starterAction = (source: { action: string; data: string }) =>
  source.action ===
    "QA-ADMIN applies the starter structure through the Wiki UI" &&
  source.data === 'Session A; space "Atlas"; existing empty section tree.';

// A missing command in these surfaces is an inconclusive interaction. Do not
// create hand-made sections or click similarly named controls as a substitute.
export async function inspectStarter(
  page: Page,
  space: { key: string; name: string },
  diagnostics: string[],
) {
  const address = atlasOrigin + "/wiki/" + space.key;
  await expect(page).toHaveURL(address);
  await expect(page.getByText("No pages yet.", { exact: true })).toBeVisible();
  const control =
    /starter|initial structure|apply structure|create sections|стартов|структур/i;
  const found = async () =>
    (await page
      .getByRole("button", { name: control })
      .or(page.getByRole("menuitem", { name: control }))
      .or(page.getByRole("link", { name: control }))
      .count()) > 0;
  if (await found()) return;
  for (const name of ["Create page", "More actions", "Space actions"]) {
    await page.getByRole("button", { name, exact: true }).click();
    const menu = page.getByRole("menu");
    await expect(menu).toBeVisible();
    const labels = await menu.getByRole("menuitem").allInnerTexts();
    diagnostics.push(
      name +
        " — " +
        labels
          .map((v) => v.replace(/\s+/g, " ").trim())
          .filter((v) => v && !/@|https?:/i.test(v))
          .slice(0, 15)
          .join(", "),
    );
    const candidate = await found();
    if (!candidate && name === "Space actions") {
      await menu
        .getByRole("menuitem", { name: "Space settings", exact: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: "Access to " + space.name,
        exact: true,
      });
      await expect(dialog).toBeVisible();
      await expect(
        dialog.getByText("Page templates", { exact: true }),
      ).toBeVisible();
      const available = await found();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      if (available) return;
      diagnostics.push(
        "The owned space settings show account access and custom page templates.",
      );
    } else {
      await page.keyboard.press("Escape");
      await expect(menu).toBeHidden();
      if (candidate) return;
    }
    await expect(page).toHaveURL(address);
  }
  return "No starter structure action was identified in the empty Atlas space, Create page, More actions or Space settings as the verified administrator. The required sections were not created.";
}
