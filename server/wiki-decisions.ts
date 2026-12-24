import { isDeepStrictEqual } from "node:util";
import { requiredSections } from "./wiki-operations";
import { isolatedBaseline, stepAction } from "./wiki-baseline";
import { starterSetup } from "./wiki-starter";
import { connectionSetup, connectionMapping } from "./wiki-connection";
import { ownCommentSetup, mappedPageComment } from "./wiki-page-comments";
import { validateRecipe, type Recipe } from "./executor-world";
import {
  commentStep,
  publicationStep,
  role,
  visible,
  enabled,
  body,
  heading,
  open,
  type Step,
  type Mapping,
  type Assertion,
} from "./wiki-outcomes";
const editor = "editor" as const;
const space = { role: editor, item: "space" };

// Only recognize literal, isolated setup instructions. The canonical validator
// supplies role and publication prerequisites. No setup is derived from a later step.
export function explicitWikiRecipe(source: Step): Recipe | undefined {
  if (stepAction(source.action) !== "Prepare isolated Wiki fixtures") return;
  const { data } = source;
  const network = connectionSetup(source);
  if (network)
    return validateRecipe(
      JSON.stringify({ tasks: [], pages: [network.page] }),
      source,
    );
  const comment = ownCommentSetup(source);
  if (comment)
    return validateRecipe(
      JSON.stringify({
        tasks: [],
        pages: [
          {
            title: comment.title,
            content: comment.content,
            relation: "none",
            restricted: false,
            task: "",
            section: "",
          },
        ],
      }),
      source,
    );
  if (starterSetup(data))
    return validateRecipe(JSON.stringify({ tasks: [], pages: [] }), source);
  const initial = isolatedBaseline(data);
  if (initial)
    return validateRecipe(
      JSON.stringify({
        tasks: [],
        pages: [
          {
            title: initial.title,
            content: initial.content,
            section: "",
            restricted: false,
            task: "",
            relation: "none",
          },
        ],
      }),
      source,
    );
  const page = data.match(
    /^Page "([^"]+)" with body "([^"]+)"(?:, unpublished\b| at its first publication\.| and (?:no comments\.|editor and reader:))/,
  );
  if (
    !page &&
    !/^Empty Atlas space; actor: test account qa-editor with editor permission and the source's author role\./.test(
      data,
    )
  )
    return;
  if (
    /\b(?:do not create|without creating|restricted|private|offline|additional page|second page|migrated|seeded comment)\b/i.test(
      data,
    ) ||
    (data.match(/\bpage "[^"]+" with body/gi)?.length ?? 0) > 1
  )
    return;
  return validateRecipe(
    JSON.stringify({
      tasks: [],
      pages: page
        ? [
            {
              title: page[1],
              content: page[2],
              section: "",
              restricted: false,
              task: "",
              relation: "none",
            },
          ]
        : [],
    }),
    source,
  );
}

