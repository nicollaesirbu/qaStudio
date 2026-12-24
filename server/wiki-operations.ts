import { syncSetup } from "./wiki-sync";
import { expect, type Page } from "@playwright/test";
import { atlasOrigin, type AtlasFixtures } from "./atlas-fixtures";
import type { Operation } from "./executor-world";
import { interactWithComments } from "./wiki-comments";
import {
  allowedPageComment,
  ownCommentViews,
  verifyUnderArticle,
} from "./wiki-page-comments";
import { openFromSpace, stepAction } from "./wiki-baseline";
import {
  enterDraft,
  publishDraft,
  restoreFirst,
  checkPublication,
  inspectVersion,
  historicalVersion,
} from "./wiki-versions";

export const wikiViews = [
  "openFromSpace",
  "templates",
  "chooseTemplate",
  "createPage",
  "draft",
  "restore",
  "history",
  "readVersion",
  "compareVersions",
  "publish",
  "selectText",
  "activateComment",
  "readComment",
  "savePageComment",
  "readPageComment",
  ...ownCommentViews,
  "fragment",
  "comment",
  "commentDraft",
  "submitComment",
  "reply",
  "coedit",
] as const;
type Step = { action: string; data: string; expected: string };

// Interpret an explicit, finite list of section labels, never page observations.
// Ignore the parenthesized source translations, not other outcome clauses.
export function requiredSections(expected: string, item: string) {
  const prefix = "The created page is titled " + item + " and contains ";
  if (!expected.startsWith(prefix)) return;
  const list = expected
    .slice(prefix.length)
    .match(
      /^(\d{1,2}|five) identifiable sections(?: corresponding to the source)?: ([^.]+)\. Each is represented by a heading and section\.(?: Exact heading wording and section order are not specified\.)?$/,
    );
  if (!list) return;
  const labels = list[2]
    .split(/, (?:and )?/)
    .map((v) => v.replace(/ \(«[\p{L} ]+»\)$/u, ""));
  if (
    labels.length !== (list[1] === "five" ? 5 : Number(list[1])) ||
    labels.length > 12 ||
    new Set(labels).size !== labels.length ||
    !labels.every((v) => /^[\p{L} -]{1,80}$/u.test(v))
  )
    return;
  return labels;
}

