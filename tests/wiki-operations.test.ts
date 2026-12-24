import { test } from "node:test";
import assert from "node:assert/strict";
import { AtlasApi, AtlasFixtures, encodeField } from "../server/atlas-fixtures";
import {
  validateRecipe,
  operation,
  setupRequested,
  permittedOperation,
  requiresTwoEditors,
} from "../server/executor-world";
import { parseDecision, livePrompt } from "../server/live-browser";
import { planSchema, validatePlan } from "../server/execution-plan";
const setup = {
  action: "Prepare isolated Wiki fixtures",
  data: 'Page "Sample" with body "Body", editor and reader',
  expected: "A clean, owned page.",
};
const page = {
  title: "Sample",
  content: "Body",
  task: "",
  restricted: false,
  relation: "none",
  section: "",
};
const wiki = { tasks: [], pages: [page] };
function parse(data: string, config: unknown = wiki) {
  return validateRecipe(JSON.stringify(config), { ...setup, data });
}
test("Wiki-only setup honors isolation, literal data, access and canonical replay", () => {
  assert.ok(setupRequested(setup));
  assert.deepEqual(parse(setup.data), wiki);
  assert.throws(() => parse(setup.data, { ...wiki, secondEditor: true }));
  assert.throws(() =>
    parse(setup.data, { ...wiki, pages: [{ ...page, task: "T" }] }),
  );
  assert.throws(() =>
    parse(setup.data, { ...wiki, pages: [{ ...page, content: "Other" }] }),
  );
  assert.throws(() => parse("Empty Atlas space with Sample and Body", wiki));
  assert.throws(() => parse(setup.data, { tasks: [], pages: [] }));
  assert.throws(() =>
    validateRecipe(JSON.stringify(wiki), {
      ...setup,
      action: "Inspect an existing Wiki page",
    }),
  );
  const empty = { tasks: [], pages: [] };
  assert.deepEqual(parse("Empty Atlas space", empty), empty);
  for (const roles of [
    "Two independent editors",
    '"Editor A" and "Editor B" have editor permissions',
    "Both participants can edit",
  ]) {
    const data = setup.data + ". " + roles;
    const current = parse(data);
    assert.equal(current.secondEditor, true);
    assert.deepEqual(parse(data, current), current);
  }
  assert.equal(
    requiresTwoEditors(
      "The reader cannot edit. Editor A and Editor B are not available.",
    ),
    false,
  );
  assert.throws(() =>
    parse(setup.data, { ...wiki, initialVersions: { draft: true } }),
  );
  const draft = parse(setup.data + ", unpublished");
  assert.deepEqual(draft.initialVersions, { draft: true });
  const history =
    setup.data +
    '. Existing isolated history prepared through the UI: first version "Body", second version "Next", third/current version "Last".';
  const setupHistory = parse(history);
  assert.deepEqual(setupHistory.initialVersions?.versions, [
    "Body",
    "Next",
    "Last",
  ]);
  assert.deepEqual(parse(history, setupHistory), setupHistory);
  assert.throws(() =>
    parse(history.replace('first version "Body"', 'first version "Other"')),
  );
});
test("replay accepts only declared task titles and exact generated sections", () => {
  const source = {
    ...setup,
    action: "Prepare isolated Flow and Wiki fixtures",
    data: 'Task T with exact title "Fixture"; page "Sample" with "Body". Use identifiable page titles and section labels.',
  };
  const restore = (r: unknown) => validateRecipe(JSON.stringify(r), source);
  const recipe = restore({ tasks: ["T"], pages: [{ ...page, task: "T" }] });
  assert.deepEqual(recipe.taskTitles, { T: "Fixture" });
  assert.equal(recipe.pages[0].section, "QA section 1 for Sample");
  assert.deepEqual(restore(recipe), recipe);
  assert.throws(() => restore({ ...recipe, taskTitles: { T: "Other" } }));
  assert.throws(() =>
    restore({
      ...recipe,
      pages: [{ ...recipe.pages[0], section: "QA section 2 for Sample" }],
    }),
  );
});
test("Wiki operations bind source actions, actor, literals and duplicate writes before execution", () => {
  const fixture = { role: "editor", item: "Sample", text: "Body" };
  for (const [view, action, overrides] of [
    ["createPage", "Create a page from a template", {}],
    ["chooseTemplate", "Choose template Body", { item: "space" }],
    ["publish", "Publish the page", {}],
    ["draft", "Replace the draft body", {}],
    ["restore", "Restore the first version", {}],
    ["comment", "Add a page comment", {}],
    ["fragment", "Submit a fragment comment", { target: "Phrase" }],
    ["reply", "Reply to a comment", { target: "Phrase" }],
    ["commentDraft", "Enter a general comment", {}],
    ["submitComment", "Save the comment", {}],
    ["selectText", "Select the text", {}],
    ["coedit", "Insert text simultaneously", { peerText: "Phrase" }],
  ] as const) {
    const op = operation.parse({ ...fixture, view, ...overrides });
    const source = {
      ...setup,
      action,
      data: 'Actor "QA Editor", Sample, Body, Phrase',
    };
    assert.ok(permittedOperation(op, source, []), view);
    assert.ok(!permittedOperation(op, source, [op]), view);
    assert.ok(
      !permittedOperation(op, { ...source, action: "Inspect page" }, []),
      view,
    );
    assert.ok(
      !permittedOperation({ ...op, text: "outside" }, source, []),
      view,
    );
    assert.ok(!permittedOperation({ ...op, role: "reader" }, source, []), view);
  }
  const op = operation.parse({ ...fixture, view: "comment" });
  const step = { ...setup, action: "Add a page comment" };
  assert.ok(
    !permittedOperation(
      op,
      { ...step, action: "Do not add a page comment" },
      [],
    ),
  );
  assert.ok(!permittedOperation(op, step, [{ ...op, view: "submitComment" }]));
  assert.throws(() => operation.parse({ ...op, text: "@someone" }));
  assert.ok(!permittedOperation({ ...op, view: "coedit" }, step, []));
});
test("panel text scope survives canonical replay but cannot be invented by a live turn or reviewed plan", () => {
  const locator = { by: "text", value: "Result", scope: "issue-panel" };
  const decision = {
    expected: setup.expected,
    assertions: [{ type: "visible", locator }],
  };
  const plan = {
    steps: [
      { ...decision, step: 1, dependsOn: [], actions: [], blockedReason: "" },
    ],
  };
  const raw = planSchema.parse(plan);
  assert.deepEqual(raw, plan);
  assert.throws(() => validatePlan(plan, [setup], "https://example.test"));
  assert.throws(() =>
    parseDecision(JSON.stringify(decision), setup, "https://example.test"),
  );
  locator.by = "testId";
  assert.throws(() => planSchema.parse(plan));
  assert.match(
    livePrompt("Wiki", [setup], raw.steps[0], "/", []),
    /submitComment/,
  );
});
test("standalone Atlas verifies emptiness, actor roles, publication and dynamic page ownership", async () => {
  const editor = new AtlasApi(
    "editor",
    "not-a-credential",
    "first@example.test",
  );
  const reader = new AtlasApi(
    "viewer",
    "not-a-credential",
    "second@example.test",
  );
  assert.ok(!JSON.stringify(editor).includes("example.test"));
  const records = new Map<string, any>();
  const saved: unknown[] = [];
  const atlas = new AtlasFixtures(editor, reader, async () => {
    saved.push(JSON.stringify(atlas.spaces));
  });
  editor.create = async (kind, id, fields) => {
    records.set(kind + "/" + id, fields);
  };
  editor.read = async (kind, id) => ({
    status: 200,
    data: { fields: encodeField(records.get(kind + "/" + id)).mapValue.fields },
  });
  reader.read = async () => ({ status: 200, data: {} });
  editor.pageIds = async () => [];
  const signal = new AbortController().signal;
  await atlas.prepare([], signal, { emptySpace: true, secondEditor: true });
  const space = atlas.spaces[0];
  assert.equal(space.secondRole, "editor");
  assert.ok(atlas.matchesAuthor("editor", "FIRST@example.test"));
  assert.ok(!atlas.matchesAuthor("reader", "first@example.test"));
  const created = {
    spaceId: space.id,
    createdBy: "editor",
    title: "Sample",
    archived: false,
    bodyVersion: 1,
  };
  records.set("pages/new", { ...created, spaceId: "foreign" });
  await assert.rejects(
    atlas.registerCreatedPage("new", "Sample"),
    /does not belong/,
  );
  assert.equal(space.pages.length, 0);
  records.set("pages/new", created);
  await atlas.registerCreatedPage("new", "Sample");
  assert.equal(await atlas.publishedVersion("new"), 1);
  assert.equal(space.pages.length, 1);
  await assert.rejects(atlas.registerCreatedPage("new", "Sample"), /duplicate/);
  await assert.rejects(atlas.publishedVersion("other"), /Unknown/);
  assert.ok(saved.length >= 2);
  const dirty = new AtlasFixtures(editor, reader, async () => {});
  editor.pageIds = async () => ["existing"];
  await assert.rejects(
    dirty.prepare([], signal, { emptySpace: true }),
    /already contains/,
  );
});