// Remove only the known instruction for handling missing prerequisites.
// Every remaining clause needs an exact match to an observed setup invariant.
function setupChecks(
  { data, expected }: Step,
  recipe: Recipe,
  spaceName: string,
): Assertion[] | undefined {
  if (/[\[\]]/.test(expected)) return;
  const result = expected
    .replace(
      / Missing (?:(?:verified reader permissions or other )?environment |isolation, accounts, permissions, QA-only membership verification, or cleanup )?(?:prerequisites|fixtures or account access|access, fixtures or automatic cleanup) (?:produce a Blocked result|are recorded as Blocked|blocks? the case)\.$/,
      "",
    )
    .replace(
      / (?:If isolation, accounts, permissions, cleanup or QA-only membership verification is unavailable, record Blocked|An unavailable template-enabled test environment blocks the case)\.$/,
      "",
    );
  if (!recipe.pages.length) {
    if (
      recipe.starterProject &&
      /^Session A identifies QA-ADMIN and the owned Atlas space\. The visible section tree is empty\.(?: If the isolated environment or automatic cleanup is unavailable, record Blocked\.)?$/.test(
        result,
      )
    )
      return [
        heading(spaceName),
        body("No pages yet."),
        enabled("button", "Space actions"),
      ];
    const planned = data.match(
      /\. Planned (?:replacement )?title: ([^.]+)\./,
    )?.[1];
    if (
      /^(?:An (?:empty )?isolated (?:Atlas )?space|The isolated Wiki environment) is accessible(?: to qa-editor)?\.$/.test(
        result,
      ) ||
      (planned &&
        result === "The isolated space contains no page named " + planned + ".")
    )
      return [
        heading(spaceName),
        visible("button", "Create page"),
        enabled("button", "Create page"),
      ];
    return;
  }
  const { title, content } = recipe.pages[0];
  if (recipe.initialComment && content)
    return [
      heading(title),
      body(content),
      body(recipe.initialComment.text),
      visible("link", "Link to this comment"),
    ];
  if (recipe.baseline && content) {
    if (
      recipe.baseline.startAtSpace &&
      /^The exact page fixture and test identity are available\.(?: Missing isolated Wiki access or permissions produces Blocked\.)?$/.test(
        result,
      )
    )
      return [heading(spaceName), visible("link", title)];
    if (
      !recipe.baseline.startAtSpace &&
      result ===
        'The visible baseline is title "' +
          title +
          '" and body "' +
          content +
          '", and the authenticated actor is qa-editor. Missing isolated access or editing capability produces Blocked.'
    )
      return [heading(title), body(content), enabled("button", "Edit")];
    return;
  }
  if (
    recipe.initialVersions?.draft &&
    /^(?:The unpublished (?:fixture|page) is available(?: to QA Editor A)?\.(?: The accounts have distinct identities\.)?|The editor can access the unpublished page\. No publication has been performed during setup\.)$/.test(
      result,
    )
  )
    return [visible("button", "Update"), enabled("button", "Update")];
  const versions = recipe.initialVersions?.versions;
  if (
    versions &&
    (/^(?:The three versions (?:are available as independent test preconditions|exist with exactly the stated bodies)|Three identifiable original versions and their metadata are available for comparison)\.$/.test(
      result,
    ) ||
      result ===
        'The current body is "' +
          versions[2] +
          '" and the first version contains "' +
          versions[0] +
          '".')
  )
    return [heading(title), ...versions[2].split("\\n").map(body)];
  if (recipe.initialVersions || !content || !recipe.noComments) return;
  const normalized = result
    .replaceAll('"' + title + '"', "[page]")
    .replaceAll('"' + content + '"', "[body]");
  const [access, initial, ...extra] = normalized.split(". ");
  if (extra.length || !initial) return;
  const recognizedAccess = [
    /^Both (?:independent )?(?:sessions|accounts|(?:project )?participants) can (?:open|view) \[page\](?: in Wiki)?(?: with (?:the|their) assigned permissions| and their displayed identities are distinguishable| without sharing a session)?$/,
    /^Session B opens \[page\] as "qa-reader" with reader permissions$/,
    /^The PO and QA actors can use separate sessions concurrently$/,
    /^The page is available in the Wiki UI$/,
    /^The editor can open the page and compose a comment$/,
  ];
  if (
    recognizedAccess.some((v) => v.test(access)) &&
    /^(?:(?:Its|The(?: page)?) body is exactly \[body\]|No comment (?:exists|has been submitted)|No reply has been created)\.$/.test(
      initial,
    )
  )
    return [
      heading(title),
      body(content),
      visible("button", "Comments"),
      enabled("button", "Comments"),
    ];
}

