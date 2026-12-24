import { test } from "node:test";
import assert from "node:assert/strict";
import { explicitWikiRecipe, wikiInstruction } from "../server/wiki-decisions";
import { requiredSections } from "../server/wiki-operations";
import { permittedOperation, validateRecipe } from "../server/executor-world";
import { parseDecision } from "../server/live-browser";
import { atlasOrigin } from "../server/atlas-fixtures";
import { historicalVersion, publicationNumber } from "../server/wiki-versions";

const setup = {
  action: "Prepare isolated Wiki fixtures",
  data: "Empty Atlas space; actor: test account qa-editor with editor permission and the source's author role.",
  expected: "An isolated space is accessible.",
};
const page = {
  ...setup,
  data: 'Page "Different title" with body "Initial paragraph" and no comments. Independent editor and reader.',
  expected:
    'Both sessions can open "Different title". The body is exactly "Initial paragraph".',
};
const draft = {
  ...setup,
  data: 'Page "Different title" with body "Initial paragraph", unpublished.',
  expected: "The unpublished fixture is available.",
};
type Step = typeof setup;
function checked(initial: Step, source: Step) {
  const decide = (events: unknown[], s = source) =>
    wikiInstruction([initial, s], 1, "Owned", events);
  const step = decide([]);
  assert.ok(step && "open" in step, source.action);
  const op = step.open;
  assert.deepEqual(
    parseDecision(JSON.stringify(step), source, atlasOrigin),
    step,
  );
  assert.ok(permittedOperation(op, source, []));
  const expected = [{ kind: "open", operation: op }];
  const complete = decide(expected);
  assert.ok(
    complete && "assertions" in complete && complete.assertions.length > 0,
  );
  assert.equal(complete.expected, source.expected);
  assert.deepEqual(
    parseDecision(JSON.stringify(complete), source, atlasOrigin),
    complete,
  );
  assert.equal(
    decide([{ kind: "open", operation: { ...op, item: "other" } }]),
    undefined,
  );
  assert.equal(decide(expected.concat(expected)), undefined);
  assert.equal(
    decide([], {
      ...source,
      expected: source.expected + " Also require a separate approval.",
    }),
    undefined,
  );
  assert.equal(
    decide([], { ...source, action: "Do not " + source.action }),
    undefined,
  );
  return { op, checks: complete.assertions };
}
test("explicit Wiki prerequisites remain source-bound and reject unsupported access or extra outcomes", () => {
  for (const first of [setup, page, draft]) {
    const config = explicitWikiRecipe(first);
    assert.deepEqual(validateRecipe(JSON.stringify(config), first), config);
    const instruction = wikiInstruction([first], 0, "Owned", []);
    assert.ok(instruction && "assertions" in instruction);
    assert.equal(
      wikiInstruction(
        [{ ...first, expected: first.expected + " Also check billing." }],
        0,
        "Owned",
        [],
      ),
      undefined,
    );
  }
  assert.equal(explicitWikiRecipe(page)?.noComments, true);
  assert.throws(() =>
    validateRecipe(
      JSON.stringify({ ...explicitWikiRecipe(draft), noComments: true }),
      draft,
    ),
  );
  for (const tail of [
    " Do not create a space.",
    " Require offline control.",
    " A second page is required.",
    ' Page "Other" with body "Else".',
  ]) {
    assert.equal(
      explicitWikiRecipe({ ...page, data: page.data + tail }),
      undefined,
    );
  }
});
test("each named template needs its own enabled and visible check, and the selected template checks a form value", () => {
  const result = checked(setup, {
    action:
      "As qa-editor, open the template choices in the Wiki page-creation flow.",
    data: "Required Dev names: Meeting notes; Feature spec.",
    expected:
      "Each of the 2 named templates is available as a selectable choice.",
  });
  assert.deepEqual(
    result.checks.map((c) => c.type),
    ["visible", "enabled", "visible", "enabled"],
  );
  const choice = checked(setup, {
    action: "As qa-editor, select Test plan.",
    data: "Template: Test plan.",
    expected:
      "The creation flow accepts Test plan as the current template choice.",
  });
  assert.equal(choice.op.text, "Test plan");
  assert.equal(choice.checks[1].type, "value");
  const expected =
    "The created page is titled Plan and contains 2 identifiable sections: Scope, and Cases. Each is represented by a heading and section.";
  assert.deepEqual(requiredSections(expected, "Plan"), ["Scope", "Cases"]);
  for (const invalid of [
    expected.replace("2 identifiable", "3 identifiable"),
    expected.replace("Cases", "Scope"),
    expected + " And emails all readers.",
  ])
    assert.equal(requiredSections(invalid, "Plan"), undefined);
});
test("the active actor, page and literal message determine comment drafts, submissions and reloads", () => {
  const select = {
    action: "Select the target text",
    data: 'Actor "qa-reader", session B, Wiki page "Different title": select exactly "Initial paragraph".',
    expected: 'The Comment action is available for "Initial paragraph".',
  };
  assert.equal(checked(page, select).op.role, "reader");
  assert.equal(
    wikiInstruction(
      [
        page,
        { ...select, data: select.data.replace("session B", "session A") },
      ],
      1,
      "Owned",
      [],
    ),
    undefined,
  );
  assert.equal(
    checked(page, {
      action: "Activate Comment",
      data: 'Actor "qa-reader", session B, Wiki page "Different title": activate Comment for "Initial paragraph".',
      expected: 'A comment entry interface opens for "Initial paragraph".',
    }).op.view,
    "activateComment",
  );
  assert.equal(
    checked(page, {
      action: "Submit the fragment comment",
      data: 'Actor "qa-reader", session B, Wiki page "Different title": enter and submit "Why?" for "Initial paragraph".',
      expected: 'The thread contains "Why?" attached to "Initial paragraph".',
    }).op.target,
    "Initial paragraph",
  );
  const enter = {
    action: "Enter a general page comment",
    data: 'Actor "QA Editor", Wiki page "Different title"; enter "Review me".',
    expected: 'The comment composer contains exactly "Review me".',
  };
  assert.equal(checked(page, enter).op.view, "commentDraft");
  const save = {
    action: "Save the comment",
    data: enter.data.replace("enter", "submit"),
    expected: 'The feed displays "Review me" with author identity "QA Editor".',
  };
  assert.equal(checked(page, save).op.view, "submitComment");
  assert.equal(
    wikiInstruction(
      [
        page,
        {
          ...save,
          expected: '"Review me" is saved beneath "Different title".',
        },
      ],
      1,
      "Owned",
      [],
    ),
    undefined,
  );
  const read = {
    action: "Reload the page in the reader session",
    data: 'Actor "QA Reader", independent reader session, Wiki page "Different title"; target "Review me".',
    expected:
      'The author of "Review me" is visibly "QA Editor", not the viewing account "QA Reader".',
  };
  assert.equal(checked(page, read).op.view, "readComment");
});
test("publication ordinals, history and read-only versions use the exact supplied bodies", () => {
  const publish = {
    action: "Publish the page through the Wiki UI as QA Editor A",
    data: 'Editor view; Page "Different title"; body "Initial paragraph".',
    expected:
      'Publication succeeds and creates exactly one version containing "Initial paragraph".',
  };
  assert.equal(checked(draft, publish).op.view, "publish");
  assert.equal(publicationNumber(publish.expected), 1);
  assert.equal(publicationNumber("The history contains three versions."), 3);
  assert.equal(
    checked(draft, {
      action: "Replace the draft body through the Wiki UI as QA Editor A",
      data: 'Editor view; Page "Different title"; replace "Initial paragraph" with "Revision".',
      expected: 'The draft body is "Revision".',
    }).op.text,
    "Revision",
  );
  const history = {
    ...setup,
    data: 'Page "Different title" with body "Initial paragraph" at its first publication. Existing isolated history prepared through the Wiki UI: first "Initial paragraph", second "Revision", third/current "Current".',
    expected: "The three versions exist with exactly the stated bodies.",
  };
  const read = {
    action: "Open the second version through the Wiki UI as QA Editor A",
    data: 'Page "Different title"; history view; second version with body "Revision".',
    expected:
      'The historical body is exactly "Revision" and is displayed in read-only mode.',
  };
  assert.equal(checked(history, read).op.text, "Revision");
  assert.equal(historicalVersion(read.action), 2);
  assert.equal(
    wikiInstruction(
      [
        history,
        { ...read, expected: read.expected.replace("Revision", "Unrelated") },
      ],
      1,
      "Owned",
      [],
    ),
    undefined,
  );
});