test("only an explicitly prepared published mention binds the named page and alias", () => {
  const initial = {
    ...wiki,
    tasks: ["T"],
    pages: [{ ...page, task: "T", relation: "mention" }],
  };
  const setupFor = (sentence: string, config: unknown = initial) =>
    validateRecipe(JSON.stringify(config), {
      action: "Prepare isolated Flow and Wiki fixtures",
      data:
        'Create task alias T, title "QA target", and read its key. ' + sentence,
      expected: "A known initial relationship",
    });
  for (const spec of [
    "one published mention of T",
    "one existing published mention of T",
    "a published mention of T",
  ]) {
    const sentence =
      'Create Wiki page "Sample" with base body "Body" plus ' + spec + ".";
    const parsed = setupFor(sentence);
    assert.deepEqual(parsed.taskTitles, { T: "QA target" });
    assert.equal(parsed.pages[0].relation, "mention");
    assert.deepEqual(setupFor(sentence, parsed), parsed);
  }
  for (const sentence of [
    'Create Wiki page "Sample" with body "Body".',
    'Create Wiki page "Sample" with body "Body" without a published mention of T.',
    'Create Wiki page "Sample" with body "Body". Later add one published mention of T.',
    'Create Wiki page "Sample" with body "Body". Do not create Wiki page "Sample" with one published mention of T.',
    'Create Wiki page "Sample" with body "Body". Create Wiki page "Other" with one published mention of T.',
  ])
    assert.throws(() => setupFor(sentence));
  assert.throws(() =>
    setupFor(
      'Create Wiki page "Sample" with body "Body" plus one published mention of T-OTHER.',
      { ...initial, tasks: ["T", "T-OTHER"] },
    ),
  );
});