function baselineStep(
  steps: Step[],
  index: number,
  recipe: Recipe,
): Mapping | undefined {
  const { action: raw, data, expected } = steps[index];
  const action = stepAction(raw),
    { alias, startAtSpace } = recipe.baseline!;
  const { title: item, content } = recipe.pages[0];
  const page = 'Page "' + item + '"';
  if (startAtSpace) {
    if (
      index === 1 &&
      action === "Open the target page from the space view." &&
      data === "Actor qa-editor; space " + alias + "; " + page + "." &&
      expected.replace(
        " This confirms isolated opening behavior only, not first-working-day adoption.",
        "",
      ) ===
        'The page view visibly displays title "' +
          item +
          '" and body "' +
          content +
          '" for qa-editor.'
    )
      return open(
        { role: editor, view: "openFromSpace", item },
        heading(item),
        body(content!),
      );
    return;
  }
  const edit = steps[1].data.match(
    /^Actor qa-editor; ([A-Z0-9-]+); Page "([^"]+)"; replace "([^"]+)" with "([^"]+)"\.$/,
  );
  if (
    !edit ||
    edit[1] !== alias ||
    edit[2] !== item ||
    edit[3] !== content ||
    edit[4] === content
  )
    return;
  const text = edit[4];
  if (
    index === 1 &&
    action ===
      "Replace the page body through the available editing interface." &&
    expected ===
      'The editing view contains exactly "' + text + '" as the proposed body.'
  )
    return open(
      { role: editor, view: "draft", item, text },
      enabled("button", "Update"),
    );
  if (
    index === 2 &&
    action === "Save the edited page through the available save workflow." &&
    data === "Actor qa-editor; " + page + '; new body "' + text + '".' &&
    expected ===
      'The saved page view displays the new body and retains title "' +
        item +
        '".'
  )
    return open(
      { role: editor, view: "publish", item, text },
      heading(item),
      body(text),
    );
  if (
    index === 3 &&
    action === "Reload the saved page." &&
    data === "Actor qa-editor; " + alias + "; " + page + "." &&
    expected.replace(
      " This establishes isolated edit persistence only.",
      "",
    ) ===
      'The page still displays "' + text + '" after reload.'
  )
    return open(
      { role: editor, view: "wiki", item },
      heading(item),
      body(text),
    );
}