export function permittedWikiOperation(
  op: Operation,
  source: Step,
  completed: Operation[],
) {
  const { view, item, role, text, target, peerText } = op;
  if (
    view === "savePageComment" ||
    view === "readPageComment" ||
    ownCommentViews.some((v) => v === view)
  )
    return completed.length === 0 && allowedPageComment(op, source);
  const request = source.action + " " + source.data;
  const actingRole = source.data
    .match(/^Actor ["“]qa[- ](editor|reader)["”]/i)?.[1]
    ?.toLowerCase();
  if (
    (actingRole && actingRole !== role) ||
    op.task ||
    (view !== "coedit" && peerText) ||
    (target &&
      !["fragment", "reply", "commentDraft", "submitComment"].includes(view)) ||
    /\b(?:never|do not|without|must not|don't|avoid)\s+(?:\w+\s+)?(?:creat|publish|comment|add|reply|post|submit|sav|edit|writ)/i.test(
      source.action,
    ) ||
    [text, peerText, target].some(
      (v) =>
        v &&
        !request.includes(v) &&
        !(view === "readVersion" && source.expected.includes('"' + v + '"')),
    ) ||
    completed.some(
      (v) =>
        v.item === item &&
        (v.view === view ||
          (["comment", "reply", "submitComment", "fragment"].includes(v.view) &&
            ["comment", "reply", "submitComment", "fragment"].includes(view))),
    )
  )
    return false;
  if (view === "templates")
    return (
      role === "editor" &&
      !text &&
      item === "space" &&
      /\b(?:template|page)s?\b/i.test(request)
    );
  if (view === "chooseTemplate")
    return (
      item === "space" &&
      role === "editor" &&
      !!text &&
      /\b(?:select|choose|pick)\b/i.test(source.action)
    );
  if (!request.includes(item)) return false;
  if (
    view === "coedit" &&
    !text &&
    !peerText &&
    role === "editor" &&
    syncSetup(source)?.pages[0].title === item
  )
    return true;
  if (view === "openFromSpace")
    return (
      role === "editor" &&
      !text &&
      stepAction(source.action) === "Open the target page from the space view."
    );
  if (view === "coedit")
    return (
      role === "editor" &&
      !!text === !!peerText &&
      /\b(?:edit\w*|typ\w*|insert\w*|chang\w*|open\w*|append\w*|enter|add|write)\b/i.test(
        source.action,
      ) &&
      (!text ||
        /\b(?:typ\w*|insert\w*|edit\w*|chang\w*|append\w*|enter|write)\b/i.test(
          source.action,
        ))
    );
  if (view === "history")
    return (
      role === "editor" &&
      /^(?:Open the page history through the Wiki UI|Reload the page history) as QA Editor A$/.test(
        source.action,
      )
    );
  if (view === "compareVersions")
    return (
      role === "editor" &&
      !text &&
      /^Compare the first (?:and third versions|version with the third) through the Wiki UI as QA Editor A$/.test(
        source.action,
      )
    );
  if (view === "readVersion")
    return (
      role === "editor" &&
      !!text &&
      !!historicalVersion(source.action) &&
      source.expected.includes('"' + text + '"')
    );
  if (!text) return false;
  switch (view) {
    case "createPage":
      return (
        role === "editor" &&
        /\b(?:create|start|make|complete page creation)\b/i.test(
          source.action,
        ) &&
        /\bpage\b/i.test(request)
      );
    case "restore":
      return (
        role === "editor" &&
        /\brestore (?:the )?first version\b/i.test(source.action)
      );
    case "draft":
      return (
        role === "editor" &&
        /\b(?:replace|edit|type|enter)\b/i.test(source.action) &&
        /\b(?:body|draft)\b/i.test(source.action) &&
        !/\b(?:comment|reply)\b/i.test(source.action)
      );
    case "publish":
      return (
        role === "editor" &&
        /\b(?:publish|save|update)\b/i.test(source.action) &&
        !/\b(?:comment|reply|fragment|template|mention|table|anchor)s?\b/i.test(
          source.action,
        )
      );
    case "selectText":
      return /\b(?:select|highlight|mark)\b/i.test(source.action);
    case "activateComment":
      return /^Activate Comment(?: as the reader)?$/i.test(source.action);
    case "readComment":
      return (
        /^Reload the page(?: in the reader session)?$/i.test(source.action) &&
        source.data.includes('target "' + text + '"')
      );
    case "commentDraft":
      return (
        /\b(?:enter|compose|type|draft)\b/i.test(source.action) &&
        /\b(?:reply|comment)\b/i.test(source.action) &&
        !!target === /\breply\b/i.test(source.action)
      );
    case "submitComment":
      return (
        /\b(?:submit|save|post)\b/i.test(source.action) &&
        /\b(?:reply|comment)\b/i.test(source.action)
      );
    case "fragment":
    case "comment":
      return (
        !!target === (view === "fragment") &&
        /\b(?:add|creates?|submit|post|leave|save)\b/i.test(source.action) &&
        /\bcomment\b/i.test(request) &&
        (view === "fragment" ||
          !/\b(?:fragment|inline|selected text)\b/i.test(source.action))
      );
    case "reply":
      return (
        !!target &&
        /\b(?:reply|respond)\b/i.test(source.action) &&
        !/\b(?:draft|compose|enter)\b/i.test(source.action)
      );
    default:
      return false;
  }
}

type Space = AtlasFixtures["spaces"][number];
export async function openOwnedSpace(wiki: Page, space: Space) {
  const address = atlasOrigin + "/wiki/" + space.key;
  await wiki.goto(address);
  await expect(wiki).toHaveURL(address);
  await expect(
    wiki
      .getByRole("main")
      .getByRole("heading", { name: space.name, exact: true }),
  ).toBeVisible({ timeout: 15000 });
}

