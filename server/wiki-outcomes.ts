import { comparisonKind } from "./wiki-history-checks";
import type { Plan } from "./execution-plan";
import type { Operation, Recipe } from "./executor-world";
import { historicalVersion } from "./wiki-versions";
export type Step = { action: string; data: string; expected: string };
export type Assertion = Plan["steps"][number]["assertions"][number];
type Action = Plan["steps"][number]["actions"][number];
type Instruction = { open: Operation } | { action: Action };
export type Mapping = { instruction?: Instruction; assertions: Assertion[] };

export const role = (value: string, name: string) => ({
  by: "role" as const,
  value,
  name,
});
export const visible = (value: string, name: string): Assertion => ({
  type: "visible",
  locator: role(value, name),
});
export const enabled = (value: string, name: string): Assertion => ({
  type: "enabled",
  locator: role(value, name),
});
export const body = (value: string): Assertion => ({
  type: "visible",
  locator: { by: "text", value },
});
export const heading = (name: string) => visible("heading", name);
export const open = (
  operation: Operation,
  ...assertions: Assertion[]
): Mapping => ({ instruction: { open: operation }, assertions });

// Replace only exact quoted source operands with placeholders. Unrecognized
// qualifiers require adaptive coverage review. Exclude injected placeholders.
const outcome = (expected: string, pairs: Record<string, string>) => {
  if (/[\[\]]/.test(expected)) return "";
  for (const [token, text] of Object.entries(pairs))
    expected = expected.replaceAll('"' + text + '"', "[" + token + "]");
  return expected;
};
export function publicationStep(
  { action, data, expected }: Step,
  recipe: Recipe,
): Mapping | undefined {
  const { title: item } = recipe.pages[0],
    role = "editor" as const;
  const versions = recipe.initialVersions?.versions;
  if (
    versions &&
    comparisonKind({ action, data, expected }) &&
    data.startsWith('Page "' + item + '";')
  )
    return open(
      { role, view: "compareVersions", item },
      body("Version 1 → version 3"),
    );
  if (
    versions &&
    action === "Reload the page history as QA Editor A" &&
    data ===
      'Page "' +
        item +
        '"; original version identities and recorded author/time values.' &&
    expected ===
      "The original three entries retain their identities, order, author and time values."
  )
    return open(
      { role, view: "history", item },
      visible("button", "CURRENT (v. 4)"),
      ...[1, 2, 3, 4].map((i) => visible("checkbox", "Select version " + i)),
    );

  const revision = historicalVersion(action);
  if (revision && versions && data.startsWith('Page "' + item + '"; ')) {
    const text = versions[revision === 4 ? 0 : revision - 1];
    const result = outcome(expected, { text });
    if (
      /^(?:The (?:historical|version) body is exactly \[text\](?:\. The opened version is in read-only mode, including for this editor| and is displayed in read-only mode(?:\. Opening the three versions has not edited their content)?)|The original (?:first|second|third) version remains readable with body \[text\]|The stored body is exactly \[text\]|The body remains exactly \[text\] after reload)\.$/.test(
        result,
      )
    )
      return open(
        { role, view: "readVersion", item, text },
        body("Version " + revision + " (read-only)"),
        visible("checkbox", "Select version " + revision),
      );
  }
  const author = data.match(
    /^(?:Wiki history view; )?Page "([^"]+)"; (?:version created by publishing|the same version containing) "([^"]+)"\.$/,
  );
  if (
    author?.[1] === item &&
    ((action === "Open the page history through the Wiki UI as QA Editor A" &&
      expected ===
        "The version's author identifies QA Editor A, not QA Reader B.") ||
      (action === "Reload the page history as QA Editor A" &&
        expected ===
          "The same version still identifies QA Editor A as its author."))
  )
    return open(
      { role, view: "history", item, text: author[2] },
      body("Version 1 (read-only)"),
      visible("button", "CURRENT (v. 1)"),
    );
  if (
    action === "Reload the page history as QA Editor A" &&
    data === 'Page "' + item + '"; Wiki history view after restoration.' &&
    expected ===
      "The history still contains four versions, including the distinct version created by restoration."
  )
    return open(
      { role, view: "history", item },
      visible("button", "CURRENT (v. 4)"),
      ...[1, 2, 3, 4].map((i) => visible("checkbox", "Select version " + i)),
    );
  const comparison = data.match(
    /^Page "([^"]+)"; comparison view; first "([^"]+)" and third "([^"]+)"\.$/,
  );
  if (
    action ===
      "Compare the first and third versions through the Wiki UI as QA Editor A" &&
    comparison?.[1] === item &&
    expected ===
      "The comparison displays the selected first and third versions."
  )
    return open(
      { role, view: "compareVersions", item },
      body("Version 1 → version 3"),
      body("− " + comparison[2]),
      body("+ " + comparison[3]),
    );
  const draft = data.match(
    /^Editor view; Page "([^"]+)"; replace "([^"]+)" with "([^"]+)"\.$/,
  );
  if (
    action === "Replace the draft body through the Wiki UI as QA Editor A" &&
    draft?.[1] === item &&
    /^(?:The draft body is|The editor sees the draft body) \[text\]\.$/.test(
      outcome(expected, { text: draft[3] }),
    )
  )
    return open(
      { role, view: "draft", item, text: draft[3] },
      visible("button", "Update"),
      enabled("button", "Update"),
    );
  const publish = data.match(
    /^Editor view; Page "([^"]+)"; body "([^"]+)"(?:; authenticated account "QA Editor A")?\.$/,
  );
  if (
    action === "Publish the page through the Wiki UI as QA Editor A" &&
    publish?.[1] === item
  ) {
    const text = publish[2],
      result = outcome(expected, { text });
    if (
      /^(?:Publication succeeds and creates exactly one version containing \[text\]|This publication creates exactly one additional version containing \[text\]|The (?:first|second|third) version contains \[text\]|The publication completes(?: under QA Editor A's identity)?)\.(?: (?:Three publication versions exist in publication order|The history contains three versions)\.)?$/.test(
        result,
      )
    )
      return open(
        { role, view: "publish", item, text },
        heading(item),
        ...text.split("\\n").map(body),
      );
  }
  const restore = data.match(
    /^Page "([^"]+)"; history view; (?:select the )?first version containing "([^"]+)"\.$/,
  );
  if (
    restore?.[1] === item &&
    action === "Restore the first version through the Wiki UI as QA Editor A"
  ) {
    const text = restore[2],
      history = recipe.initialVersions?.versions;
    if (
      expected ===
        "Restoration creates a distinct fourth version. The history contains exactly four versions." ||
      (history &&
        history[0] === text &&
        expected ===
          "Restoration completes while all three original history entries remain present.") ||
      (history &&
        history[0] === text &&
        expected ===
          'The version created by restoration contains exactly "' +
            text +
            '", without "' +
            history[1] +
            '" or "' +
            history[2] +
            '".')
    )
      return open(
        { role, view: "restore", item, text },
        visible("button", "CURRENT (v. 4)"),
        ...[1, 2, 3, 4].map((i) => visible("checkbox", "Select version " + i)),
      );
  }
}

export function commentStep(
  { action, data, expected }: Step,
  recipe: Recipe,
): Mapping | undefined {
  const { title: item, content: quote } = recipe.pages[0];
  if (!recipe.noComments || !quote) return;
  const fragment = data.match(
    /^(?:QA )?Actor "qa-(reader|editor)", session ([AB]), Wiki page "([^"]+)": (.+)\.$/i,
  );
  if (fragment && fragment[3] === item) {
    const role = fragment[1].toLowerCase() as "editor" | "reader";
    if (
      (role === "reader" ? "B" : "A") !== fragment[2] ||
      (action.endsWith("as the reader") && role !== "reader")
    )
      return;
    const request = fragment[4];
    if (
      /^Select the target (?:text|fragment)(?: as the reader)?$/.test(action) &&
      request === 'select exactly "' + quote + '"' &&
      /^(?:The Comment action is (?:available for|visible for the selected text) \[quote\]|The reader can access Comment for the selected fragment)\.$/.test(
        outcome(expected, { quote }),
      )
    )
      return open(
        { role, view: "selectText", item, text: quote },
        visible("button", "Comment"),
        enabled("button", "Comment"),
      );
    if (
      /^Activate Comment(?: as the reader)?$/.test(action) &&
      [
        'activate Comment for "' + quote + '"',
        'activate Comment for selected text "' + quote + '"',
      ].includes(request) &&
      (expected === 'A comment entry interface opens for "' + quote + '".' ||
        (role === "reader" &&
          expected ===
            'A comment entry interface opens for "' +
              quote +
              '" while the actor remains "qa-reader" with reader permissions.'))
    )
      return open(
        { role, view: "activateComment", item, text: quote },
        visible("textbox", "New comment"),
        enabled("textbox", "New comment"),
      );
    const submit = request.match(
      /^enter and submit "([^"]+)"(?: for "([^"]+)"| without changing permissions)?$/,
    );
    if (
      submit &&
      (!submit[2] || submit[2] === quote) &&
      /^Submit the (?:fragment|initial|reader's) comment$/.test(action)
    ) {
      const text = submit[1],
        result = outcome(expected, { quote, text });
      if (
        (result.includes("reader's") && role !== "reader") ||
        (result.includes("editor's") && role !== "editor")
      )
        return;
      if (
        /^(?:The thread contains (?:(?:the (?:editor|reader)'s comment )?\[text\])(?: attached to \[quote\]| and the page fragment \[quote\] is visibly highlighted as commented)?|The comment \[text\] appears in the thread associated with \[quote\]|The reader's comment \[text\] is created in a thread attached to \[quote\] without requiring elevated permissions)\.$/.test(
          result,
        )
      )
        return open(
          {
            role,
            view: "submitComment",
            item,
            text,
            ...(submit[2] ? { target: quote } : {}),
          },
          body(text),
          visible("link", "Link to this comment"),
        );
      if (
        result === "The thread containing [text] is available for resolution."
      )
        return open(
          { role, view: "submitComment", item, text },
          body(text),
          enabled("button", "Resolve"),
        );
    }
  }
  const page = data.match(
    /^Actor "QA (Editor|Reader)", (?:(?:independent )?(editor|reader) session, )?Wiki page "([^"]+)"; (enter|submit|target) "([^"]+)"(?: in the page-level comment composer)?\.$/,
  );
  if (!page || page[3] !== item) return;
  const actor = page[1] === "Editor" ? "editor" : "reader";
  if (page[2] && page[2] !== actor) return;
  const text = page[5],
    result = outcome(expected, { text, page: item });
  if (
    actor === "editor" &&
    page[4] === "enter" &&
    /^Enter (?:a general page|the parent) comment$/.test(action) &&
    /^The (?:comment |editor's )?composer contains exactly \[text\](?: for page \[page\])?\.$/.test(
      result,
    )
  )
    return open(
      { role: actor, view: "commentDraft", item, text },
      {
        type: "value",
        locator: role("textbox", "Add a page comment"),
        value: text,
      },
    );
  if (
    actor === "editor" &&
    page[4] === "submit" &&
    /^Save the (?:general page )?comment$/.test(action) &&
    /^(?:The saved comment appears in the editor's feed|The feed displays \[text\] with (?:author identity "QA Editor"|a visible time value associated with that comment\. No particular format or timezone is prescribed by the source))\.$/.test(
      result,
    )
  )
    return open(
      { role: actor, view: "submitComment", item, text },
      body(text),
      visible("link", "Link to this comment"),
    );
  if (
    page[4] === "target" &&
    ((actor === "reader" &&
      action === "Reload the page in the reader session" &&
      result ===
        'The author of [text] is visibly "QA Editor", not the viewing account "QA Reader".') ||
      (actor === "editor" &&
        action === "Reload the page" &&
        result ===
          "[text] remains visible with an associated time value; a relative-time representation may update."))
  )
    return open(
      { role: actor, view: "readComment", text, item },
      body(text),
      visible("link", "Link to this comment"),
    );
}
