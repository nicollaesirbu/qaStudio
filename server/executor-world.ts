import { rememberHistory } from "./wiki-history-checks";
import { notificationPrerequisite } from "./wiki-prerequisites";
import {
  taskTableViews,
  tableOperation,
  configureKeyTable,
  inspectKeyConfiguration,
  inspectTaskRows,
} from "./wiki-task-table";
import { checkMarkers, markerRecipe, markerReview } from "./wiki-markers";
import { savedTable, inspectManualView, manualTargets } from "./wiki-checks";
import {
  connectionSetup,
  connectionViews,
  allowedConnection,
  WikiConnection,
} from "./wiki-connection";
import {
  referenceOperation,
  referenceInput,
  publishedReference,
  positionAfterBody,
  verifySinglePair,
  changeMention,
  mentionChange,
  inspectTaskChip,
  pasteTaskURL,
} from "./wiki-references";
import { starterSetup } from "./wiki-starter";
import {
  baselineLink,
  isolatedBaseline,
  seedBaseline,
  stepAction,
} from "./wiki-baseline";
import {
  enterDraft,
  publishDraft,
  versionSetup,
  verifyHistory,
} from "./wiki-versions";
import {
  runWikiOperation,
  permittedWikiOperation,
  wikiViews,
  openOwnedSpace,
} from "./wiki-operations";
import { personalCall } from "./team-link";
import { personalFlow, type FlowAccount } from "./personal-flow";
import { writeFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { ownCommentSetup } from "./wiki-page-comments";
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
    tasks: z.array(z.string().regex(/^T(?:-[A-Z0-9]+)*$/)).max(4),
    starterProject: z.literal(true).optional(),
    connection: z
      .object({
        mode: z.enum(["online", "offline", "merge"]),
        append: short.optional(),
        prepend: short.optional(),
      })
      .strict()
      .optional(),
    noComments: z.literal(true).optional(),
    initialComment: z
      .object({ text: short, intent: z.enum(["edit", "delete"]) })
      .strict()
      .optional(),
    baseline: z
      .object({ alias: short, startAtSpace: z.boolean() })
      .strict()
      .optional(),
    secondEditor: z.literal(true).optional(),
    initialVersions: z
      .object({
        draft: z.literal(true).optional(),
        versions: z.array(short).length(3).optional(),
      })
      .strict()
      .optional(),
    taskTitles: z
      .record(z.string().regex(/^T(?:-[A-Z0-9]+)*$/), short)
      .optional(),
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
      stepAction(source.action),
    ) &&
    /remove only/i.test(source.data) &&
    /created for this case/i.test(source.data) &&
    /fixtures.*removed/i.test(source.expected)
  );
}
export function setupRequested(source: Source) {
  return (
    /^(prepare|set up|provision|create isolated)\b/i.test(
      stepAction(source.action),
    ) &&
    ((/\b(task|tasks|fixtures)\b/i.test(source.action + " " + source.data) &&
      /\bT(?:-[A-Z0-9]+)*\b/.test(source.data)) ||
      wikiSetup(source))
  );
}
const wikiSetup = (source: Source) =>
  /^(?:prepare|set up|provision|create) (?:an? )?isolated (?:wiki|atlas) (?:fixtures?|pages?|space)\b/i.test(
    stepAction(source.action),
  );

export function requiresTwoEditors(data: string) {
  return (
    !/\b(?:no|without|deny|denied|cannot|not)\b.{0,45}\bedit/i.test(data) &&
    /\b(?:(?:two|2) (?:independent |distinct |separate )?(?:editors|editing sessions)|editor (?:A|1)["”]? (?:and|&) ["“]?(?:QA )?editor (?:B|2)|(?:both|two|2) [^;.]{0,60}\b(?:can edit|edit access|edit permission[s]?|editing rights))\b/i.test(
      data,
    )
  );
}

