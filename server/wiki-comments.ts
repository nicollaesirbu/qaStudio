import { expect, type Page } from "@playwright/test";
import type { Operation } from "./executor-world";
import type { AtlasFixtures } from "./atlas-fixtures";

export async function verifyCommentSetup(
  editor: Page,
  reader: Page,
  atlas: AtlasFixtures,
  proof: string[],
  content?: string,
) {
  for (const [role, page] of [
    ["editor", editor],
    ["reader", reader],
  ] as const) {
    const main = page.getByRole("main");
    if (content)
      await expect(
        main.locator("[role=textbox][contenteditable=false]"),
      ).toHaveText(content, { useInnerText: true, timeout: 12000 });
    await page
      .getByRole("button", { name: "Account menu", exact: true })
      .click();
    const menu = page.getByRole("menu");
    try {
      await expect(menu).toBeVisible();
      await expect
        .poll(async () =>
          (await menu.locator("p").allInnerTexts()).some((v) =>
            atlas.matchesAuthor(role, v),
          ),
        )
        .toBe(true);
    } finally {
      await page.keyboard.press("Escape");
    }
    await expect(menu).toBeHidden();
    proof.push(
      "Verified the displayed " +
        role +
        " account and page body in its own session.",
    );
  }
  await editor
    .getByRole("main")
    .getByRole("button", { name: "Comments", exact: true })
    .click();
  const panel = editor.getByRole("complementary", {
    name: "Comments",
    exact: true,
  });
  await expect(
    panel.getByText("Be the first to comment", { exact: true }),
  ).toBeVisible({ timeout: 12000 });
  await expect(
    panel.getByRole("link", { name: "Link to this comment", exact: true }),
  ).toHaveCount(0);
  await expect(
    panel.getByRole("button", { name: "Add a comment", exact: true }),
  ).toBeEnabled();
  await panel
    .getByRole("button", { name: "Close comments", exact: true })
    .click();
  await expect(panel).toBeHidden();
  proof.push(
    "Verified the empty feed, zero saved comment links and the available Add a comment control.",
  );
}

async function verifyMetadata(
  saved: import("playwright").Locator,
  atlas: AtlasFixtures,
  author: Operation["role"],
  proof: string[],
) {
  const lines = saved.locator("..").locator("p").filter({ visible: true });
  const message = (await saved.innerText()).trim();
  const metadata = async () =>
    (await lines.allInnerTexts()).filter((v) => v.trim() !== message);
  await expect
    .poll(async () =>
      (await metadata()).some((v) => atlas.matchesAuthor(author, v)),
    )
    .toBe(true);
  let timestamp: string | undefined;
  await expect
    .poll(async () => {
      timestamp = (await metadata())
        .map((v) => v.replace(/ · edited$/, ""))
        .find((v) => /\d+:\d+/.test(v) && Number.isFinite(Date.parse(v)));
      return !!timestamp;
    })
    .toBe(true);
  proof.push(
    "Displayed author matches the verified " + author + " account.",
    "The saved message has a visible date and time.",
    ...(/^[-0-9/.,: AMP]+$/i.test(timestamp!)
      ? ["Timestamp displayed in the comment row: " + timestamp]
      : []),
  );
}

