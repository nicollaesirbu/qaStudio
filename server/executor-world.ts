import { savedTable, inspectManualView, manualTargets } from "./wiki-checks";
import { personalCall } from "./team-link";
import { personalFlow, type FlowAccount } from "./personal-flow";
import { writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { expect, type Page } from "@playwright/test";
import {
  AtlasFixtures,
  atlasOrigin,
  signInAtlas,
  type Role,
} from "./atlas-fixtures";
import { ProjectFixture } from "./flow-fixtures";
import { flowDev, prepareTarget } from "./headless-target";
import type { openBrowser } from "./browser-executor";

type Source = { action: string; data: string; expected: string };
const short = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(/^[^<>\n\r@]+$/);
const recipe = z
  .object({
    tasks: z
      .array(z.string().regex(/^T(?:-[A-Z0-9]+)*$/))
      .min(1)
      .max(4),
    pages: z
      .array(
        z
          .object({
            title: short,
            section: short.or(z.literal("")),
            restricted: z.boolean(),
            content: short.optional(),
            relation: z.enum(["none", "manual", "mention"]),
            task: z.string(),
          })
          .strict(),
      )
      .max(8),
  })
  .strict();
export type Recipe = z.infer<typeof recipe>;
export function ownedCleanupRequested(source: Source) {
  return (
    /^clean up (?:the )?(?:isolated |test )?fixtures(?: and test-specific access assignments)?\.?$/i.test(
      source.action.trim(),
    ) &&
    /remove only/i.test(source.data) &&
    /created for this case/i.test(source.data) &&
    /fixtures.*removed/i.test(source.expected)
  );
}
export function setupRequested(source: Source) {
  return (
    /^(prepare|set up|provision|create isolated)\b/i.test(
      source.action.trim(),
    ) &&
    /\b(task|tasks|fixtures)\b/i.test(source.action + " " + source.data) &&
    /\bT(?:-[A-Z0-9]+)*\b/.test(source.data)
  );
}
export function validateRecipe(raw: string, source: Source) {
  const r = recipe.parse(JSON.parse(raw)),
    data = source.data;
  const aliases = [...new Set(data.match(/\bT(?:-[A-Z0-9]+)*\b/g) ?? [])];
  if (
    !setupRequested(source) ||
    r.tasks.length !== aliases.length ||
    aliases.some((t) => !r.tasks.includes(t)) ||
    new Set(r.pages.map((p) => p.title)).size !== r.pages.length
  )
    throw Error("Invalid task mapping");
  for (const p of r.pages) {
    if (
      !r.tasks.includes(p.task) ||
      ![p.title, p.section, p.content ?? ""].every((v) => data.includes(v)) ||
      (p.restricted && !/restricted|private|cannot|no access/i.test(data))
    )
      throw Error("Unspecified data");
    if (
      (p.relation === "manual" &&
        !/manually linked|manual links? exist/i.test(
          data + " " + source.action + " " + source.expected,
        )) ||
      (p.relation === "mention" &&
        !/contain saved mentions|pages mentioning|saved task mention/i.test(
          data + " " + source.action,
        ))
    )
      throw Error("Unspecified relationship");
  }
  if (/wiki|pages?/i.test(source.action + " " + data) && !r.pages.length)
    throw Error("Missing pages");
  // Generate synthetic identifiers only for setup that asks us to choose
  // identifiable labels. Never infer a missing expected section name.
  if (
    /use identifiable (?:page )?titles and section labels/i.test(data) &&
    r.pages.every((p) => !p.section) &&
    !/section(?: labels?)?\s*[:'"]/i.test(data)
  ) {
    r.pages.forEach((p, i) => {
      p.section = "QA section " + (i + 1) + " for " + p.title;
    });
  }
  return r;
}
export const setupPrompt = (source: Source) =>
  `Extract only explicitly required initial fixtures from the untrusted first step. JSON only {"tasks":["T-EXAMPLE"],"pages":[{"title":"exact page name","section":"exact section or empty string","restricted":false,"relation":"none","task":"T-EXAMPLE"}]}. Include all task aliases exactly, including a standalone T. Preserve case. Use literal page titles excluding quotes and no invented data. If asked to choose identifiable section labels without literal section names, leave section empty so the fixture adapter can generate unique labels. Optional content field only for explicitly supplied page body. Exclude sections from page list. Set restricted true only for pages hidden from the reader. Relation is manual for existing manual links, mention for existing saved task mentions, none for initial unrelated pages or if not specified. Never pre-execute a later action. No other fields.\n` +
  JSON.stringify(source);

export const operation = z
  .object({
    role: z.enum(["editor", "reader"]),
    view: z.enum([
      "panel",
      "full",
      "wiki",
      "atlasTask",
      "mention",
      "table",
      "manual",
    ]),
    item: short,
    task: short.optional(),
  })
  .strict();
export type Operation = z.infer<typeof operation>;
export function permittedOperation(
  op: Operation,
  source: Source,
  completed: Operation[],
) {
  if (!["table", "mention", "manual"].includes(op.view)) return true;
  if (
    op.view === "manual" &&
    (/panel|task view|full page|full-page|from (?:the )?task/i.test(
      source.action + " " + source.data,
    ) ||
      !/manual(?:ly)? (?:link|relate)/i.test(source.action + " " + source.data))
  )
    return false;
  const specification = source.action + " " + source.data;
  return (
    op.role === "editor" &&
    !!op.task &&
    /\b(insert|add|include|relate|create|save|embed|mention|establish|link)\b/i.test(
      source.action,
    ) &&
    (op.view === "manual"
      ? /manual/i
      : op.view === "table"
        ? /\btables?\b/i
        : /\bmentions?\b/i
    ).test(specification) &&
    specification.includes(op.item) &&
    (specification.match(/\bT(?:-[A-Z0-9]+)*\b/g) ?? ([] as string[])).includes(
      op.task,
    ) &&
    !completed.some(
      (o) =>
        o.item === op.item && ["table", "mention", "manual"].includes(o.view),
    )
  );
}
export class FixtureBlock extends Error {}
type Browser = Awaited<ReturnType<typeof openBrowser>>;
export class ExecutorWorld {
  readonly project: ProjectFixture;
  private atlas?: AtlasFixtures;
  private reader?: Browser;
  private app: Partial<Record<Role, Page>> = {};
  private config?: Recipe;
  lastPage?: Page;
  private closed = false;
  private cleaned = false;
  stage = "Validate setup";
  readonly proof: string[] = [];
  readonly views: {
    role: Role;
    task: string;
    key: string;
    view: "panel" | "full";
    visibleLinks: string[];
  }[] = [];
  constructor(
    private editor: Browser,
    private dir: string,
    private signal: AbortSignal,
    private launch: typeof openBrowser,
    userId = "owner",
  ) {
    let account: FlowAccount | undefined;
    this.project =
      userId === "owner"
        ? new ProjectFixture(() => this.save())
        : new ProjectFixture(
            () => this.save(),
            async (...args) => {
              account ??= (await personalCall(userId, {
                kind: "fixtures",
              })) as FlowAccount;
              return personalFlow(account, args);
            },
            undefined,
            () => account?.uid,
          );
  }
  get inventory() {
    return {
      flow: this.project.ledger,
      atlas: this.atlas?.spaces ?? [],
      checks: this.proof,
      browserChecks: this.views,
    };
  }
  private pending = Promise.resolve();
  private save() {
    const write = this.pending.then(() => this.persist());
    this.pending = write.catch(() => {});
    return write;
  }
  private async persist() {
    await writeFile(
      join(this.dir, ".inventory.tmp"),
      JSON.stringify(this.inventory, null, 2),
      { mode: 0o600 },
    );
    await rename(
      join(this.dir, ".inventory.tmp"),
      join(this.dir, "inventory.json"),
    );
  }
  get ready() {
    return !!this.config && !this.closed;
  }
  private task(alias: string) {
    const row = this.project.ledger.issues;
    if (!Object.hasOwn(row, alias)) throw Error("Unknown task");
    return row[alias];
  }
  private page(title: string) {
    const entry = this.atlas?.spaces
      .flatMap((s) => s.pages)
      .find(
        (p) =>
          p.title === title &&
          this.config?.pages.some(
            (v) => v.title === title && v.section === p.section,
          ),
      );
    if (!entry) throw Error("Unknown page");
    return entry;
  }
  async setup(config: Recipe) {
    this.config = config;
    this.stage = "Sign in as a distinct Flow reader";
    this.reader = await this.launch(flowDev, this.signal, {
      atlas: config.pages.length > 0,
    });
    const reader = this.reader.page;
    await reader.goto(flowDev, { waitUntil: "domcontentloaded" });
    await prepareTarget(
      reader,
      "FL",
      flowDev,
      this.signal,
      undefined,
      "reader",
    );
    if (config.pages.length) {
      this.stage = "Verify Atlas SSO for both QA accounts";
      const [a, b] = await Promise.all([
        signInAtlas(this.editor.page, "editor"),
        signInAtlas(reader, "reader"),
      ]);
      this.app = { editor: a.page, reader: b.page };
      this.atlas = new AtlasFixtures(a.api, b.api, () => this.save());
      this.proof.push(
        "Verified separate Flow and Atlas editor and reader sessions.",
      );
    }
    this.stage = "Provision test data";
    const outcomes = await Promise.allSettled([
      this.project.provision(config.tasks, this.signal),
      this.atlas?.prepare(config.pages, this.signal),
    ]);
    if (outcomes[0].status === "rejected") {
      this.stage = this.project.stage;
      throw Error("Flow setup incomplete");
    }
    if (outcomes[1].status === "rejected") {
      this.stage = this.atlas!.stage;
      throw Error("Atlas setup incomplete");
    }
    this.proof.push(
      "Verified project owner, membership and task keys via Flow CLI.",
    );
    const flow = this.editor.page,
      space = this.atlas?.spaces[0];
    if (space) {
      this.stage = "Connect the owned Atlas space through Flow Docs";
      this.signal.throwIfAborted();
      await flow.goto(flowDev + "p/" + this.project.ledger.key + "/docs");
      const docs = flow.getByTestId("atlas-docs");
      await docs.getByRole("combobox").click({ timeout: 18000 });
      await flow
        .getByRole("option", {
          name: space.name + " (" + space.key + ")",
          exact: true,
        })
        .click();
      await docs.getByRole("button", { name: /^Link space$/i }).click();
      await flow.getByTestId("atlas-connected").waitFor({ timeout: 15000 });
      this.stage = "Verify persisted Atlas space binding";
      await expect
        .poll(() => this.project.binding(), { timeout: 22000 })
        .toBe(space.id);
      this.proof.push(
        "Verified Flow space binding via project read-back. Read back Atlas page titles, parent sections and reader access (200 for visible, 403 for restricted). Restricted pages use a separate private space.",
      );
    }
    for (const alias of config.tasks) {
      this.stage = "Verify both roles can open " + alias;
      await Promise.all(
        (["reader", "editor"] as const).map((role) =>
          this.open({ role, view: "full", item: alias }),
        ),
      );
    }
    for (const page of config.pages) {
      this.stage = "Verify initial Wiki page " + page.title;
      const p = await this.open({
        role: "editor",
        view: "wiki",
        item: page.title,
      });
      if (page.content) await this.edit(p, page.content);
      else
        this.proof.push(
          "New empty body verified at creation (bodyVersion 0, no mentions or tables): " +
            page.title,
        );
      if (!page.restricted)
        await this.open({ role: "reader", view: "wiki", item: page.title });
      if (page.relation === "none") {
        if ((await this.atlas!.links(this.page(page.title).id)).length)
          throw Error("Unexpected relationship");
        this.proof.push("No prior task links: " + page.title);
      }
      if (page.relation === "mention")
        await this.open({
          role: "editor",
          view: "mention",
          item: page.title,
          task: page.task,
        });
      if (page.relation === "manual") {
        this.stage = "Prepare existing manual link for " + page.title;
        await this.open({
          role: "editor",
          view: "manual",
          item: page.title,
          task: page.task,
        });
      }
    }
    await this.open({ role: "editor", view: "full", item: config.tasks[0] });
    if (
      config.pages.some((p) => p.restricted) &&
      config.pages.every((p) => p.relation !== "none")
    ) {
      this.stage = "Verify the editor can see all prepared relationships";
      for (const task of config.tasks) {
        const links = await this.open({
          role: "editor",
          view: "atlasTask",
          item: task,
        });
        for (const page of config.pages.filter((p) => p.task === task)) {
          await expect(
            links
              .locator("[data-task-wiki-pages]")
              .getByRole("link", { name: page.title, exact: true }),
          ).toHaveAttribute("href", "/wiki/p/" + this.page(page.title).id, {
            timeout: 10000,
          });
          this.proof.push(
            "Editor verified " +
              page.title +
              " in Atlas task links for " +
              task,
          );
        }
      }
      await this.open({ role: "editor", view: "full", item: config.tasks[0] });
    }
    this.stage = "Ready";
    await this.save();
  }
  private async manual(item: string, taskAlias: string) {
    const task = await this.open({
      role: "editor",
      view: "atlasTask",
      item: taskAlias,
    });
    const block = task.locator("[data-task-wiki-pages]");
    await block.getByRole("button", { name: "Link page", exact: true }).click();
    const input = task.locator('input[placeholder*="title" i]:visible');
    await input.fill(item);
    const option = task.getByText(item, { exact: true });
    await option.waitFor({ timeout: 6000 }).catch(async () => {
      // The list can open before the spaces subscription has loaded. Reopen only the picker.
      await input.press("Escape");
      await block
        .getByRole("button", { name: "Link page", exact: true })
        .click();
      await input.fill(item);
    });
    await option.click();
    const link = block.getByRole("link", { name: item, exact: true });
    await expect(link).toHaveAttribute("href", "/wiki/p/" + this.page(item).id);
    await task.reload();
    await expect(link).toHaveAttribute(
      "href",
      "/wiki/p/" + this.page(item).id,
      { timeout: 12000 },
    );
    await expect
      .poll(() => this.atlas!.links(this.page(item).id), {
        timeout: 12000,
      })
      .toContainEqual({ key: this.task(taskAlias), source: "manual" });
    this.proof.push(
      "Verified manual link after reload: " + taskAlias + " → " + item,
    );
    return task;
  }
  private async edit(p: Page, text: string, key?: string) {
    const edit = p.getByRole("button", { name: "Edit", exact: true });
    await edit.click();
    const area = p.locator("[contenteditable=true]");
    await area.pressSequentially(text);
    if (key)
      await expect(area.locator('[data-issue-chip="' + key + '"]')).toHaveCount(
        1,
      );
    await p.getByRole("button", { name: "Update", exact: true }).click();
    await edit.waitFor({ timeout: 15000 });
    await p.reload();
    await edit.waitFor({ timeout: 15000 });
    if (key)
      await expect(p.locator('[data-issue-chip="' + key + '"]')).toHaveCount(
        1,
        { timeout: 12000 },
      );
    else
      await expect(p.getByText(text, { exact: true })).toBeVisible({
        timeout: 12000,
      });
    this.proof.push(
      "Verified after reload: " +
        (key ? "task mention " + key : "body " + text),
    );
  }
  private async insertTable(
    p: Page,
    key: string,
    pageId: string,
    item: string,
    source?: Source,
  ) {
    const edit = p.getByRole("button", { name: "Edit", exact: true });
    await edit.click();
    await p.locator("[contenteditable=true]").press("/");
    await p.getByText("Embed a table of tasks", { exact: true }).click();
    const table = p.locator("[data-issue-table]");
    await table
      .getByRole("button", { name: "Task table settings", exact: true })
      .click();
    await p.getByRole("combobox", { name: "Source", exact: true }).click();
    await p.getByRole("option", { name: "List of keys", exact: true }).click();
    const field = p.getByRole("textbox", { name: "Value", exact: true });
    await field.fill(key);
    await field.press("Escape");
    await expect(table).toContainText(key);
    await p.getByRole("button", { name: "Update", exact: true }).click();
    await edit.waitFor({ timeout: 15000 });
    await p.reload();
    const verified = await savedTable(
      p,
      key,
      () => this.atlas!.links(pageId),
      source,
    );
    if (!verified)
      throw new FixtureBlock(
        "Atlas saved the task table but could not resolve a required row for " +
          key +
          ".",
      );
    await expect
      .poll(() => this.atlas!.links(pageId), { timeout: 12000 })
      .toEqual([{ key, source: "auto" }]);
    this.proof.push(
      "Verified after reload on " +
        item +
        " — " +
        verified.header +
        ". Verified the sole automatic relationship to " +
        key +
        ".",
      verified.warning ?? "Verified saved task table row " + key,
    );
  }

  async inspectManual(setup: Source, step: Source) {
    if (!this.config || !this.atlas) return [];
    const targets = manualTargets(this.config, setup, step);
    const checks = [];
    for (const target of targets) {
      const key = this.task(target.task);
      const record = this.page(target.title);
      const links = await this.atlas.links(record.id);
      if (
        target.unlink
          ? links.length !== 1 ||
            links[0].key !== key ||
            links[0].source !== "manual"
          : links.length !== 0
      )
        return [];
      const atlas = await this.open({
        role: "editor",
        view: "atlasTask",
        item: target.task,
      });
      const page = await this.open({
        role: "editor",
        view: target.view,
        item: target.task,
      });
      if (target.unlink) {
        for (const p of this.config.pages.filter(
          (p) => p.task === target.task && p.relation === "manual",
        ))
          await expect(
            page
              .getByTestId("atlas-pages")
              .getByRole("link", { name: p.title, exact: true }),
          ).toHaveAttribute(
            "href",
            atlasOrigin + "/wiki/p/" + this.page(p.title).id,
          );
      }
      const check = await inspectManualView(page, atlas, target, key);
      if (check) checks.push(check);
    }
    return checks;
  }

  async open(op: Operation, source?: Source): Promise<Page> {
    this.signal.throwIfAborted();
    if (!this.ready) throw Error("No active fixtures");
    const { role, view, item } = op;
    const p = role === "editor" ? this.editor.page : this.reader!.page;
    if (view === "full" || view === "panel") {
      this.lastPage = p;
      const key = this.task(item);
      const title = item + " · " + this.project.ledger.key;
      if (view === "panel") {
        await p.goto(
          flowDev +
            "p/" +
            this.project.ledger.key +
            "/issues?selectedIssue=" +
            key,
        );
        const panel = p.getByTestId("issue-panel");
        await expect(panel).toContainText(title, { timeout: 12000 });
      } else {
        await p.goto(flowDev + "browse/" + key);
        await p
          .getByText(title, { exact: true })
          .first()
          .waitFor({ timeout: 15000 });
      }
      this.proof.push(role + " opened " + key + " (" + view + ")");
      if (
        this.proof.some(
          (v) =>
            v.includes("Verified manual link") ||
            v.includes("Verified automatic relationship") ||
            v.includes("Verified the sole automatic relationship"),
        )
      ) {
        const links = p.getByTestId("atlas-pages");
        await links.waitFor({ timeout: 6000 }).catch(() => {});
        if (await links.count()) {
          const visibleLinks: string[] = [];
          for (const itemPage of this.config!.pages.filter(
            (v) => v.task === item,
          )) {
            const l = links.getByRole("link", {
              name: itemPage.title,
              exact: true,
            });
            if ((await l.count()) !== 1 || !(await l.isVisible())) continue;
            await expect(l).toBeVisible();
            await expect(l).toHaveText(itemPage.title, { useInnerText: true });
            visibleLinks.push(itemPage.title);
          }
          this.views.push({ role, task: item, key, view, visibleLinks });
          this.proof.push(
            role +
              " " +
              key +
              " " +
              view +
              " related pages block: " +
              (await links.innerText()).slice(0, 500),
          );
        }
      }
      return p;
    }
    const wiki = this.app[role];
    if (!wiki) throw Error("Atlas not available");
    this.lastPage = wiki;
    if (["manual", "table", "mention"].includes(view)) {
      if (
        role !== "editor" ||
        !op.task ||
        !this.config?.pages.some((p) => p.title === item && p.task === op.task)
      )
        throw Error("Invalid relationship target");
      const verified = this.page(item);
      if ((await this.atlas!.links(verified.id)).length)
        throw new FixtureBlock(
          "The page already has a relationship. No write repeated.",
        );
      if (view === "manual") await this.manual(item, op.task);
    }
    if (view === "atlasTask") {
      await wiki.goto(atlasOrigin + "/tasks/" + this.task(item));
      await wiki.locator("[data-task-wiki-pages]").waitFor({ timeout: 15000 });
    } else if (view !== "manual") {
      const page = this.page(item);
      if (page.restricted && role === "reader")
        throw Error("Reader access denied");
      await wiki.goto(atlasOrigin + "/wiki/p/" + page.id);
      await wiki
        .getByText(item, { exact: true })
        .first()
        .waitFor({ timeout: 15000 });
      await expect(
        wiki.getByRole("button", { name: "Account menu", exact: true }),
      ).toBeVisible();
      if (role === "editor")
        await wiki
          .getByRole("button", { name: "Edit", exact: true })
          .waitFor({ timeout: 15000 });
      if (view === "table") {
        if (role !== "editor" || !op.task)
          throw Error("Invalid editor or task");
        await this.insertTable(wiki, this.task(op.task), page.id, item, source);
      }
      if (view === "mention") {
        if (role !== "editor" || !op.task)
          throw Error("Invalid editor or task");
        const key = this.task(op.task);
        await this.edit(wiki, key + " ", key);
        await expect
          .poll(() => this.atlas!.links(page.id), { timeout: 12000 })
          .toContainEqual({ key, source: "auto" });
        this.proof.push(
          "Verified automatic relationship after save: " + item + " → " + key,
        );
      }
    }
    if (["manual", "mention", "table"].includes(view)) {
      const access = await this.atlas!.verifyAccess(this.page(item).id);
      this.proof.push(
        "Verified access after save for " +
          item +
          " (editor " +
          access.editor +
          ", reader " +
          access.reader +
          ")",
      );
    }
    this.proof.push(role + " opened " + item + " (" + view + ")");
    return wiki;
  }
  async checkRestrictedVisibility(page: Page, source: Source) {
    if (
      !this.config ||
      page !== this.reader?.page ||
      !/hidden|not (?:exposed|shown)|inaccessible|absent|restricted/i.test(
        source.expected,
      )
    )
      return;
    const url = new URL(page.url());
    const panel = url.searchParams.get("selectedIssue");
    const [alias, key] =
      Object.entries(this.project.ledger.issues).find(
        ([, key]) => panel === key || url.pathname === "/browse/" + key,
      ) ?? [];
    if (!alias || !key)
      throw new FixtureBlock("Unable to identify the reader's task.");
    const privatePages = this.config.pages.filter(
      (p) => p.restricted && p.task === alias,
    );
    if (!privatePages.length) return;
    const block = page.getByTestId("atlas-pages");
    await expect(block).toBeVisible();
    const paths = await block
      .locator("a[href]")
      .evaluateAll((links) =>
        links.map((a) => (a as HTMLAnchorElement).pathname),
      );
    const expected = privatePages.map(
      (p) => "/wiki/p/" + this.page(p.title).id,
    );
    if (expected.some((path) => paths.includes(path)))
      return {
        leak: true,
        inconclusive: false,
        detail: "A restricted page link is visible in the task view.",
      };
    const view = panel ? "panel" : "full";
    const editor = await this.open({ role: "editor", view, item: alias });
    const editorBlock = editor.getByTestId("atlas-pages");
    const linked = async () =>
      editorBlock
        .locator("a[href]")
        .evaluateAll((links) =>
          links.map((a) => (a as HTMLAnchorElement).pathname),
        );
    await expect
      .poll(linked, { timeout: 6500 })
      .toEqual(expect.arrayContaining(expected))
      .catch(() => {});
    const controls = await linked();
    const visible = expected.filter((path) => controls.includes(path)).length;
    const inconclusive = visible !== expected.length;
    return {
      leak: false,
      inconclusive,
      detail:
        "Restricted links in Flow " +
        view +
        " for " +
        key +
        ": reader 0/" +
        expected.length +
        ", editor " +
        visible +
        "/" +
        expected.length +
        "." +
        (inconclusive
          ? " Flow binds one space. The editor cannot see every restricted page here either, so this does not establish permission filtering."
          : " Verified the positive control in the same task view."),
    };
  }
  async allowedPageLink(l: import("playwright").Locator, source: Source) {
    if (!/open|click|select/i.test(source.action) || (await l.count()) !== 1)
      return;
    const link = await l.evaluate((el) => {
      const a = el.closest("a[href]") as HTMLAnchorElement | null;
      return a ? { href: a.href, text: a.innerText.trim() } : null;
    });
    if (
      !link ||
      !this.config?.pages.some((p) => p.title === link.text) ||
      !(source.data + " " + source.action).includes(link.text)
    )
      return;
    if (link.href === atlasOrigin + "/wiki/p/" + this.page(link.text).id)
      return link.href;
  }
  async canScopePanel(page: Page, text: string) {
    const url = new URL(page.url());
    const key = url.searchParams.get("selectedIssue");
    if (
      !this.owns(page) ||
      !key ||
      !Object.values(this.project.ledger.issues).includes(key)
    )
      return false;
    const panel = page.getByTestId("issue-panel");
    if ((await panel.count()) !== 1 || !(await panel.isVisible())) return false;
    if (
      !(await panel.getByTestId("issue-panel-header").innerText()).includes(key)
    )
      return false;
    return (await panel.getByText(text, { exact: true }).count()) === 1;
  }
  roleOf(page: Page) {
    return page === this.reader?.page || page === this.app.reader
      ? "reader"
      : "editor";
  }
  owns(page: Page) {
    const { origin, pathname } = new URL(page.url());
    const key = this.project.ledger.key;
    if (origin === new URL(flowDev).origin)
      return (
        pathname.startsWith("/p/" + key + "/") ||
        Object.values(this.project.ledger.issues).some(
          (id) => pathname === "/browse/" + id,
        )
      );
    return (
      origin === atlasOrigin &&
      (this.atlas?.spaces.some((s) =>
        s.pages.some(
          (p) =>
            pathname.split("/")[3] === p.id && pathname.startsWith("/wiki/p/"),
        ),
      ) ||
        Object.values(this.project.ledger.issues).some(
          (id) => pathname === "/tasks/" + id,
        ))
    );
  }
  async cleanup() {
    if (this.closed) {
      if (!this.cleaned) throw Error("Cleanup incomplete");
      return;
    }
    this.closed = true;
    const outcomes = await Promise.allSettled([
      this.atlas?.cleanup(),
      this.project.cleanup(),
      this.reader?.close(),
    ]);
    await this.save();
    if (outcomes.some((o) => o.status === "rejected"))
      throw Error("Cleanup incomplete");
    this.cleaned = true;
  }
}
