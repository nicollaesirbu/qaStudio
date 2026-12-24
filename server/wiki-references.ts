import { isDeepStrictEqual } from "node:util";
import { expect, type Page } from "@playwright/test";
import { type Operation, type Recipe } from "./executor-world";
import {
  type Step,
  heading,
  body,
  visible,
  type Assertion,
} from "./wiki-outcomes";
import type { AtlasFixtures } from "./atlas-fixtures";
import { publishDraft } from "./wiki-versions";

const alias = /\bT(?:-[A-Z0-9]+)*\b/g;
// Recognize one explicit, owned, positive setup. Leave complex permissions,
// imported references, multi-page data and other preconditions to review.
export function referenceSetup(s: Step) {
  if (
    s.action !== "Prepare isolated Flow and Wiki fixtures" ||
    new Set(s.data.match(alias)).size !== 1 ||
    !/\b(?:automatic cleanup|cleanup is required)\b/i.test(s.data) ||
    /\b(?:cannot|denied|restricted|no permission|no access|without access|migrated|import|performance|section 16|do not|must not|additional|second page)\b/i.test(
      s.data,
    )
  )
    return;
  const task = s.data.match(
    /(?:^|\. )Create (?:owned )?task alias (T(?:-[A-Z0-9]+)*)(?: with exact title|, title) "([^"]+)"/,
  );
  const pages = Array.from(
    s.data.matchAll(
      /(?:^|\. )Create Wiki page "([^"]+)" with (?:base )?body "([^"]+)"( plus one (?:existing )?published mention of (T(?:-[A-Z0-9]+)*))?(?=[.,]| and record)/g,
    ),
  );
  if (!task || pages.length !== 1 || (pages[0][4] && pages[0][4] !== task[1]))
    return;
  const [, title, content, mention] = pages[0];
  return {
    tasks: [task[1]],
    pages: [
      {
        title,
        content,
        task: task[1],
        restricted: false,
        section: "",
        relation: mention ? "mention" : "none",
      },
    ],
  } satisfies Recipe;
}

// Bind URLs to the actual owned issue, never to arbitrary source-supplied URLs.
export function referenceInput(
  s: Step | undefined,
  task: string,
  key: string,
  canonical: string | undefined,
) {
  if (!s || !/\b(?:url|https?|link address)\b/i.test(s.data + " " + s.action))
    return key;
  if (
    !canonical ||
    canonical !== "https://intra-hub-dev.web.app/browse/" + key ||
    !s.data.includes("insert canonical URL U for alias " + task + ",") ||
    /\b(?:legacy|https?|external)\b/i.test(s.data)
  )
    throw Error("Unverified reference URL");
  return canonical;
}

export async function publishedReference(
  page: Page,
  key: string,
  initial: string | undefined,
  title?: string,
) {
  const area = page
    .getByRole("main")
    .locator("[role=textbox][contenteditable=false]");
  const chip = area.locator('[data-issue-chip="' + key + '"]');
  await expect(chip).toHaveCount(1, { timeout: 12000 });
  await expect(chip).toBeVisible();
  await expect(chip.getByRole("link")).toBeVisible();
  await expect(chip).toContainText(key, { useInnerText: true });
  if (initial) {
    const prefix = await chip.evaluate((el) => {
      const root = el.closest("[role=textbox][contenteditable=false]");
      if (!root) return null;
      const range = document.createRange();
      range.selectNodeContents(root);
      range.setEndBefore(el);
      return range.toString().trimEnd();
    });
    if (prefix !== initial)
      throw Error("Published text before the task chip changed");
  }
  if (title)
    await expect(chip.getByText(title, { exact: true })).toBeVisible({
      timeout: 12000,
    });
  return chip;
}