function declaredMention(data: string, title: string, task: string) {
  // Only an explicit, initial page-to-alias assignment may provision a mention.
  // A later business action or a neighboring page never supplies permission.
  const statements = data.matchAll(
    /(?:^|[.;]\s+)(?:create |prepare |set up )?(?:wiki )?page ["“']([^"”']+)["”'](?: with (?:base )?body ["“'][^"”']+["”'])? (?:plus|with) (?:one|a) (?:existing )?published mention of (T(?:-[A-Z0-9]+)*)(?![A-Z0-9-])/gi,
  );
  return Array.from(statements).some(([, p, t]) => p === title && t === task);
}

export function validateRecipe(raw: string, source: Source) {
  const unavailable = notificationPrerequisite(source);
  if (unavailable) throw Error(unavailable);
  const r = recipe.parse(JSON.parse(raw)),
    data = source.data;
  const aliases = markerRecipe(source)
    ? []
    : [...new Set(data.match(/\bT(?:-[A-Z0-9]+)*\b/g) ?? [])];
  const wikiOnly = wikiSetup(source) && !aliases.length;
  const connection = wikiOnly ? connectionSetup(source) : undefined;
  if (connection) {
    const { page, mode, append, prepend } = connection;
    if (
      r.pages.length !== 1 ||
      r.pages[0].title !== page.title ||
      r.pages[0].content !== page.content ||
      r.pages[0].section ||
      r.pages[0].restricted ||
      (r.connection &&
        (r.connection.mode !== mode ||
          r.connection.append !== append ||
          r.connection.prepend !== prepend))
    )
      throw Error(
        "The connection fixture must preserve both actors and exact page content.",
      );
    r.connection = mode === "merge" ? { mode, append, prepend } : { mode };
  } else if (r.connection) throw Error("Undeclared connection control");
  const comment = wikiOnly ? ownCommentSetup(source) : undefined;
  if (comment) {
    const { title, content, intent, text } = comment;
    if (
      r.pages.length !== 1 ||
      r.pages[0].title !== title ||
      r.pages[0].content !== content ||
      r.pages[0].restricted ||
      r.pages[0].section ||
      (r.initialComment &&
        (r.initialComment.intent !== intent || r.initialComment.text !== text))
    )
      throw Error("The source must explicitly request this owned comment");
    r.initialComment = { intent, text };
  } else if (r.initialComment) throw Error("Unexpected initial comment");
  if (wikiOnly && starterSetup(data)) r.starterProject = true;
  else if (r.starterProject) throw Error("Undeclared starter project");
  const baseline = wikiOnly ? isolatedBaseline(data) : undefined;
  if (
    wikiOnly &&
    /\b(?:do not create|without creating|migration operator|source snapshot|separate destination|has not been opened)\b/i.test(
      data,
    ) &&
    !baseline
  )
    throw Error("Unsupported Wiki prerequisites");
  if (
    r.baseline &&
    (!baseline ||
      r.baseline.alias !== baseline.alias ||
      r.baseline.startAtSpace !== baseline.startAtSpace)
  )
    throw Error("Unexpected initial Wiki view");
  if (baseline) {
    const page = r.pages[0];
    if (
      r.pages.length !== 1 ||
      page.title !== baseline.title ||
      page.content !== baseline.content ||
      page.section ||
      page.restricted ||
      r.secondEditor ||
      r.noComments ||
      r.initialVersions
    )
      throw Error("Incomplete baseline");
    r.baseline = { alias: baseline.alias, startAtSpace: baseline.startAtSpace };
  }
  const empty = wikiOnly && /\bempty (?:atlas |wiki )?space\b/i.test(data);
  if (
    !setupRequested(source) ||
    (!wikiOnly && !aliases.length) ||
    (empty && r.pages.length) ||
    (wikiOnly && !empty && !r.pages.length) ||
    (r.secondEditor && !(wikiOnly && requiresTwoEditors(data))) ||
    r.tasks.length !== aliases.length ||
    aliases.some((t) => !r.tasks.includes(t)) ||
    new Set(r.pages.map((p) => p.title)).size !== r.pages.length
  )
    throw Error("Invalid task mapping");
  if (wikiOnly && requiresTwoEditors(data)) r.secondEditor = true;
  if (
    wikiOnly &&
    r.pages.length === 1 &&
    /\b(?:with|and) no comments\b/i.test(data)
  )
    r.noComments = true;
  else if (r.noComments) throw Error("Unspecified comment state");
  const initialVersions =
    wikiOnly && r.pages.length === 1
      ? versionSetup(data, r.pages[0].content)
      : undefined;
  if (
    r.initialVersions &&
    JSON.stringify(r.initialVersions) !== JSON.stringify(initialVersions)
  )
    throw Error("Undeclared versions");
  if (initialVersions) r.initialVersions = initialVersions;
  const taskTitles: Record<string, string> = {};
  for (const [, alias, title] of data.matchAll(
    /\b(T(?:-[A-Z0-9]+)*)(?: with|,) (?:exact )?title ["“]([^"”]+)["”]/g,
  )) {
    if (
      !r.tasks.includes(alias) ||
      (taskTitles[alias] && taskTitles[alias] !== title)
    )
      throw Error("Conflicting task titles");
    taskTitles[alias] = short.parse(title);
  }
  if (
    Object.entries(r.taskTitles ?? {}).some(
      ([alias, title]) => taskTitles[alias] !== title,
    )
  )
    throw Error("Unspecified task title");
  if (Object.keys(taskTitles).length) r.taskTitles = taskTitles;
  const generated = (i: number) =>
    "QA section " + (i + 1) + " for " + r.pages[i].title;
  const synthetic =
    /use identifiable (?:page )?titles and section labels/i.test(data) &&
    !/section(?: labels?)?\s*[:'"]/i.test(data) &&
    (r.pages.every((p) => !p.section) ||
      r.pages.every((p, i) => p.section === generated(i)));
  for (const p of r.pages) {
    const existing = !wikiOnly && declaredMention(data, p.title, p.task);
    if (existing && p.relation === "none") p.relation = "mention";
    if (
      (wikiOnly
        ? p.task !== "" || p.relation !== "none"
        : !r.tasks.includes(p.task)) ||
      (!synthetic && !data.includes(p.section)) ||
      ![p.title, p.content ?? ""].every((v) => data.includes(v)) ||
      (p.restricted && !/restricted|private|cannot|no access/i.test(data))
    )
      throw Error("Unspecified data");
    if (
      (p.relation === "manual" &&
        !/manually linked|manual links? exist/i.test(
          data + " " + source.action + " " + source.expected,
        )) ||
      (p.relation === "mention" &&
        !existing &&
        !/contain saved mentions|pages mentioning|saved task mention/i.test(
          data + " " + source.action,
        ))
    )
      throw Error("Unspecified relationship");
  }
  if (
    !empty &&
    /wiki|pages?/i.test(source.action + " " + data) &&
    !r.pages.length
  )
    throw Error("Missing pages");
  // Generate synthetic identifiers only for setup that asks us to choose
  // identifiable labels. Never infer a missing expected section name.
  if (synthetic) {
    r.pages.forEach((p, i) => {
      p.section = generated(i);
    });
  }
  return r;
}
export const setupPrompt = (source: Source) =>
  (wikiSetup(source) && !/\bT(?:-[A-Z0-9]+)*\b/.test(source.data)
    ? 'Extract only initial Wiki fixtures from the untrusted setup. Return JSON only. An explicitly empty Atlas or Wiki space uses {"tasks":[],"pages":[]}. For a page use {"tasks":[],"pages":[{"title":"literal page title","content":"exact initial body","section":"","restricted":false,"relation":"none","task":""}]}. Preserve every literal title and full initial body exactly without surrounding quotes. Omit content for empty pages. Never include later edits, templates or comments. No other fields.\n'
    : `Extract only explicitly required initial fixtures from the untrusted first step. JSON only {"tasks":["T-EXAMPLE"],"pages":[{"title":"exact page name","section":"exact section or empty string","restricted":false,"relation":"none","task":"T-EXAMPLE"}]}. Include all task aliases exactly, including a standalone T. Preserve case. Use literal page titles excluding quotes and no invented data. If asked to choose identifiable section labels without literal section names, leave section empty so the fixture adapter can generate unique labels. Optional content field only for explicitly supplied page body. Exclude sections from page list. Set restricted true only for pages hidden from the reader. Relation is manual for existing manual links, mention for existing saved task mentions or an explicitly named page with an existing published mention of a named alias, none for initial unrelated pages or if not specified. Never pre-execute a later action. No other fields.\n`) +
  JSON.stringify(source);

export const operation = z
  .object({
    role: z.enum(["editor", "reader"]),
    view: z.enum([
      "panel",
      "full",
      "wiki",
      "atlasTask",
      "checkMarkers",
      "readIndex",
      "changeMention",
      "followPage",
      "inspectChip",
      "mention",
      "table",
      ...taskTableViews,
      ...connectionViews,
      "manual",
      ...wikiViews,
    ]),
    item: short,
    task: short.optional(),
    text: short.optional(),
    peerText: short.optional(),
    target: short.optional(),
  })
  .strict();
export type Operation = z.infer<typeof operation>;
export function permittedOperation(
  op: Operation,
  source: Source,
  completed: Operation[],
) {
  if (taskTableViews.some((v) => v === op.view))
    return tableOperation(op, source) && !completed.length;
  if (connectionViews.some((v) => v === op.view))
    return !completed.length && allowedConnection(op, source);
  if (wikiViews.some((v) => op.view === v))
    return permittedWikiOperation(op, source, completed);
  if (op.text || op.target || op.peerText) return false;
  if (op.view === "checkMarkers")
    return (
      op.item === "space" &&
      !op.task &&
      op.role === "editor" &&
      !completed.length &&
      markerReview(source)
    );
  if (
    op.view === "readIndex" ||
    op.view === "changeMention" ||
    op.view === "followPage" ||
    op.view === "inspectChip"
  )
    return (
      referenceOperation(op, source) &&
      !completed.some((other) => other.view === op.view)
    );
  if (
    op.view === "mention" &&
    /\b(?:remove|delete|unlink|erase)\b/i.test(source.action)
  )
    return false;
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
  private connection?: WikiConnection;
  private reader?: Browser;
  private app: Partial<Record<Role, Page>> = {};
  private config?: Recipe;
  private createdPages = new Set<string>();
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
    private userId = "owner",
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
          (this.createdPages.has(p.id) ||
            this.config?.pages.some(
              (v) => v.title === title && v.section === p.section,
            )),
      );
    if (!entry) throw Error("Unknown page");
    return entry;
  }
  async setup(config: Recipe) {
    const wikiOnly = !config.tasks.length;
    if (wikiOnly && this.userId !== "owner")
      throw Error("Standalone Atlas fixtures require the local owner");
    const needsAtlas = wikiOnly || config.pages.length > 0;
    this.config = config;
    this.stage = "Sign in as a distinct Flow reader";
    this.reader = await this.launch(flowDev, this.signal, {
      atlas: needsAtlas,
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
    if (needsAtlas) {
      this.stage = "Verify Atlas SSO for both QA accounts";
      const [a, b] = await Promise.all([
        signInAtlas(this.editor.page, "editor"),
        signInAtlas(reader, "reader"),
      ]);
      this.app = { editor: a.page, reader: b.page };
      this.atlas = new AtlasFixtures(
        a.api,
        b.api,
        () => this.save(),
        this.proof,
      );
      this.proof.push("Verified separate Flow and Atlas QA sessions.");
      const version = await a.page
        .getByRole("navigation")
        .getByText(/^v\d+\.\d+\.\d+$/)
        .innerText({ timeout: 2400 })
        .catch(() => "");
      if (/^v\d+\.\d+\.\d+$/.test(version)) this.proof.push("Atlas " + version);
    }
    this.stage = "Provision test data";
    const outcomes = await Promise.allSettled([
      wikiOnly && !config.starterProject
        ? undefined
        : this.project.provision(config.tasks, this.signal, config.taskTitles),
      this.atlas?.prepare(config.pages, this.signal, {
        emptySpace: wikiOnly && !config.pages.length,
        secondEditor:
          config.baseline || config.connection?.mode === "merge"
            ? true
            : config.secondEditor,
      }),
    ]);
    if (outcomes[0].status === "rejected") {
      this.stage = this.project.stage;
      throw Error("Flow setup incomplete");
    }
    if (outcomes[1].status === "rejected") {
      this.stage = this.atlas!.stage;
      throw Error("Atlas setup incomplete");
    }
    if (!wikiOnly)
      this.proof.push(
        "Verified project owner, membership and task keys via Flow CLI.",
      );
    const flow = this.editor.page,
      space = this.atlas?.spaces[0];
    if (wikiOnly && space) {
      this.proof.push(
        "Verified owned Atlas space and QA roles: admin and " +
          (space.secondRole ?? "no access") +
          ".",
      );
      if (config.baseline) {
        this.stage = "Prepare an owned page in a separate setup session";
        const { title, content } = config.pages[0];
        const actor = this.app.editor!;
        if (!content || this.app.reader!.context() === actor.context())
          throw Error("Missing baseline or separate actor");
        await seedBaseline(
          this.app.reader!,
          this.atlas!,
          content,
          this.signal,
          this.proof,
        );
        this.lastPage = actor;
        if (config.baseline.startAtSpace) {
          this.stage = "Verify the acting editor starts on the owned space";
          await openOwnedSpace(actor, space);
          await baselineLink(actor, this.atlas!);
        } else {
          await this.open({ role: "editor", view: "wiki", item: title });
          await expect(
            actor
              .getByRole("main")
              .locator("[role=textbox][contenteditable=false]"),
          ).toHaveText(content, { useInnerText: true, timeout: 12000 });
        }
        this.proof.push(
          "Verified the acting QA editor's initial " +
            (config.baseline.startAtSpace ? "space" : "page") +
            " view for " +
            config.baseline.alias +
            ".",
        );
        this.stage = "Ready";
        await this.save();
        return;
      }
      if (!config.pages.length) {
        this.stage = "Verify the new Atlas space in the editor session";
        this.lastPage = this.app.editor!;
        await openOwnedSpace(this.lastPage, space);
        this.proof.push(
          "Verified no pages in the new space using an independent Atlas query.",
        );
      }
    }
    if (space && (!wikiOnly || config.starterProject)) {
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
      if (config.starterProject) {
        await expect(
          docs.getByText("Linked space " + space.key + " · 0 pages", {
            exact: true,
          }),
        ).toBeVisible({ timeout: 12000 });
        this.lastPage = this.app.editor!;
        await openOwnedSpace(this.lastPage, space);
        await expect(
          this.lastPage.getByText("No pages yet.", { exact: true }),
        ).toBeVisible();
        this.proof.push(
          "Verified the owned project and Atlas binding with no pages in Flow Docs and an empty content tree in the Atlas administrator session.",
        );
        this.stage = "Ready";
        await this.save();
        return;
      }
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
      if (config.initialVersions?.draft) {
        await enterDraft(p, page.content!);
        if (
          (await this.atlas!.publishedVersion(this.page(page.title).id)) !== 0
        )
          throw Error("Draft was published");
        this.proof.push(
          "Verified unpublished editor draft and bodyVersion 0: " +
            page.content,
        );
      } else if (config.initialVersions?.versions) {
        for (const text of config.initialVersions.versions)
          await publishDraft(
            p,
            this.atlas!,
            this.page(page.title).id,
            text,
            this.signal,
            this.proof,
          );
        const history = await verifyHistory(
          p,
          config.initialVersions.versions.length,
        );
        await rememberHistory(
          history,
          this.atlas!,
          this.page(page.title).id,
          this.proof,
        );
        this.proof.push(
          "Verified the prepared history contains exactly " +
            config.initialVersions.versions.length +
            " versions.",
        );
      } else if (page.content) await this.edit(p, page.content);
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
    if (wikiOnly) {
      if (config.initialVersions?.draft) {
        this.lastPage = this.app.editor;
      } else if (config.pages.length) {
        const initial = config.pages[0];
        const page = await this.open({
          role: "editor",
          view: "wiki",
          item: initial.title,
        });
        if (initial.content && !config.initialVersions?.versions)
          await expect(
            page.getByRole("main").getByText(initial.content, { exact: true }),
          ).toBeVisible({ timeout: 12000 });
        if (config.connection) {
          this.stage =
            "Verify the independent online sessions and exact connection baseline";
          const { mode, append, prepend } = config.connection;
          const prepared = {
            title: initial.title,
            content: initial.content!,
            section: "",
            task: "",
            restricted: false,
            relation: "none" as const,
          };
          const id = this.page(initial.title).id;
          if (
            mode === "merge" &&
            (!append ||
              !prepend ||
              this.atlas!.spaces[0].secondRole !== "editor")
          )
            throw Error("Missing independent editing roles");
          this.connection = new WikiConnection(
            mode === "merge"
              ? { page: prepared, mode, append: append!, prepend: prepend! }
              : { page: prepared, mode },
            page,
            this.app.reader!,
            id,
            this.proof,
            this.signal,
          );
          await this.connection.verifySetup();
        }
        if (config.noComments || config.initialComment) {
          this.stage =
            "Verify the empty comment feed and each displayed QA identity";
          const { verifyCommentSetup } = await import("./wiki-comments");
          await verifyCommentSetup(
            page,
            this.app.reader!,
            this.atlas!,
            this.proof,
            initial.content,
          );
          if (config.initialComment) {
            this.stage =
              "Create and verify the exact owned comment in the editor session";
            const { seedOwnComment } = await import("./wiki-comments");
            await seedOwnComment(
              page,
              this.atlas!,
              this.proof,
              this.signal,
              initial.title,
              config.initialComment,
            );
          }
        }
      }
      this.stage = "Ready";
      await this.save();
      return;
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
  private async edit(p: Page, text: string, key?: string, initial?: string) {
    const edit = p.getByRole("button", { name: "Edit", exact: true });
    if (initial)
      await expect(
        p.getByRole("main").locator("[role=textbox][contenteditable=false]"),
      ).toHaveText(initial, { useInnerText: true, timeout: 12000 });
    await edit.click();
    const area = p.locator("[contenteditable=true]");
    if (key) {
      if (initial) await positionAfterBody(p, initial);
      else await area.press("ControlOrMeta+End");
      if ((await area.innerText()).trim()) await area.press("Space");
    }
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
      const title =
        this.project.ledger.titles[item] ??
        item + " · " + this.project.ledger.key;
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
    if (view === "inspectChip") {
      if (!source || !op.task || !referenceOperation(op, source))
        throw new FixtureBlock("Unsupported chip inspection");
      const metadata = this.project.ledger.metadata[op.task],
        key = this.task(op.task);
      const initial = this.config?.pages.find(
        (q) => q.title === item && q.task === op.task && !q.restricted,
      )?.content;
      if (!initial || !metadata?.status || metadata.type !== "task")
        throw new FixtureBlock("Task baseline unavailable.");
      const flow = await this.open({ role, view: "full", item: op.task });
      const label = flow.getByRole("button", { name: "Status", exact: true });
      await expect(label).toBeVisible();
      const status = (await label.innerText()).trim();
      const normalize = (v: string) => v.toLowerCase().replace(/[\s_-]/g, "");
      if (!status || normalize(status) !== normalize(metadata.status))
        throw new FixtureBlock(
          "The observed task status differs from the recorded baseline.",
        );
      this.proof.push(
        "Reader verified the Flow task title, key and status: " +
          key +
          " · " +
          metadata.title +
          " · " +
          status,
      );
      await this.open({ role, view: "wiki", item });
      await inspectTaskChip(
        wiki,
        key,
        initial,
        metadata.title,
        status,
        source.expected.startsWith("The URL renders")
          ? metadata.url
          : undefined,
      );
      this.proof.push(
        "Verified the task icon, exact key, title and status in the reader's published task chip.",
      );
      return wiki;
    }
    if (connectionViews.some((v) => v === view)) {
      if (
        !this.connection ||
        !source ||
        !permittedOperation(op, source, []) ||
        this.page(item).restricted
      )
        throw new FixtureBlock(
          "This step requires the declared isolated connection fixture.",
        );
      this.lastPage = wiki;
      try {
        await this.connection.run(op, source);
      } catch {
        throw new FixtureBlock(
          view === "openSession" && this.config?.connection?.mode === "online"
            ? "A visible connected status could not be verified on the initial Wiki page. See the observed connection state."
            : "The exact session, timing, network indicator or document state could not be confirmed for " +
                view +
                ".",
        );
      }
      await this.save();
      return wiki;
    }
    if (taskTableViews.some((v) => v === view)) {
      if (!source || !tableOperation(op, source))
        throw new FixtureBlock("Unverified task table source");
      const cfg = this.config!.pages.find((q) => q.title === item);
      if (!cfg?.content || cfg.restricted)
        throw new FixtureBlock("Unverified owned table page");
      const aliases = op.text!.split(","),
        keys = aliases.map((a) => this.task(a)),
        url = atlasOrigin + "/wiki/p/" + this.page(item).id;
      let target = wiki;
      if (view === "tableConfig") {
        const context = wiki.context();
        await wiki.close();
        target = await context.newPage();
        this.app[role] = target;
      }
      await target.goto(url);
      await expect(
        target.getByRole("heading", { name: item, exact: true }),
      ).toBeVisible({ timeout: 15000 });
      this.lastPage = target;
      if (view === "keyTable")
        await configureKeyTable(target, keys, cfg.content);
      else if (view === "tableConfig")
        await inspectKeyConfiguration(target, keys);
      else
        await inspectTaskRows(
          target,
          aliases.map((a) => ({
            key: this.task(a),
            title: this.project.ledger.titles[a],
          })),
          this.config!.tasks.filter((a) => !aliases.includes(a)).map((a) =>
            this.task(a),
          ),
        );
      this.proof.push(
        view === "tableRows"
          ? "Verified exact rendered table key/title membership and excluded controls: " +
              keys.join(", ")
          : "Verified saved key-list configuration independently of row rendering: " +
              keys.join(", "),
      );
      await this.save();
      return target;
    }
    if (
      view === "readIndex" ||
      view === "followPage" ||
      view === "changeMention"
    ) {
      if (!source || !op.task || !referenceOperation(op, source))
        throw new FixtureBlock("Unsupported task reference");
      const cfg = this.config!.pages.find(
        (q) => q.title === item && q.task === op.task,
      );
      if (!cfg?.content || cfg.restricted)
        throw new FixtureBlock("Unverified page reference");
      const id = this.page(item).id,
        key = this.task(op.task);
      if (view === "changeMention") {
        const change = mentionChange(item, op.task, source);
        if (
          !change ||
          cfg.relation !== "mention" ||
          this.config!.pages.length !== 1 ||
          this.config!.tasks.length !== 1 ||
          change.body !== cfg.content ||
          change.title !== this.project.ledger.titles[op.task]
        )
          throw new FixtureBlock(
            "Only an explicitly prepared single mention may be changed.",
          );
        await this.open({ role, view: "wiki", item });
        await changeMention(
          wiki,
          this.atlas!,
          id,
          key,
          change,
          this.signal,
          this.proof,
        );
        if (new URL(wiki.url()).pathname !== "/wiki/p/" + id)
          throw new FixtureBlock("Unexpected page identity after publication.");
        await this.atlas!.verifyAccess(id);
        return wiki;
      }
      if (view === "readIndex") {
        if (new URL(wiki.url()).pathname !== "/wiki/p/" + id)
          throw new FixtureBlock(
            "Open the owned page before checking the index",
          );
        const removed = source.expected.startsWith("No stored pair connects");
        await verifySinglePair(this.atlas!, id, key, removed);
        this.proof.push(
          (removed
            ? "Fresh persisted index reads confirmed no relationship in either direction: "
            : "Fresh persisted index reads confirmed exactly one automatic pair in both directions: ") +
            id +
            " ↔ " +
            key,
        );
        this.lastPage = wiki;
        return wiki;
      }
      if (p.url() !== flowDev + "browse/" + key)
        throw new FixtureBlock("The reader is not viewing the owned task");
      const links = p.getByTestId("atlas-pages").getByRole("link");
      await expect(links).toHaveCount(1);
      await expect(links).toHaveText(item, { useInnerText: true });
      const href = atlasOrigin + "/wiki/p/" + id;
      await expect(links).toHaveAttribute("href", href);
      this.signal.throwIfAborted();
      await links.click();
      await expect(p).toHaveURL(href, { timeout: 15000 });
      await expect(
        p.getByRole("button", { name: "Account menu", exact: true }),
      ).toBeVisible({ timeout: 12000 });
      await publishedReference(p, key, cfg.content);
      this.proof.push(
        "Followed the sole link from the reader's task to the exact owned page. Confirmed its initial text and task chip: " +
          id +
          " ↔ " +
          key,
      );
      this.lastPage = p;
      return p;
    }
    if (view === "checkMarkers") {
      if (!source || !this.config || !permittedOperation(op, source, []))
        throw new FixtureBlock(
          "Only declared synthetic markers may be reviewed.",
        );
      return checkMarkers(
        this.config,
        (title) => this.open({ role: "editor", view: "wiki", item: title }),
        this.proof,
      );
    }
    this.lastPage = wiki;
    if (wikiViews.some((v) => v === view)) {
      if (!this.atlas || !source || !permittedOperation(op, source, []))
        throw new FixtureBlock(
          "The Wiki operation requires a matching source action and literal test data.",
        );
      if (view === "coedit") {
        if (!this.config?.secondEditor || this.page(item).restricted)
          throw new FixtureBlock(
            "Two editors in the same isolated space are required.",
          );
        const { coedit } = await import("./wiki-collaboration");
        await coedit({
          editor: this.app.editor!,
          peer: this.app.reader!,
          pageId: this.page(item).id,
          op,
          source,
          proof: this.proof,
          signal: this.signal,
        });
      } else {
        const pageId =
          view === "templates" ||
          view === "chooseTemplate" ||
          view === "createPage"
            ? undefined
            : this.page(item).id;
        const created = await runWikiOperation({
          wiki,
          op,
          source,
          pageId,
          atlas: this.atlas,
          proof: this.proof,
          signal: this.signal,
        });
        if (created) this.createdPages.add(created);
      }
      await this.save();
      return wiki;
    }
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
        const initial = this.config?.pages.find(
          (q) => q.title === item,
        )?.content;
        const input = referenceInput(
          source,
          op.task,
          key,
          this.project.ledger.metadata[op.task]?.url,
        );
        if (input !== key) {
          if (!initial)
            throw new FixtureBlock(
              "Missing the original body for URL insertion.",
            );
          const form = await pasteTaskURL(wiki, key, initial, input);
          if (form === "literal") {
            await this.atlas!.verifyAccess(page.id);
            this.proof.push(
              "Verified after reload: exact canonical Flow URL after original text. No task chip was present in the saved editor view.",
            );
            if (
              source?.expected !==
              "The page publishes successfully with the inserted task reference."
            )
              throw new FixtureBlock(
                "The unconverted URL does not verify a task chip or automatic relationship.",
              );
            return wiki;
          }
        } else await this.edit(wiki, key + " ", key, initial);
        const title = this.project.ledger.titles[op.task];
        const requireTitle =
          title &&
          source?.expected === 'The published chip displays "' + title + '".';
        await publishedReference(
          wiki,
          key,
          initial,
          requireTitle ? title : undefined,
        );
        this.proof.push(
          "Published " +
            (input === key ? "task key" : "canonical task URL") +
            " as chip " +
            key +
            (initial ? " after exact original text: " + initial : "") +
            (requireTitle ? " with verified title " + title : ""),
        );
        await expect
          .poll(() => this.atlas!.links(page.id), { timeout: 12000 })
          .toEqual([{ key, source: "auto" }]);
        if (!source && this.config?.pages.length === 1)
          await verifySinglePair(this.atlas!, page.id, key);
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
    if (
      !/open|click|select|follow/i.test(source.action) ||
      (await l.count()) !== 1
    )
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
      (this.atlas?.spaces.some(
        (s) =>
          pathname === "/wiki/" + s.key ||
          s.pages.some(
            (p) =>
              pathname.split("/")[3] === p.id &&
              pathname.startsWith("/wiki/p/"),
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
      this.connection?.restore(),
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