// Atlas exposes the short choice plus its description as the option's
// accessible name. Compare the complete name for each required choice.
const options = new Map([
  ["Blank page", "Start with an empty page"],
  ["Feature spec", "Problem, goals, user stories, requirements and rollout"],
  ["Meeting notes", "Agenda, discussion and action items"],
  [
    "Sprint retrospective",
    "Overview, goals, what went well, what to improve, actions",
  ],
  ["Sprint report", "Goals, delivered and carried-over work, metrics"],
  ["Test plan", "Scope, approach, test cases, environments and exit criteria"],
  ["Release notes", "Highlights, new features, fixes and known issues"],
]);
const option = (name: string) => name + " — " + options.get(name);
const optionChecks = (name: string) => [
  visible("option", option(name)),
  enabled("option", option(name)),
];
const title = role("textbox", "Title");
function templateStep({ action, data, expected }: Step): Mapping | undefined {
  const count = expected.match(
    /^Each of the (six|[1-7]) named templates is available as a selectable choice\.(?: The source does not require a particular order or prohibit additional templates\.)?$/,
  )?.[1];
  if (
    action ===
      "As qa-editor, open the template choices in the Wiki page-creation flow." &&
    count
  ) {
    const names = data
      .match(/^Required Dev names: ([\w ;]+)\.$/)?.[1]
      .split("; ");
    if (
      names?.length === (count === "six" ? 6 : Number(count)) &&
      new Set(names).size === names.length &&
      names.every((v) => options.has(v))
    )
      return open(
        { ...space, view: "templates" },
        ...names.flatMap(optionChecks),
      );
  }
  if (
    action === "As qa-editor, open page creation in the Wiki UI." &&
    /^Space: isolated Atlas space(?:; user-entered title: none)?\.$/.test(
      data,
    ) &&
    [
      "The creation flow exposes the template choices.",
      "The creation flow offers Blank page and template choices.",
      "The page-creation flow is available without user-entered title text.",
    ].includes(expected)
  )
    return open(
      { ...space, view: "templates" },
      visible("listbox", "Template"),
      ...optionChecks("Blank page"),
      ...optionChecks("Sprint retrospective"),
    );
  const selected = data.match(
    /^(?:Choice|Template): ([\w ]+)(?:; user-entered title: none)?\.$/,
  )?.[1];
  if (
    selected &&
    options.has(selected) &&
    [
      `As qa-editor, select ${selected}.`,
      `As qa-editor, select ${selected} in the Wiki page-creation flow.`,
    ].includes(action) &&
    (selected === "Blank page"
      ? expected ===
        "The creation flow accepts Blank page as the current choice and presents the corresponding blank-page creation state."
      : [
          `The creation flow accepts ${selected} as the current template choice.`,
          "A proposed title is displayed and available for editing.",
          "The creation flow displays a nonempty proposed page title for the selected template before qa-editor enters a title. The source supplies no exact title format, so no literal title, date pattern or numbering rule is asserted.",
        ].includes(expected))
  )
    return open(
      { ...space, view: "chooseTemplate", text: selected },
      enabled("textbox", "Title"),
      {
        type: "value",
        locator: role("combobox", "Template"),
        value: option(selected),
      },
    );
  const replacement = data.match(
    /^View: Wiki page creation; target: proposed page title; replacement: ([\w -]+)\.$/,
  )?.[1];
  if (
    replacement &&
    action === "As qa-editor, replace the proposed title." &&
    expected === "The title field displays exactly " + replacement + "."
  )
    return {
      instruction: {
        action: { type: "fill", locator: title, value: replacement },
      },
      assertions: [{ type: "value", locator: title, value: replacement }],
    };
  const creation = data.match(
    /^(?:Template|Choice): ([\w ]+); title: ([\w -]+)(?:; body: empty)?\.$/,
  );
  if (creation && options.has(creation[1])) {
    const [, text, item] = creation;
    const create = { role: editor, view: "createPage" as const, item, text };
    if (
      action === "As qa-editor, complete page creation through the Wiki UI." &&
      expected ===
        "The resulting page displays exactly " + item + " as its title."
    )
      return open(create, heading(item));
    if (
      text === "Blank page" &&
      action === "As qa-editor, create a Blank page through the Wiki UI." &&
      expected ===
        "The created page is titled " +
          item +
          ". Its document body contains no template-generated headings, tables or document content."
    )
      return open(create, heading(item), {
        type: "text",
        locator: role("textbox", ""),
        value: "",
      });
    if (
      action ===
        "As qa-editor, create a page from " + text + " through the Wiki UI." &&
      requiredSections(expected, item)
    )
      return open(create, heading(item));
  }
  const item = data.match(/^Target: the same created ([\w -]+) page\.$/)?.[1];
  if (
    item &&
    action === "As qa-editor, reload the created page." &&
    expected ===
      "The same page reopens with the title " +
        item +
        "; the edited title has been retained."
  )
    return open({ role: editor, view: "wiki", item }, heading(item));
}

// Source-bound mappings may propose browser instructions, never a verdict.
// Reject any extra action, expectation, previous operation or unexpected input.
export function wikiInstruction(
  steps: Step[],
  index: number,
  spaceName: string,
  events: unknown[],
) {
  const recipe = explicitWikiRecipe(steps[0]);
  if (!recipe) return;
  const source = steps[index];
  let mapping: Mapping | undefined;
  if (recipe.connection)
    mapping = connectionMapping(connectionSetup(steps[0])!, source, index);
  else if (index === 0) {
    const assertions = setupChecks(source, recipe, spaceName);
    if (assertions) mapping = { assertions };
  } else if (recipe.baseline) mapping = baselineStep(steps, index, recipe);
  else if (!recipe.pages.length) mapping = templateStep(source);
  else
    mapping =
      publicationStep(source, recipe) ??
      mappedPageComment(source, recipe) ??
      commentStep(source, recipe);
  if (!mapping) return;
  const { instruction, assertions } = mapping;
  if (instruction && !events.length) return instruction;
  const required = instruction
    ? [
        "open" in instruction
          ? { kind: "open", operation: instruction.open }
          : { kind: "action", index: 0, action: instruction.action },
      ]
    : [];
  if (isDeepStrictEqual(events, required))
    return { expected: source.expected, assertions };
}