export async function runWikiOperation({
  wiki,
  op,
  pageId,
  atlas,
  proof,
  signal,
  source,
}: {
  wiki: Page;
  op: Operation;
  pageId?: string;
  atlas: AtlasFixtures;
  proof: string[];
  signal: AbortSignal;
  source?: Step;
}): Promise<string | undefined> {
  signal.throwIfAborted();
  if (
    op.view === "templates" ||
    op.view === "chooseTemplate" ||
    op.view === "createPage"
  ) {
    const space = atlas.spaces[0];
    if (
      !space?.secondRole ||
      op.role !== "editor" ||
      (op.view === "createPage" && space.pages.some((v) => v.title === op.item))
    )
      throw Error("Invalid space");
    const dialog = wiki.getByRole("dialog", { name: "New page", exact: true });
    const list = wiki.getByRole("listbox", { name: "Template", exact: true });
    const choice = dialog.getByRole("combobox", {
      name: "Template",
      exact: true,
    });
    const title = dialog.getByRole("textbox", { name: "Title", exact: true });
    const inDialog =
      wiki.url() === atlasOrigin + "/wiki/" + space.key &&
      (await dialog.isVisible());
    if (!inDialog) {
      await openOwnedSpace(wiki, space);
      await wiki
        .getByRole("button", { name: "Create page", exact: true })
        .click();
      await wiki.getByRole("menuitem", { name: "Page", exact: true }).click();
    }
    const finish =
      op.view === "createPage" &&
      inDialog &&
      !(await list.isVisible()) &&
      (await title.inputValue()) === op.item;
    if (!finish) {
      if (!(await list.isVisible())) await choice.click();
      await expect(list).toBeVisible();
      const choices = await list.getByRole("option").allInnerTexts();
      proof.push(
        "Template chooser: " + choices.map((v) => v.split(" — ")[0]).join(", "),
      );
      if (op.view === "templates") return;
      const matches = choices.filter((v) => v.split(" — ")[0] === op.text);
      if (matches.length !== 1) throw Error("No unique template");
      await list.getByRole("option", { name: matches[0], exact: true }).click();
    }
    if (
      (
        await choice.evaluate((el) =>
          el instanceof HTMLInputElement
            ? el.value
            : (el as HTMLElement).innerText,
        )
      ).split(" — ")[0] !== op.text
    )
      throw Error("Unexpected template selection");
    if (op.text !== "Blank page") await expect(title).not.toHaveValue("");
    await expect(title).toBeEditable();
    const initial = await title.inputValue();
    if (!finish)
      proof.push(
        "Selected " +
          op.text +
          ". Proposed title: " +
          (initial || "(empty)") +
          ". Title field editable: " +
          (await title.isEditable()) +
          ".",
      );
    if (op.view === "chooseTemplate") return;
    if (!finish) await title.fill(op.item);
    await expect(title).toHaveValue(op.item);
    signal.throwIfAborted();
    await dialog.getByRole("button", { name: "Create", exact: true }).click();
    await wiki.waitForURL(
      (u) => u.origin === atlasOrigin && u.pathname.startsWith("/wiki/p/"),
      { timeout: 15000 },
    );
    const id = new URL(wiki.url()).pathname.split("/")[3];
    await atlas.registerCreatedPage(id, op.item);
    proof.push(
      "Verified new page in the owned space under the edited title: " +
        op.item +
        ".",
    );
    await wiki.goto(atlasOrigin + "/wiki/p/" + id);
    await expect(
      wiki
        .getByRole("main")
        .getByRole("heading", { name: op.item, exact: true }),
    ).toBeVisible({ timeout: 15000 });
    if (op.text === "Blank page") {
      const body = wiki
        .getByRole("main")
        .locator("[role=textbox][contenteditable=false]");
      await expect(body).toBeVisible({ timeout: 12000 });
      await expect(body).toHaveText("", { useInnerText: true });
      await expect(body.locator(":scope > :not(p), p > :not(br)")).toHaveCount(
        0,
      );
      proof.push(
        "The new blank document contains no headings, tables, or content.",
      );
    }
    const sections = source && requiredSections(source.expected, op.item);
    if (sections) {
      const headings = wiki
        .getByRole("main")
        .locator("[role=textbox][contenteditable=false]")
        .getByRole("heading");
      for (const label of sections) {
        const heading = headings.filter({
          hasText: new RegExp("^" + label + "$", "i"),
        });
        await expect(heading).toBeVisible({ timeout: 12000 });
        await expect
          .poll(() =>
            heading.evaluate(
              (el) =>
                !!el.nextElementSibling &&
                !el.nextElementSibling.matches(
                  "h1,h2,h3,h4,h5,h6,[role=heading]",
                ),
            ),
          )
          .toBe(true);
        proof.push(
          "Verified heading and section content after reopening: " + label,
        );
      }
    }
    return id;
  }
  if (!pageId) throw Error("Missing owned page");
  await atlas.verifyAccess(pageId);
  const page = atlas.spaces
    .flatMap((s) => s.pages)
    .find((p) => p.id === pageId);
  if (
    !page ||
    page.title !== op.item ||
    (op.role === "reader" && page.restricted)
  )
    throw Error("Invalid page or actor");
  const address = atlasOrigin + "/wiki/p/" + pageId;
  if (op.view === "openFromSpace") {
    await openFromSpace(wiki, atlas, op, signal, proof);
    return;
  }
  if (
    op.view === "savePageComment" ||
    op.view === "readPageComment" ||
    ownCommentViews.some((v) => v === op.view)
  ) {
    if (!source || !allowedPageComment(op, source) || page.restricted)
      throw Error("Invalid page comment action");
    if (op.view === "savePageComment" || op.view === "saveCommentEdit") {
      if (wiki.url() !== address)
        throw Error("Comment draft belongs to another page");
    } else {
      await wiki.goto(address);
      await expect(
        wiki
          .getByRole("main")
          .getByRole("heading", { name: op.item, exact: true }),
      ).toBeVisible({ timeout: 15000 });
    }
    if (op.view === "savePageComment" || op.view === "readPageComment") {
      await interactWithComments(
        wiki,
        {
          ...op,
          view: op.view === "savePageComment" ? "submitComment" : "readComment",
        },
        proof,
        signal,
        atlas,
      );
      await verifyUnderArticle(wiki, op.text!, proof);
    } else {
      const { interactWithOwnComment } = await import("./wiki-comments");
      await interactWithOwnComment(wiki, op, proof, signal, atlas);
    }
    return;
  }
  if (op.view === "submitComment" || op.view === "activateComment") {
    if (wiki.url() !== address)
      throw Error("Draft belongs to a different page");
    await interactWithComments(wiki, op, proof, signal, atlas);
    return;
  }
  const publish = async () => {
    await publishDraft(wiki, atlas, pageId, op.text!, signal, proof);
    if (source)
      await checkPublication(wiki, atlas, pageId, source.expected, proof);
  };
  if (
    op.view === "publish" &&
    wiki.url() === address &&
    (await wiki.locator("[contenteditable=true]").isVisible())
  ) {
    await publish();
    return;
  }
  await wiki.goto(address);
  await expect(
    wiki.getByRole("main").getByRole("heading", { name: op.item, exact: true }),
  ).toBeVisible({ timeout: 15000 });
  if (op.view === "publish") await publish();
  else if (
    ["readVersion", "history", "compareVersions"].includes(op.view) &&
    source
  )
    await inspectVersion(wiki, pageId, op, source, atlas, proof);
  else if (op.view === "draft") {
    const n = await atlas.publishedVersion(pageId);
    const previous = source?.data.match(
      /; replace "([^"]+)" with "[^"]+"\.$/,
    )?.[1];
    if (previous)
      await expect(
        wiki.getByRole("main").locator("[role=textbox][contenteditable=false]"),
      ).toHaveText(previous, { useInnerText: true, timeout: 12000 });
    await enterDraft(wiki, op.text!);
    if (n !== (await atlas.publishedVersion(pageId)))
      throw Error("Draft was published");
    proof.push(
      "Verified draft body with published revision still " + n + ": " + op.text,
    );
  } else if (op.view === "restore")
    await restoreFirst(wiki, op, atlas, pageId, signal, proof, source);
  else await interactWithComments(wiki, op, proof, signal, atlas);
}
