import { expect, type Page } from "@playwright/test";
import type { Recipe } from "./executor-world";

type Step = { action: string; data: string; expected: string };

// The table query is persisted separately from its rendered search results.
export function referenceOnly(step?: Step) {
  if (!step) return false;
  const text = [step.action, step.data, step.expected].join(" ");
  return (
    /\btables?\b/i.test(text) &&
    /\b(sav(?:e|ed)|relationship|relate|reference)\b/i.test(text) &&
    /\b(relationship|reference|contain\b.*\bsaved table)\b/i.test(
      step.expected,
    ) &&
    !/\b(rows?|render\w*|display\w*|resolv\w*|visible|results?|columns?|summar\w*|status|assignee|show\w*|appears?|opens?)\b/i.test(
      text,
    )
  );
}

export async function savedTable(
  page: Page,
  key: string,
  readLinks: () => Promise<{ key: string; source: string }[]>,
  step?: Step,
) {
  const table = page.locator("[data-issue-table]");
  const header = "Tasks · List of keys: " + key;
  await expect(table.getByText(header, { exact: true })).toBeVisible({
    timeout: 15000,
  });
  const row = table.locator('[data-issue-row="' + key + '"]');
  const unavailable = table.getByText(/No tasks found for these keys/i);
  await row.or(unavailable).waitFor({ timeout: 12000 });
  if (await row.isVisible()) {
    await expect(row).toContainText(key);
    return { row: true, header };
  }
  if (!referenceOnly(step) || !(await unavailable.isVisible())) return;
  // Only the dedicated, initially unrelated page may supply this relationship.
  await expect
    .poll(readLinks, { timeout: 12000 })
    .toEqual([{ key, source: "auto" }]);
  return {
    row: false,
    header,
    warning:
      "Atlas could not resolve a visible task row. Only the saved reference and automatic relationship are verified.",
  };
}

export type ViewTarget = {
  task: string;
  view: "panel" | "full";
  title: string;
  unlink: boolean;
};
export function manualTargets(
  recipe: Recipe,
  setup: Step,
  source: Step,
): ViewTarget[] {
  const unlink = /\bunlink\b/i.test(source.action);
  if (!unlink && !/manual page-linking|manually link\b/i.test(source.action))
    return [];
  if (
    !/right[- ]panel/i.test(source.data) ||
    !/\bfull (?:task )?page\b/i.test(source.data)
  )
    return [];
  if (
    !/permission to manage links/i.test(setup.data) ||
    recipe.tasks.length !== 2
  )
    return [];
  const result: ViewTarget[] = [];
  for (const part of setup.data.split(/(?=(?:Right-panel|Full-page) run:)/i)) {
    const match = part.match(
      /^(Right-panel|Full-page) run:\s*(?:task )?(T(?:-[A-Z0-9]+)*)\b/i,
    );
    if (!match || !recipe.tasks.includes(match[2])) continue;
    const task = match[2],
      view = match[1].toLowerCase() === "right-panel" ? "panel" : "full";
    const pages = recipe.pages.filter(
      (p) =>
        p.task === task &&
        !p.restricted &&
        part.includes("'" + p.title + "'") &&
        (unlink
          ? p.relation === "manual" && source.data.includes("'" + p.title + "'")
          : p.relation === "none"),
    );
    if (pages.length !== 1) return [];
    const subject = unlink ? "'" + pages[0].title + "'" : task;
    const clause = source.data.slice(
      source.data.indexOf(subject) + subject.length,
    );
    if (
      !source.data.includes(subject) ||
      !(
        view === "panel"
          ? /^\s+in the right panel\b/i
          : /^\s+on the full (?:task )?page\b/i
      ).test(clause)
    )
      return [];
    result.push({ task, view, title: pages[0].title, unlink });
  }
  return new Set(result.map((r) => r.view)).size === 2 &&
    new Set(result.map((r) => r.task)).size === 2
    ? result
    : [];
}

// A toolbar miss alone is inconclusive. Verify the actual menus and the linked
// task editor's capability. Unknown UI variants fall back to normal exploration.
export async function inspectManualView(
  page: Page,
  atlas: Page,
  target: ViewTarget,
  key: string,
) {
  const root =
    target.view === "panel"
      ? page.getByTestId("issue-panel")
      : page.getByRole("main");
  const name = target.unlink ? "Unlink " + target.title : "Link page";
  const permission = atlas
    .locator("[data-task-wiki-pages]")
    .getByRole("button", { name, exact: true });
  await expect(permission).toBeVisible({ timeout: 14000 });
  await expect(permission).toBeEnabled();
  const pages = root.getByTestId("atlas-pages");
  if (target.unlink) {
    const link = pages.getByRole("link", { name: target.title, exact: true });
    await expect(link).toBeVisible({ timeout: 12000 });
    await link.hover();
  }
  const popup = async (trigger: ReturnType<Page["getByTestId"]>) => {
    await trigger.click();
    const menu = page.getByRole("menu");
    try {
      await expect(menu).toBeVisible();
      return await menu.getByRole("menuitem").allInnerTexts();
    } finally {
      await page.keyboard.press("Escape");
      await menu.waitFor({ state: "hidden", timeout: 1200 }).catch(async () => {
        if (await menu.isVisible()) await trigger.click();
      });
      await expect(menu).toBeHidden();
    }
  };
  const add = await popup(root.getByTestId("issue-add-menu"));
  const more = await popup(
    root.getByRole("button", { name: "More actions", exact: true }),
  );
  const linkItem = root.getByRole("button", {
    name: "Link work item",
    exact: true,
  });
  await linkItem.click();
  const dialog = page.getByRole("dialog", {
    name: "Link work item",
    exact: true,
  });
  await expect(
    dialog.getByRole("textbox", { name: "Work item", exact: true }),
  ).toBeVisible();
  const hasPages = await dialog.getByText(/wiki|atlas|page/i).count();
  await dialog
    .getByRole("button", { name: "Close dialog", exact: true })
    .click();
  await expect(dialog).toBeHidden();
  if (target.unlink)
    await pages.getByRole("link", { name: target.title, exact: true }).hover();
  const known =
    add.includes("Linked work item") &&
    more.includes("Clone") &&
    add.every((label) =>
      ["Sub-task", "Linked work item", "Attachment"].includes(label),
    ) &&
    more.every((label) =>
      [
        "Create sub-task",
        "Clone",
        "Move to project",
        "Convert to sub-task",
        "Delete",
      ].includes(label),
    );
  const controls = await root
    .locator("button,[role=button],[role=menuitem],a")
    .evaluateAll((els) =>
      els.map((el) =>
        [
          el.getAttribute("aria-label"),
          el.getAttribute("title"),
          el.hasAttribute("aria-label") ? "" : (el as HTMLElement).innerText,
        ].join(" "),
      ),
    );
  if (
    !known ||
    hasPages ||
    controls.some((v) =>
      /^(?:\s*)(?:unlink|detach)\b|(?:add|link|attach|remove|connect|manage).{0,20}(?:wiki|atlas|page)|(?:wiki|atlas|page).{0,20}(?:link|attach|connect)/i.test(
        v,
      ),
    ) ||
    (await pages.locator("button,[role=button],[role=menuitem]").count()) ||
    (await root
      .locator("[aria-busy=true]:visible,[role=progressbar]:visible")
      .count())
  )
    return;
  return {
    key,
    ...target,
    atlasControl: name,
    add,
    more,
    workItemDialog: "Work item",
    pageLinks: await pages.getByRole("link").allInnerTexts(),
    missing: target.unlink ? "Unlink page" : "Link page",
  };
}
