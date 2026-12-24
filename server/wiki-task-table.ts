import { expect, type Page } from "@playwright/test";
import type { Operation, Recipe } from "./executor-world";
import type { Step } from "./wiki-outcomes";
import { positionAfterBody } from "./wiki-references";
export const taskTableViews = ["keyTable", "tableConfig", "tableRows"] as const;
export function selectedTaskAliases(data: string) {
  const list = data.match(/(?:keys|List|Block keys):?\s*\[([^\]]+)\]/i)?.[1];
  if (!list) return;
  const parts = list.split(",").map((s) => s.trim());
  if (
    !parts.length ||
    parts.some((s) => !/^\$\{T(?:-[A-Z0-9]+)*\.key\}$/.test(s))
  )
    return;
  return parts.map((s) => s.slice(2, -5));
}
export function taskTableSetup(s: Step): Recipe | undefined {
  if (
    s.action !== "Prepare isolated Wiki fixtures" ||
    !s.data.startsWith(
      "Use an automatically cleaned, run-owned Flow/Wiki workspace.",
    ) ||
    /\b(?:epic|sprint|label|assignee|priority|status|permission denied|without access)\b/i.test(
      s.data,
    )
  )
    return;
  if (
    ![
      "Fixtures and permissions exist independently of other cases. If block configuration cannot be inspected in the test environment, record that missing prerequisite for a Blocked result.",
      "The isolated fixtures and actual key mappings are available. Missing permissions, fixtures or automatic cleanup is a prerequisite for a Blocked result.",
    ].includes(s.expected)
  )
    return;
  const p = s.data.match(
    /Published page "([^"]+)" has body "([^"]+)" and no task block\./,
  );
  const pairs = Array.from(
    s.data.matchAll(/\b(T(?:-[A-Z0-9]+)*), exact title "([^"]+)"/g),
  );
  const aliases = [...new Set(s.data.match(/\bT(?:-[A-Z0-9]+)*\b/g))];
  if (
    !p ||
    !pairs.length ||
    pairs.length !== aliases.length ||
    pairs.some((x) => !aliases.includes(x[1]))
  )
    return;
  return {
    tasks: pairs.map((x) => x[1]),
    taskTitles: Object.fromEntries(pairs.map((x) => [x[1], x[2]])),
    pages: [
      {
        title: p[1],
        content: p[2],
        section: "",
        restricted: false,
        relation: "none",
        task: pairs[0][1],
      },
    ],
  };
}
export function tableOperation(op: Operation, s: Step) {
  if (
    op.peerText ||
    op.target ||
    op.task ||
    (!s.data.includes('"' + op.item + '"') && op.view !== "tableRows")
  )
    return false;
  const aliases = selectedTaskAliases(s.data);
  if (!aliases || op.text !== aliases.join(",")) return false;
  if (op.view === "keyTable")
    return (
      op.role === "editor" &&
      s.action ===
        'Publish a key-list task block on Wiki page "' + op.item + '"' &&
      [
        "The task block selection is saved with the published page.",
        "The published block is configured with the two resolved task keys.",
      ].includes(s.expected)
    );
  if (op.view === "tableConfig")
    return (
      op.role === "editor" &&
      s.action ===
        "Reopen the saved task-block configuration in a new page session" &&
      s.expected ===
        "The saved configuration still selects the actual key of T. No reinsertion or re-entry is needed. This checks persisted configuration independently of table rendering."
    );
  if (op.view === "tableRows")
    return (
      op.role === "reader" &&
      s.action === 'Open the published Wiki page "' + op.item + '"' &&
      s.expected ===
        "The table contains T and T-NEXT with their actual keys and exact titles, and excludes T-OTHER. No row order is prescribed."
    );
  return false;
}
export async function configureKeyTable(
  page: Page,
  keys: string[],
  initial: string,
) {
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await positionAfterBody(page, initial);
  const area = page.getByRole("main").locator("[contenteditable=true]");
  await area.press("Enter");
  await area.press("/");
  await page.getByText("Embed a table of tasks", { exact: true }).click();
  const table = page.locator("[data-issue-table]");
  await expect(table).toHaveCount(1);
  await table
    .getByRole("button", { name: "Task table settings", exact: true })
    .click();
  await page.getByRole("combobox", { name: "Source", exact: true }).click();
  await page.getByRole("option", { name: "List of keys", exact: true }).click();
  const value = page.getByRole("textbox", { name: "Value", exact: true });
  await value.fill(keys.join(", "));
  await value.press("Tab");
  await value.press("Escape");
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await page
    .getByRole("button", { name: "Edit", exact: true })
    .waitFor({ timeout: 15000 });
  await page.reload();
  await expect(page.locator("[data-issue-table]")).toContainText(
    "Tasks · List of keys: " + keys.join(", "),
    { timeout: 12000 },
  );
}
export async function inspectKeyConfiguration(page: Page, keys: string[]) {
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const table = page.locator("[data-issue-table]");
  await expect(table).toHaveCount(1);
  await table
    .getByRole("button", { name: "Task table settings", exact: true })
    .click();
  await expect(
    page.getByRole("textbox", { name: "Value", exact: true }),
  ).toHaveValue(keys.join(", "));
  const source = page.getByRole("combobox", { name: "Source", exact: true });
  await expect
    .poll(() => source.inputValue().catch(() => source.innerText()))
    .toBe("List of keys");
}
export const emptyTableText =
  "No tasks found for these keys, or you do not have access to them.";