// All selectors and writes are scoped to the current owned page or its Comments panel.
export async function interactWithComments(
  wiki: Page,
  op: Operation,
  proof: string[],
  signal: AbortSignal,
  atlas: AtlasFixtures,
) {
  const main = wiki.getByRole("main");
  const text = op.text!;
  const panel = wiki.getByRole("complementary", {
    name: "Comments",
    exact: true,
  });
  const comments = main.getByRole("button", { name: "Comments", exact: true });
  if (op.view === "readComment") {
    await comments.click();
    const entry = panel
      .getByText(text, { exact: true })
      .and(panel.locator("p"));
    await expect(entry).toBeVisible({ timeout: 12000 });
    await verifyMetadata(entry, atlas, "editor", proof);
    proof.push(
      "The " +
        op.role +
        " session reopened the editor's saved comment: " +
        text,
    );
    return;
  }
  if (op.view === "activateComment") {
    await expect
      .poll(() => wiki.evaluate(() => getSelection()?.toString().trim()))
      .toBe(text);
    await main.getByRole("button", { name: "Comment", exact: true }).click();
    await expect(panel.getByRole("blockquote")).toHaveText(text);
    await expect(
      panel.getByRole("textbox", { name: "New comment", exact: true }),
    ).toBeEditable();
    proof.push(
      "Verified the selected quote in the open comment composer: " + text,
    );
    return;
  }
  const submit = op.view === "submitComment";
  let quote = op.view === "fragment" ? op.target : undefined;
  const reply =
    op.view === "reply" ||
    (op.view === "commentDraft" && !!op.target) ||
    (submit &&
      (await panel
        .getByRole("textbox", { name: "Reply", exact: true })
        .isVisible()) &&
      !(await panel
        .getByRole("textbox", { name: /^(Add a page comment|New comment)$/ })
        .isVisible()));
  if (submit) {
    await expect(panel).toBeVisible();
    if (
      await panel
        .getByRole("textbox", { name: "New comment", exact: true })
        .isVisible()
    ) {
      quote = (await panel.getByRole("blockquote").innerText()).trim();
      if (!quote || (op.target && quote !== op.target))
        throw Error("Comment quote changed");
    }
    if (reply && !op.target) throw Error("Reply target required");
    if (!reply && !quote && op.target)
      throw Error("Cannot submit a fragment as a page comment");
  } else if (op.view === "fragment" || op.view === "selectText") {
    const quote = op.view === "fragment" ? op.target! : text;
    const body = main.locator("[role=textbox][contenteditable=false]");
    await body
      .getByText(quote, { exact: true })
      .click({ clickCount: 3, timeout: 12000 });
    await expect
      .poll(() => wiki.evaluate(() => getSelection()?.toString().trim()))
      .toBe(quote);
    const button = main.getByRole("button", { name: "Comment", exact: true });
    await expect(button).toBeVisible();
    proof.push(
      op.role + " selected the exact text and verified Comment: " + quote,
    );
    if (op.view === "selectText") return;
    await button.click();
    await expect(panel.getByRole("blockquote")).toHaveText(quote);
  } else {
    await comments.click();
    if (op.view === "comment" || (op.view === "commentDraft" && !reply))
      await panel
        .getByRole("button", { name: "Add a comment", exact: true })
        .click();
    else if (!reply) throw Error("Unsupported Wiki operation");
  }
  if (reply) {
    await expect(
      panel.getByText(op.target!, { exact: true }).and(panel.locator("p")),
    ).toBeVisible({ timeout: 12000 });
    await expect(
      panel.getByRole("textbox", { name: "Reply", exact: true }),
    ).toHaveCount(1);
  }
  const input = panel.getByRole("textbox", {
    name: reply ? "Reply" : quote ? "New comment" : "Add a page comment",
    exact: true,
  });
  if (!submit || (quote && (await input.inputValue()) === ""))
    await input.fill(text);
  await expect(input).toHaveValue(text);
  if (op.view === "commentDraft") {
    proof.push(
      op.role +
        " entered an unsent " +
        (reply ? "reply to " + op.target : "page comment") +
        ": " +
        text,
    );
    return;
  }
  const saved = panel.getByText(text, { exact: true }).and(panel.locator("p"));
  await expect(saved).toHaveCount(0);
  signal.throwIfAborted();
  await panel
    .getByRole("button", { name: reply ? "Reply" : "Comment", exact: true })
    .click();
  await expect(saved).toBeVisible({ timeout: 12000 });
  await expect
    .poll(
      async () => ((await input.isVisible()) ? await input.inputValue() : ""),
      { timeout: 12000 },
    )
    .toBe("");
  await wiki.reload();
  await comments.click({ timeout: 15000 });
  await expect(saved).toBeVisible({ timeout: 12000 });
  const link = saved
    .locator("..")
    .getByRole("link", { name: "Link to this comment", exact: true });
  await expect(link).toHaveAttribute("href", /^#comment-[\w-]+$/);
  if (quote) {
    const mark = main
      .locator("[data-comment-id]")
      .and(main.getByText(quote, { exact: true }));
    await expect(mark).toHaveAttribute(
      "data-comment-id",
      (await link.getAttribute("href"))!.slice(9),
    );
    await expect(mark).toBeVisible();
    await expect
      .poll(() =>
        mark.evaluate((el) => {
          const style = getComputedStyle(el);
          return (
            !["transparent", "rgba(0, 0, 0, 0)"].includes(
              style.backgroundColor,
            ) ||
            (parseFloat(style.borderBottomWidth) > 0 &&
              style.borderBottomStyle !== "none")
          );
        }),
      )
      .toBe(true);
    await expect(panel.getByRole("blockquote")).toHaveText(quote);
    proof.push(
      "Verified the exact highlighted quote and comment link reference after reload: " +
        quote,
    );
  }
  await verifyMetadata(saved, atlas, op.role, proof);
  if (reply) {
    const parent = panel
      .getByText(op.target!, { exact: true })
      .and(panel.locator("p"));
    await expect(parent).toBeVisible();
    const sameThread = await saved.evaluate(
      (element, parent) =>
        element.parentElement?.parentElement?.contains(parent) &&
        !!(
          parent.compareDocumentPosition(element) &
          Node.DOCUMENT_POSITION_FOLLOWING
        ),
      await parent.elementHandle(),
    );
    if (!sameThread) throw Error("Could not verify thread order");
    proof.push(
      "Verified original message followed by its reply in the same thread after reload.",
    );
  }
  proof.push(
    "Verified " +
      op.role +
      " " +
      op.view +
      " and permanent link after reload: " +
      text,
  );
}

// A mutable comment is bound to a single fresh fixture, its account, page
// and observed permanent link. Never identify a mutation by text alone.
type Receipt = {
  page: string;
  item: string;
  text: string;
  intent: "edit" | "delete";
  href: string;
  state: "ready" | "draft" | "edited" | "deleted";
  draft?: string;
};
const created = new WeakMap<AtlasFixtures, Receipt>();
const feed = (wiki: Page) =>
  wiki.getByRole("complementary", { name: "Comments", exact: true });
const permalink = (panel: import("playwright").Locator) =>
  panel.getByRole("link", { name: "Link to this comment", exact: true });
const comment = (panel: import("playwright").Locator, text: string) =>
  panel.getByText(text, { exact: true }).and(panel.locator("p"));
async function confirmedEntry(
  wiki: Page,
  text: string,
  atlas: AtlasFixtures,
  proof: string[],
  expected?: string,
) {
  const panel = feed(wiki),
    line = comment(panel, text);
  await expect(line).toBeVisible({ timeout: 12000 });
  await expect(permalink(panel)).toHaveCount(1);
  await expect(panel.getByRole("blockquote")).toHaveCount(0);
  const link = permalink(line.locator(".."));
  await expect(link).toHaveAttribute("href", expected ?? /^#comment-[\w-]+$/);
  await verifyMetadata(line, atlas, "editor", proof);
  return (await link.getAttribute("href"))!;
}
export async function seedOwnComment(
  wiki: Page,
  atlas: AtlasFixtures,
  proof: string[],
  signal: AbortSignal,
  item: string,
  initial: { intent: "edit" | "delete"; text: string },
) {
  if (created.has(atlas)) throw Error("An owned comment is already registered");
  const { atlasOrigin } = await import("./atlas-fixtures");
  const owned = atlas.spaces
    .flatMap((v) => v.pages)
    .filter((v) => v.title === item && !v.restricted);
  if (
    owned.length !== 1 ||
    wiki.url() !== atlasOrigin + "/wiki/p/" + owned[0].id
  )
    throw Error("Unverified comment page");
  await atlas.verifyAccess(owned[0].id);
  await interactWithComments(
    wiki,
    { role: "editor", view: "comment", item, text: initial.text },
    proof,
    signal,
    atlas,
  );
  const href = await confirmedEntry(wiki, initial.text, atlas, proof);
  await expect(feed(wiki).getByText(/· edited$/)).toHaveCount(0);
  created.set(atlas, {
    page: wiki.url(),
    item,
    ...initial,
    href,
    state: "ready",
  });
  proof.push(
    "Verified one unedited, unreplied-to page comment by the editor with a stable link: " +
      initial.text,
  );
}
export async function interactWithOwnComment(
  wiki: Page,
  op: Operation,
  proof: string[],
  signal: AbortSignal,
  atlas: AtlasFixtures,
) {
  const rec = created.get(atlas);
  if (
    !rec ||
    rec.item !== op.item ||
    op.role !== "editor" ||
    rec.page !== wiki.url()
  )
    throw Error("No owned comment is registered for this page");
  const panel = feed(wiki);
  if (op.view !== "saveCommentEdit")
    await wiki
      .getByRole("main")
      .getByRole("button", { name: "Comments", exact: true })
      .click();
  const input = panel.getByRole("textbox", {
    name: "Edit comment",
    exact: true,
  });
  const original = comment(panel, rec.text),
    row = original.locator("..");
  const removed = async () => {
    await expect(
      panel.getByText("Be the first to comment", { exact: true }),
    ).toBeVisible({ timeout: 12000 });
    await expect(original).toHaveCount(0);
    await expect(permalink(panel)).toHaveCount(0);
    await expect(
      panel.getByRole("button", { name: "Add a comment", exact: true }),
    ).toBeEnabled();
  };
  if (
    op.view === "readDeletedComment" &&
    rec.state === "deleted" &&
    op.text === rec.text
  ) {
    await removed();
    proof.push(
      "The original message and comment link remain absent after reload.",
    );
    return;
  }
  if (
    rec.intent === "delete" &&
    rec.state === "ready" &&
    op.view === "deleteComment" &&
    op.text === rec.text
  ) {
    await confirmedEntry(wiki, rec.text, atlas, proof, rec.href);
    signal.throwIfAborted();
    let accepted = false;
    const confirm = async (d: import("playwright").Dialog) => {
      if (
        !signal.aborted &&
        d.type() === "confirm" &&
        d.page() === wiki &&
        wiki.url() === rec.page &&
        d.message() === "Delete this comment?"
      ) {
        accepted = true;
        await d.accept().catch(() => {
          accepted = false;
        });
      } else await d.dismiss().catch(() => {});
    };
    wiki.once("dialog", confirm);
    try {
      await row.getByRole("button", { name: "Delete", exact: true }).click();
    } finally {
      wiki.off("dialog", confirm);
    }
    if (!accepted) throw Error("Exact comment confirmation unavailable");
    await removed();
    rec.state = "deleted";
    proof.push(
      "Confirmed deletion of the editor's own comment. Its message and link are absent in the empty feed.",
    );
    return;
  }
  if (rec.intent !== "edit" || !op.text || op.text === rec.text)
    throw Error("Edit not requested");
  if (
    op.view === "editComment" &&
    rec.state === "ready" &&
    op.target === rec.text
  ) {
    await confirmedEntry(wiki, rec.text, atlas, proof, rec.href);
    await row.getByRole("button", { name: "Edit", exact: true }).click();
    await expect(input).toHaveValue(rec.text);
    await input.fill(op.text);
    await expect(input).toHaveValue(op.text);
    rec.draft = op.text;
    rec.state = "draft";
    proof.push(
      "The selected editor comment has the exact unsaved draft: " + op.text,
    );
    return;
  }
  if (op.text !== rec.draft)
    throw Error("The source no longer matches the selected comment");
  if (
    op.view === "saveCommentEdit" &&
    rec.state === "draft" &&
    op.target === rec.text
  ) {
    await expect(input).toHaveValue(rec.draft);
    signal.throwIfAborted();
    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect(input).toHaveCount(0, { timeout: 12000 });
    await confirmedEntry(wiki, rec.draft, atlas, proof, rec.href);
    await expect(original).toHaveCount(0);
    rec.state = "edited";
    proof.push(
      "The saved revision retained the same comment link and verified author.",
    );
    return;
  }
  if (op.view === "readEditedComment" && rec.state === "edited") {
    await confirmedEntry(wiki, rec.draft, atlas, proof, rec.href);
    await expect(original).toHaveCount(0);
    proof.push(
      "Reopened the edited comment with unchanged author and link: " +
        rec.draft,
    );
    return;
  }
  throw Error("Unexpected comment lifecycle or duplicate mutation");
}