export async function verifySinglePair(
  atlas: AtlasFixtures,
  id: string,
  key: string,
  removed = false,
) {
  await expect
    .poll(
      async () => Promise.all([atlas.links(id), atlas.pagesForTask(id, key)]),
      { timeout: 12000 },
    )
    .toEqual(
      removed
        ? [[], []]
        : [[{ key, source: "auto" }], [{ pageId: id, source: "auto" }]],
    );
}
type Change = { body: string; title: string; remove: boolean };
export function mentionChange(
  item: string,
  task: string,
  source: Step,
): Change | undefined {
  const { action, data, expected } = source;
  const [page, a, b] = [...data.matchAll(/"([^"]+)"/g)].map((m) => m[1]);
  if (!a || !b || page !== item) return;
  if (
    action ===
      `As editor, remove the task mention for ${task} from Wiki page "${item}" and publish` &&
    data ===
      `Page: "${item}", recorded page ID. Remove its sole mention of ${task}, actual resolved key, title "${a}". New page body: "${b}".` &&
    expected ===
      `Publication completes with body "${b}" and no remaining mention of ${task}.`
  )
    return { body: b, title: a, remove: true };
  if (
    action ===
      `As editor, republish Wiki page "${item}" without changing its task mentions` &&
    data ===
      `Page: "${item}", recorded page ID. Retain "${a}" and the single mention of ${task}, actual key, title "${b}".` &&
    expected ===
      "Repeat publication completes with the same page identity and the same task mention."
  )
    return { body: a, title: b, remove: false };
}
export async function changeMention(
  page: Page,
  atlas: AtlasFixtures,
  id: string,
  key: string,
  change: Change,
  signal: AbortSignal,
  proof: string[],
) {
  const area = page
    .getByRole("main")
    .locator("[role=textbox][contenteditable=false]");
  const { body, remove } = change;
  const chip = await publishedReference(page, key, body);
  await expect(area.locator("[data-issue-chip]")).toHaveCount(1);
  await expect(area.locator(":scope > *")).toHaveCount(1);
  const sole = await chip.evaluate((el, original) => {
    const p = el.closest("p");
    if (!p || p.querySelector("img,table,[data-issue-table]")) return false;
    const copy = p.cloneNode(true) as HTMLElement;
    copy.querySelector("[data-issue-chip]")?.remove();
    return copy.textContent?.trimEnd() === original;
  }, body);
  if (!sole) throw Error("The baseline contains additional content");
  await verifySinglePair(atlas, id, key);
  signal.throwIfAborted();
  if (remove) {
    await publishDraft(page, atlas, id, body, signal, proof);
    await expect(area.locator("[data-issue-chip]")).toHaveCount(0);
    proof.push(
      "Removed the only mention. Reload confirmed the original paragraph and no task chip: " +
        key,
    );
    return;
  }
  const before = await atlas.publishedVersion(id);
  const edit = page
    .getByRole("main")
    .getByRole("button", { name: "Edit", exact: true });
  await edit.click();
  await expect(
    page
      .getByRole("main")
      .locator('[contenteditable=true] [data-issue-chip="' + key + '"]'),
  ).toHaveCount(1);
  const update = page
    .getByRole("main")
    .getByRole("button", { name: "Update", exact: true });
  await expect(update).toBeEnabled();
  signal.throwIfAborted();
  await update.click();
  await expect(edit).toBeVisible({ timeout: 15000 });
  await expect
    .poll(() => atlas.publishedVersion(id), { timeout: 15000 })
    .toBe(before + 1);
  await page.reload();
  await publishedReference(page, key, body);
  await expect(area.locator("[data-issue-chip]")).toHaveCount(1);
  proof.push(
    "Republished the same page without editing. Revision " +
      before +
      " → " +
      (before + 1) +
      ", original text and sole mention retained: " +
      key,
  );
}
export class TaskChipMismatch extends Error {
  constructor(
    readonly observed: {
      key: string;
      destination: string;
      titleVisible: boolean;
      statusVisible: boolean;
      iconVisible: boolean;
    },
  ) {
    super(
      "The verified Flow task was displayed without the required chip details: " +
        observed.destination +
        ".",
    );
  }
}
// Deliver a plain-text paste to the same editor handler without changing the
// user's system clipboard. The editor must consume the event and persist it.
export async function pasteTaskURL(
  page: Page,
  key: string,
  initial: string,
  url: string,
) {
  if (url !== "https://intra-hub-dev.web.app/browse/" + key)
    throw Error("Unverified URL");
  const main = page.getByRole("main");
  const area = main.locator("[role=textbox][contenteditable=false]");
  await expect(area).toHaveText(initial, {
    useInnerText: true,
    timeout: 12000,
  });
  const edit = page.getByRole("button", { name: "Edit", exact: true });
  await edit.click();
  await positionAfterBody(page, initial);
  const active = main.locator("[contenteditable=true]");
  await active.press("Space");
  const accepted = await active.evaluate((el, url) => {
    const data = new DataTransfer();
    data.setData("text/plain", url);
    return !el.dispatchEvent(
      new ClipboardEvent("paste", {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    );
  }, url);
  if (!accepted) throw Error("Paste was not handled by the editor");
  await expect(active).toContainText(key, { useInnerText: true });
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(edit).toBeVisible({ timeout: 15000 });
  await page.reload();
  await expect(edit).toBeVisible({ timeout: 15000 });
  await expect(area).toContainText(key, { useInnerText: true, timeout: 12000 });
  if (await area.locator("[data-issue-chip]").count()) return "chip";
  if (
    (await area.innerText()).replaceAll("\u00a0", " ").trim() !==
    initial + " " + url
  )
    throw Error("The canonical URL was not retained after the original text");
  return "literal";
}
export async function inspectTaskChip(
  page: Page,
  key: string,
  content: string,
  title: string,
  status: string,
  expectedURL?: string,
) {
  if (expectedURL) {
    const area = page
      .getByRole("main")
      .locator("[role=textbox][contenteditable=false]");
    await expect(area).toContainText(key, {
      useInnerText: true,
      timeout: 12000,
    });
    const rendered = area.locator("[data-issue-chip]");
    try {
      await expect(rendered).toBeVisible({ timeout: 12000 });
    } catch (error) {
      if (
        (await area.innerText()).replaceAll("\u00a0", " ").trim() ===
          content + " " + expectedURL &&
        !(await rendered.count())
      )
        throw new TaskChipMismatch({
          key,
          destination: "Unconverted Flow URL",
          titleVisible: false,
          statusVisible: false,
          iconVisible: false,
        });
      throw error;
    }
  }
  const chip = await publishedReference(page, key, content);
  const label = chip.getByText(title, { exact: true });
  const state = chip.getByText(status, { exact: true });
  const icon = chip.locator("svg.tabler-icon-checkbox");
  try {
    await expect(label).toBeVisible({ timeout: 12000 });
    await expect(state).toBeVisible();
    await expect(icon).toBeVisible();
    await expect(chip.getByText(key, { exact: true })).toBeVisible();
  } catch (error) {
    // Only a fully resolved fallback for the exact owned key is an observed
    // mismatch. Loading, lost access and an unknown UI remain inconclusive.
    const link = chip.getByRole("link");
    const visible = await link.isVisible();
    if (
      visible &&
      (await link.getAttribute("href")) ===
        "https://jolly.atlassian.net/browse/" + key &&
      (await link.innerText()).trim() === key &&
      !(await chip.locator("svg").count()) &&
      (await chip.innerText()).trim() === key
    )
      throw new TaskChipMismatch({
        key,
        destination: "Legacy Jira",
        titleVisible: false,
        statusVisible: false,
        iconVisible: false,
      });
    throw error;
  }
}

export async function positionAfterBody(page: Page, initial: string) {
  const area = page.getByRole("main").locator("[contenteditable=true]");
  await expect(area).toHaveText(initial, { useInnerText: true });
  // End in a single literal paragraph works on both macOS and Linux. Check
  // the actual selection, since a modifier shortcut can leave it at the start.
  await area.press("End");
  const cursor = await area.evaluate((root) => {
    const selected = window.getSelection();
    if (
      !selected?.isCollapsed ||
      !selected.anchorNode ||
      !root.contains(selected.anchorNode)
    )
      return null;
    const before = document.createRange();
    before.selectNodeContents(root);
    before.setEnd(selected.anchorNode, selected.anchorOffset);
    return before.toString();
  });
  if (cursor !== initial)
    throw Error("The editor did not place the caret after the initial text");
}
export function referenceOperation(op: Operation, s: Step) {
  const { item, task, role, view } = op;
  if (!task || op.text || op.target || op.peerText) return false;
  if (view === "changeMention")
    return role === "editor" && !!mentionChange(item, task, s);
  if (view === "readIndex" && role === "editor") {
    if (
      s.action ===
        "Read the persisted relationship index through a fresh read" &&
      s.data ===
        `Read-only queries: tasks for "${item}" by recorded page ID; pages for ${task} by actual task key.` &&
      s.expected ===
        `No stored pair connects the page and ${task}. Tasks for "${item}" returns []; pages for ${task} returns [].`
    )
      return true;
    if (
      s.action ===
        "Read and count persisted relationship records through a fresh read" &&
      s.data ===
        `Inspect records for pair (${item}.pageId, ${task}.actualKey). Query tasks for "${item}" and pages for ${task} without relying solely on a deduplicated UI.` &&
      s.expected ===
        `The pair still has exactly one stored record. Tasks for "${item}" returns ${task} once; pages for ${task} returns the recorded page once.`
    )
      return true;
  }
  if (view === "inspectChip")
    return (
      role === "reader" &&
      s.action ===
        "Open the published page as reader and inspect the task reference" &&
      s.data ===
        'Reader account; Wiki page "' +
          item +
          '"; ' +
          task +
          " actual key K and recorded type and status."
    );
  if (view === "readIndex")
    return (
      role === "editor" &&
      s.action ===
        "Read the persisted relationship index through a fresh read" &&
      s.data ===
        'Read-only queries: tasks for the recorded "' +
          item +
          '" page ID; pages for ' +
          task +
          "’s actual task key. Inspect the stored page–task pair independently of rendered Wiki or Flow views." &&
      s.expected ===
        "Exactly one stored pair connects the recorded page ID to " +
          task +
          '’s actual key. Tasks for "' +
          item +
          '" has key set [' +
          task +
          ".actualKey]; pages for " +
          task +
          " has page-ID set [" +
          item +
          ".pageId]."
    );
  if (view === "followPage")
    return (
      role === "reader" &&
      s.action === 'As reader, follow the "' + item + '" page entry' &&
      s.data ===
        "Use the entry displayed in " +
          task +
          '’s task card for the recorded "' +
          item +
          '" page.'
    );
  return false;
}

// A deterministic mapping requires both the literal action and every expected
// outcome. Leave any extra or unfamiliar obligation to the standard reviewer.
export function referenceTurn(steps: Step[], index: number, events: unknown[]) {
  const setup = referenceSetup(steps[0]);
  if (!setup) return;
  const { title: item, task, content, relation } = setup.pages[0];
  const title = steps[0].data.match(
    /Create (?:owned )?task alias T(?:-[A-Z0-9]+)*(?: with exact title|, title) "([^"]+)"/,
  )?.[1];
  if (!title) return;
  const { action, data, expected } = steps[index];
  const mapped = (op: Operation | undefined, ...assertions: Assertion[]) => {
    if (op && !events.length) return { open: op };
    if (isDeepStrictEqual(events, op ? [{ kind: "open", operation: op }] : []))
      return { expected, assertions };
  };
  if (index === 0) {
    const planned =
      relation === "mention"
        ? [
            `The published page has exactly one mention of ${task}, and exactly one persisted pair connects its page ID to ${task}’s actual key.`,
            `The baseline contains one mention of ${task} and exactly one stored pair for "${item}" and ${task}.`,
            'The owned task and page are readable by the reader, and the baseline index associates only "' +
              item +
              '" with ' +
              task +
              ".",
            "The owned page and task are readable by the reader, and the baseline index associates only " +
              task +
              ' with "' +
              item +
              '".',
          ]
        : [
            "The editor and reader can access the fixtures. " +
              task +
              ' resolves to one owned task key, "' +
              item +
              '" has a recorded page ID, and no stored relationship exists between them.',
            task +
              " and the page exist, their recorded values are available, and both accounts have the required access. Missing prerequisites produce Blocked.",
            "The fixtures and verified task metadata are available. Missing prerequisites produce Blocked.",
            "Both fixtures are accessible to the reader and their URLs are recorded. Missing prerequisites produce Blocked.",
            "The page and " +
              task +
              " exist with the required access. Missing prerequisites produce Blocked.",
          ];
    if (
      planned.includes(expected) &&
      !/\b(transition|delete|rename|additional|migration|offline)\b/i.test(data)
    )
      return mapped(undefined, body(title));
    return;
  }
  if (
    index === 1 &&
    relation === "none" &&
    (action ===
      "Insert a task mention for " +
        task +
        ' on Wiki page "' +
        item +
        '" and publish' ||
      action ===
        "As editor, insert a task mention for " +
          task +
          ' on Wiki page "' +
          item +
          '" and publish')
  ) {
    const direct =
      data ===
        'Page: "' +
          item +
          '", recorded page ID. Preserve "' +
          content +
          '" and insert a task mention targeting the actual key resolved from ' +
          task +
          ', title "' +
          title +
          '".' &&
      expected ===
        "Publication completes and the published page contains a mention targeting " +
          task +
          "’s actual task key.";
    const legacy =
      ["actual key K", "canonical URL U"].some((value) =>
        ["into the body ", ""].some(
          (position) =>
            data ===
            "As editor, insert " +
              value +
              " for alias " +
              task +
              ', exact title "' +
              title +
              '", ' +
              position +
              'after "' +
              content +
              '".',
        ),
      ) &&
      [
        "The page publishes successfully with the inserted task reference.",
        "The page publishes successfully with " + task + "'s task reference.",
        "The page publishes successfully with the task reference.",
      ].includes(expected);
    if (direct || legacy)
      return mapped(
        { role: "editor", view: "mention", task, item },
        heading(item),
      );
  }
  if (
    index === 1 &&
    relation === "mention" &&
    action ===
      "As reader, open the task card for " +
        task +
        " and inspect its related-page block" &&
    data ===
      "Task: " +
        task +
        ', actual resolved key, title "' +
        title +
        '". Requested relationship: pages for ' +
        task +
        '. Expected page identity: recorded "' +
        item +
        '" page ID.' &&
    expected ===
      'The related-page block contains one entry identifying "' +
        item +
        '" and no additional page entries for this isolated task.'
  )
    return mapped(
      { role: "reader", view: "full", item: task },
      heading("Atlas pages (1)"),
      visible("link", item),
    );
  if (index === 1 && relation === "mention") {
    const change = mentionChange(item, task, steps[index]);
    if (change?.body === content && change.title === title)
      return mapped(
        { role: "editor", view: "changeMention", item, task },
        heading(item),
        ...(change.remove ? [body(content)] : []),
      );
  }
  if (index === 2) {
    const inspect: Operation = {
      role: "reader",
      view: "inspectChip",
      item,
      task,
    };
    if (
      relation === "none" &&
      referenceOperation(inspect, steps[index]) &&
      expected ===
        (steps[1].data.includes("insert canonical URL U")
          ? "The URL"
          : "The reference") +
          " renders as a chip showing an icon corresponding to " +
          task +
          "'s type, actual key K, exact title \"" +
          title +
          '" and ' +
          task +
          "'s recorded status."
    )
      return mapped(inspect, heading(item));
    const query: Operation = { role: "editor", view: "readIndex", item, task };
    if (referenceOperation(query, steps[index]))
      return mapped(query, heading(item));
    const follow: Operation = {
      role: "reader",
      view: "followPage",
      item,
      task,
    };
    if (
      relation === "mention" &&
      referenceOperation(follow, steps[index]) &&
      expected ===
        'The opened page has the recorded page ID, title "' +
          item +
          '", text "' +
          content +
          '", and the published mention targeting ' +
          task +
          "’s actual key."
    )
      return mapped(follow, heading(item));
  }
}