export class TaskRowsMismatch extends Error {
  constructor(
    readonly observed: {
      selected: string[];
      rendered: number;
      warning: string;
    },
  ) {
    super(
      "The reader opened each owned Flow task, but the saved key-list table displayed no rows.",
    );
  }
}
// Only the stable, known empty result for the requested key list is a row-count
// failure. A missing table, load error or unknown permission remains blocked.
export function checkEmptyTable(
  selected: string[],
  rendered: number,
  header: string,
  warning: string,
) {
  if (
    selected.length &&
    rendered === 0 &&
    header === "Tasks · List of keys: " + selected.join(", ") &&
    warning === emptyTableText
  )
    throw new TaskRowsMismatch({ selected, rendered, warning });
}
export async function inspectTaskRows(
  page: Page,
  entries: { key: string; title: string }[],
  excluded: string[],
) {
  const table = page.locator("[data-issue-table]");
  await expect(table).toHaveCount(1);
  const rows = table.locator("[data-issue-row]");
  try {
    await expect(rows).toHaveCount(entries.length, { timeout: 12000 });
  } catch (error) {
    const selected = entries.map((e) => e.key);
    const warning = table.getByText(emptyTableText, { exact: true });
    const header = table.getByText(
      "Tasks · List of keys: " + selected.join(", "),
      { exact: true },
    );
    if ((await warning.isVisible()) && (await header.isVisible())) {
      checkEmptyTable(
        selected,
        await rows.count(),
        (await header.innerText()).trim(),
        (await warning.innerText()).trim(),
      );
    }
    throw error;
  }
  for (const { key, title } of entries) {
    const row = table.locator('[data-issue-row="' + key + '"]');
    await expect(row).toBeVisible();
    await expect(row).toContainText(key);
    await expect(row).toContainText(title);
  }
  for (const key of excluded)
    await expect(table.locator('[data-issue-row="' + key + '"]')).toHaveCount(
      0,
    );
}
export function taskTableTurn(steps: Step[], index: number, events: any[]) {
  const recipe = taskTableSetup(steps[0]);
  if (!recipe) return;
  const item = recipe.pages[0].title,
    s = steps[index];
  if (index === 0)
    return {
      expected: s.expected,
      assertions: [
        {
          type: "visible",
          locator: { by: "text", value: recipe.taskTitles![recipe.tasks[0]] },
        },
      ],
    };
  const aliases = selectedTaskAliases(s.data);
  if (!aliases) return;
  const view = s.action.startsWith("Publish a key-list")
    ? "keyTable"
    : s.action.startsWith("Reopen the saved")
      ? "tableConfig"
      : "tableRows";
  const op = {
    role: view === "tableRows" ? "reader" : "editor",
    view,
    item,
    text: aliases.join(","),
  } as Operation;
  if (!tableOperation(op, s)) return;
  if (!events.length) return { open: op };
  if (
    events.length !== 1 ||
    events[0].kind !== "open" ||
    JSON.stringify(events[0].operation) !== JSON.stringify(op)
  )
    return;
  return {
    expected: s.expected,
    assertions: [
      {
        type: "visible",
        locator: {
          by: "role",
          value: view === "tableRows" ? "heading" : "button",
          name:
            view === "tableConfig"
              ? "Task table settings"
              : view === "tableRows"
                ? item
                : "Edit",
        },
      },
    ],
  };
}
