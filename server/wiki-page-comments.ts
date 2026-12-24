import { expect, type Page } from "@playwright/test";
import { isDeepStrictEqual } from "node:util";
import type { Operation, Recipe } from "./executor-world";
import {
  body,
  heading,
  open,
  role,
  visible,
  type Mapping,
  type Step,
} from "./wiki-outcomes";

export class CommentPlacementMismatch extends Error {
  constructor(
    readonly observed: {
      panelLeft: number;
      commentTop: number;
      articleRight: number;
      articleBottom: number;
      underArticle: number;
    },
  ) {
    super(
      "The saved comment is visible only in the Comments side panel. No matching comment is displayed beneath the article.",
    );
  }
}

const itemPattern =
  /^Actor "QA (Editor|Reader)", (?:((?:independent )?(?:reader|editor)) session, )?Wiki page "([^"]+)"(.*)$/;
export function pageDiscussion(source: Step): Mapping | undefined {
  const actor = source.data.match(itemPattern);
  if (!actor) return;
  const [, account, session, item, request] = actor;
  const reader = account === "Reader",
    as = reader ? "reader" : "editor";
  if (session && session.replace(/^independent /, "") !== as) return;
  const { expected, action } = source;
  const save = request.match(/^; submit "([^"]+)"\.$/);
  if (!reader && save) {
    const text = save[1];
    if (
      (action === "Save the general page comment" &&
        expected ===
          'The comment feed beneath page "' +
            item +
            '" displays "' +
            text +
            '" as a general page comment.') ||
      (action === "Save the parent comment" &&
        expected === '"' + text + '" is saved beneath "' + item + '".')
    )
      return open(
        { role: as, view: "savePageComment", item, text },
        heading(item),
        body(text),
        visible("link", "Link to this comment"),
      );
  }
  if (
    request === "." &&
    action ===
      (reader ? "Reload the page in the reader session" : "Reload the page")
  ) {
    const text = reader
      ? expected.match(/^"([^"]+)" appears beneath /)?.[1]
      : expected.match(/ still displays "([^"]+)"\.$/)?.[1];
    if (
      text &&
      expected ===
        (reader
          ? '"' +
            text +
            '" appears beneath "' +
            item +
            '" with author "QA Editor" and an associated time. The source specifies no automatic-refresh mechanism or maximum visibility delay.'
          : 'The feed beneath "' + item + '" still displays "' + text + '".')
    )
      return open(
        { role: as, view: "readPageComment", item, text },
        heading(item),
        body(text),
        visible("link", "Link to this comment"),
      );
  }
}