test("numbered baseline steps isolate the seeding session and open only the declared space link", () => {
  const first = {
    action: "1. Prepare isolated Wiki fixtures",
    data: 'Actor: test team editor qa-editor with read/edit permission. Owned disposable Ap Wiki space QA-LAB-OPEN contains Page "Sample project", body "Fresh text". The browser is authenticated as qa-editor and shows the space view; the target page has not been opened. Automatic cleanup is configured.',
    expected: "The exact page fixture and test identity are available.",
  };
  const recipe = explicitWikiRecipe(first);
  assert.deepEqual(recipe?.baseline, {
    alias: "QA-LAB-OPEN",
    startAtSpace: true,
  });
  assert.deepEqual(validateRecipe(JSON.stringify(recipe), first), recipe);
  assert.throws(() =>
    validateRecipe(
      JSON.stringify({
        ...recipe,
        baseline: { alias: "QA-OTHER", startAtSpace: true },
      }),
      first,
    ),
  );
  assert.throws(() =>
    validateRecipe(JSON.stringify({ ...recipe, pages: [] }), first),
  );
  assert.throws(() =>
    validateRecipe(JSON.stringify(recipe), {
      ...first,
      data: "Actor: test migration operator; source snapshot; separate destination.",
    }),
  );
  const open = {
    action: "2. Open the target page from the space view.",
    data: 'Actor qa-editor; space QA-LAB-OPEN; Page "Sample project".',
    expected:
      'The page view visibly displays title "Sample project" and body "Fresh text" for qa-editor.',
  };
  assert.equal(checked(first, open).op.view, "openFromSpace");
  assert.equal(
    wikiInstruction(
      [first, { ...open, data: open.data.replace("LAB", "OTHER") }],
      1,
      "Owned",
      [],
    ),
    undefined,
  );
  const edit = {
    ...first,
    data: first.data.replace(
      "The browser is authenticated as qa-editor and shows the space view; the target page has not been opened",
      "The browser shows that page as qa-editor; no edit has been made",
    ),
  };
  assert.equal(explicitWikiRecipe(edit)?.baseline?.startAtSpace, false);
  const replace = {
    action: "2. Replace the page body through the available editing interface.",
    data: 'Actor qa-editor; QA-LAB-OPEN; Page "Sample project"; replace "Fresh text" with "Revised".',
    expected:
      'The editing view contains exactly "Revised" as the proposed body.',
  };
  assert.equal(checked(edit, replace).op.text, "Revised");
  assert.equal(wikiInstruction([edit, open], 1, "Owned", []), undefined);
  assert.equal(wikiInstruction([first, replace], 1, "Owned", []), undefined);
});

test("only an explicit empty starter fixture may request a linked temporary Flow project", () => {
  const first = {
    ...setup,
    data: 'Empty Atlas space. Owned test project "Example"; space "Atlas". Independent test accounts: "QA-ADMIN", administrator with editing permission, in session A; "QA-READER", reader, in session B. No imports, demonstration pages or starter sections. Automatic cleanup enabled; no real notification recipients.',
    expected:
      "Session A identifies QA-ADMIN and the owned Atlas space. The visible section tree is empty.",
  };
  const recipe = explicitWikiRecipe(first);
  assert.equal(recipe?.starterProject, true);
  assert.deepEqual(validateRecipe(JSON.stringify(recipe), first), recipe);
  assert.throws(() => validateRecipe(JSON.stringify(recipe), setup));
  assert.equal(
    explicitWikiRecipe({
      ...first,
      data: first.data.replace("administrator", "viewer"),
    }),
    undefined,
  );
  const steps = wikiInstruction([first], 0, "Owned", []);
  assert.ok(
    steps &&
      "assertions" in steps &&
      steps.assertions.some(
        (v) => "locator" in v && v.locator.value === "No pages yet.",
      ),
  );
});