export function ownCommentSetup(source: Step) {
  if (source.action !== "Prepare isolated Wiki fixtures") return;
  const m = source.data.match(
    /^Page "([^"]+)" with body "([^"]+)"\. Editor "QA Editor" and reader "QA Reader" are independent test accounts and project participants; the editor can edit the page and the reader can view it\. Through the Wiki UI, create (own )?comment "([^"]+)" as "QA Editor"(, without replies)?\. Use isolated owned fixtures, automatic cleanup and QA-only membership verified\.$/,
  );
  if (!m || !!m[3] !== !!m[5]) return;
  const [, title, content, , text] = m;
  if (
    ![title, content, text].every(
      (v) => v === v.trim() && /^[^<>@\r\n]{1,120}$/.test(v),
    ) ||
    new Set([title, content, text]).size !== 3
  )
    return;
  const intent = m[3] ? "delete" : "edit";
  if (
    source.expected !==
    '"' +
      text +
      '" exists with author "QA Editor" and has not been ' +
      (intent === "delete" ? "deleted" : "edited") +
      ". Missing prerequisites produce a Blocked result."
  )
    return;
  return { title, content, text, intent } as const;
}
export const ownCommentViews = [
  "editComment",
  "saveCommentEdit",
  "deleteComment",
  "readEditedComment",
  "readDeletedComment",
] as const;
export function ownCommentStep(source: Step): Mapping | undefined {
  const actor = source.data.match(
    /^Actor "QA Editor", Wiki page "([^"]+)"; (.+)\.$/,
  );
  if (!actor) return;
  const [, item, request] = actor;
  const { action, expected } = source;
  const base = { role: "editor" as const, item };
  const edit = request.match(
    /^open editing for own comment "([^"]+)" and replace its content with "([^"]+)"$/,
  );
  if (
    edit &&
    edit[1] !== edit[2] &&
    action === "Edit the owned comment" &&
    expected ===
      'The edit draft contains exactly "' +
        edit[2] +
        '" for the selected comment.'
  )
    return open(
      { ...base, view: "editComment", target: edit[1], text: edit[2] },
      {
        type: "value",
        locator: role("textbox", "Edit comment"),
        value: edit[2],
      },
    );
  const save = request.match(
    /^submit "([^"]+)" for the comment previously containing "([^"]+)"$/,
  );
  if (
    save &&
    save[1] !== save[2] &&
    action === "Save the comment edit" &&
    expected ===
      'The selected comment displays "' +
        save[1] +
        '" as its current content and remains attributed to "QA Editor".'
  )
    return open(
      { ...base, view: "saveCommentEdit", target: save[2], text: save[1] },
      body(save[1]),
      visible("link", "Link to this comment"),
    );
  const revised = expected.match(
    /^The comment's current content remains "([^"]+)" and its author remains "QA Editor"\.$/,
  );
  if (
    action === "Reload the page" &&
    request === "target the edited comment" &&
    revised
  )
    return open(
      { ...base, view: "readEditedComment", text: revised[1] },
      body(revised[1]),
      visible("link", "Link to this comment"),
    );
  const del = request.match(
    /^delete own comment "([^"]+)", completing confirmation if the UI requires it$/,
  );
  const removed = request.match(/^target the deleted comment "([^"]+)"$/);
  if (
    del &&
    action === "Delete the owned comment through the Wiki UI" &&
    expected ===
      '"' +
        del[1] +
        '" is no longer displayed as an active comment. The source does not prescribe whether a deletion placeholder remains.'
  )
    return open(
      { ...base, view: "deleteComment", text: del[1] },
      heading(item),
      { type: "hidden", locator: { by: "text", value: del[1] } },
    );
  if (
    removed &&
    action === "Reload the page" &&
    expected === '"' + removed[1] + '" does not reappear as an active comment.'
  )
    return open(
      { ...base, view: "readDeletedComment", text: removed[1] },
      heading(item),
      { type: "hidden", locator: { by: "text", value: removed[1] } },
    );
}
export function allowedPageComment(op: Operation, source: Step) {
  const match = (pageDiscussion(source) ?? ownCommentStep(source))?.instruction;
  return !!match && "open" in match && isDeepStrictEqual(match.open, op);
}
export function mappedPageComment(source: Step, recipe: Recipe) {
  const item = recipe.pages[0]?.title;
  const own = recipe.initialComment;
  const planned = own
    ? ownCommentStep(source)
    : recipe.noComments
      ? pageDiscussion(source)
      : undefined;
  const op = planned?.instruction;
  if (!op || !("open" in op) || op.open.item !== item) return;
  if (own) {
    const current = op.open;
    if (
      current.view === "deleteComment" ||
      current.view === "readDeletedComment"
    ) {
      if (own.intent !== "delete" || current.text !== own.text) return;
    } else if (
      own.intent !== "edit" ||
      (current.view !== "readEditedComment" && current.target !== own.text) ||
      current.text === own.text
    )
      return;
  }
  return planned;
}

export async function verifyUnderArticle(
  wiki: Page,
  text: string,
  proof: string[],
) {
  const main = wiki.getByRole("main");
  const article = main.locator("[role=textbox][contenteditable=false]");
  const panel = wiki.getByRole("complementary", {
    name: "Comments",
    exact: true,
  });
  const entry = panel.getByText(text, { exact: true }).and(panel.locator("p"));
  await expect(article).toBeVisible();
  await expect(entry).toBeVisible();
  const pageText = main.getByText(text, { exact: true });
  const [doc, message, matches] = await Promise.all([
    article.boundingBox(),
    entry.boundingBox(),
    pageText.count(),
  ]);
  if (!doc || !message) throw Error("Comment layout unavailable");
  const right = doc.x + doc.width,
    bottom = doc.y + doc.height;
  const below = (box: typeof doc | null) =>
    !!box && box.x < right && box.x + box.width > doc.x && box.y >= bottom;
  const observed = {
    panelLeft: Math.round(message.x),
    commentTop: Math.round(message.y),
    articleRight: Math.round(right),
    articleBottom: Math.round(bottom),
    underArticle: 0,
  };
  const underneath =
    below(message) || (matches === 1 && below(await pageText.boundingBox()));
  proof.push(
    "General comment position relative to article: " +
      JSON.stringify({ ...observed, underArticle: underneath ? 1 : 0 }),
  );
  if (underneath) return;
  if (
    matches === 0 &&
    message.x >= right &&
    (await wiki.getByText(text, { exact: true }).count()) === 1
  ) {
    await panel
      .getByRole("button", { name: "Close comments", exact: true })
      .click();
    await expect(panel).toBeHidden();
    await expect(article).toBeVisible();
    const closed = await wiki
      .getByText(text, { exact: true })
      .filter({ visible: true })
      .count();
    proof.push(
      "Visible exact comment matches with the side panel closed: " +
        closed +
        ".",
    );
    await main.getByRole("button", { name: "Comments", exact: true }).click();
    await expect(entry).toBeVisible();
    if (!closed) throw new CommentPlacementMismatch(observed);
  }
  throw Error("Could not verify the position of the saved comment.");
}
