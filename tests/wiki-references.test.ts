import { test } from "node:test";
import assert from "node:assert/strict";
import {
  referenceSetup,
  referenceTurn,
  referenceInput,
} from "../server/wiki-references";
import {
  validateRecipe,
  permittedOperation,
  operation,
} from "../server/executor-world";
import { AtlasApi } from "../server/atlas-fixtures";

const setup = {
  action: "Prepare isolated Flow and Wiki fixtures",
  data: 'Actors: test editor authorized to edit and publish owned pages; test reader authorized to read the owned pages and tasks. Create task alias T, title "Sample task"; resolve T to its actual created task key. Create Wiki page "Case notes" with body "Original text", initially published without task relationships. Record its page ID. Use an isolated namespace and automatic cleanup. Prerequisite: read-only access to stored relationship records; otherwise Blocked.',
  expected:
    'The editor and reader can access the fixtures. T resolves to one owned task key, "Case notes" has a recorded page ID, and no stored relationship exists between them.',
};
const insert = {
  action:
    'As editor, insert a task mention for T on Wiki page "Case notes" and publish',
  data: 'Page: "Case notes", recorded page ID. Preserve "Original text" and insert a task mention targeting the actual key resolved from T, title "Sample task".',
  expected:
    "Publication completes and the published page contains a mention targeting T’s actual task key.",
};
const index = {
  action: "Read the persisted relationship index through a fresh read",
  data: 'Read-only queries: tasks for the recorded "Case notes" page ID; pages for T’s actual task key. Inspect the stored page–task pair independently of rendered Wiki or Flow views.',
  expected:
    'Exactly one stored pair connects the recorded page ID to T’s actual key. Tasks for "Case notes" has key set [T.actualKey]; pages for T has page-ID set [Case notes.pageId].',
};
test("Single-task setup resolves an exact title and body, distinguishing a required initial relationship from a later insertion", () => {
  const raw = referenceSetup(setup);
  const recipe = validateRecipe(JSON.stringify(raw), setup);
  assert.deepEqual(recipe.taskTitles, { T: "Sample task" });
  assert.equal(recipe.pages[0].relation, "none");
  const linked = {
    ...setup,
    data: setup.data.replace(
      ", initially published without task relationships",
      " plus one published mention of T",
    ),
  };
  assert.equal(
    validateRecipe(JSON.stringify(referenceSetup(linked)), linked).pages[0]
      .relation,
    "mention",
  );
  for (const extra of [
    " No permission for reader.",
    ' Create Wiki page "New" with body "Other".',
    " Also T-OTHER.",
    " Do not create the task.",
    " Import data.",
  ])
    assert.equal(
      referenceSetup({ ...setup, data: setup.data + extra }),
      undefined,
    );
  assert.equal(
    referenceSetup({ ...setup, action: "Prepare isolated Wiki fixtures" }),
    undefined,
  );
});
test("Removal and republication require the existing exact mention, its original body, title, editor and an unused operation", () => {
  const first = {
    ...setup,
    data: setup.data.replace(
      ", initially published without task relationships",
      " plus one existing published mention of T",
    ),
    expected:
      "The published page has exactly one mention of T, and exactly one persisted pair connects its page ID to T’s actual key.",
  };
  const remove = {
    action:
      'As editor, remove the task mention for T from Wiki page "Case notes" and publish',
    data: 'Page: "Case notes", recorded page ID. Remove its sole mention of T, actual resolved key, title "Sample task". New page body: "Original text".',
    expected:
      'Publication completes with body "Original text" and no remaining mention of T.',
  };
  const keep = {
    action:
      'As editor, republish Wiki page "Case notes" without changing its task mentions',
    data: 'Page: "Case notes", recorded page ID. Retain "Original text" and the single mention of T, actual key, title "Sample task".',
    expected:
      "Repeat publication completes with the same page identity and the same task mention.",
  };
  for (const step of [remove, keep]) {
    const op = operation.parse(referenceTurn([first, step], 1, [])?.open);
    assert.equal(op.view, "changeMention");
    assert.equal(permittedOperation(op, step, []), true);
    assert.equal(
      permittedOperation({ ...op, role: "reader" }, step, []),
      false,
    );
    assert.equal(permittedOperation(op, step, [op]), false);
    assert.equal(referenceTurn([setup, step], 1, []), undefined);
    for (const original of ["Original text", "Sample task", "Case notes"])
      assert.equal(
        referenceTurn(
          [first, { ...step, data: step.data.replace(original, "Other") }],
          1,
          [],
        ),
        undefined,
      );
  }
  const count = {
    action:
      "Read and count persisted relationship records through a fresh read",
    data: 'Inspect records for pair (Case notes.pageId, T.actualKey). Query tasks for "Case notes" and pages for T without relying solely on a deduplicated UI.',
    expected:
      'The pair still has exactly one stored record. Tasks for "Case notes" returns T once; pages for T returns the recorded page once.',
  };
  const op = operation.parse(referenceTurn([first, keep, count], 2, [])?.open);
  assert.equal(op.view, "readIndex");
  assert.equal(permittedOperation(op, count, []), true);
  assert.equal(
    permittedOperation(op, { ...count, expected: "One or more." }, []),
    false,
  );
});
test("Index verification is a separate owned read and an extra expected outcome requires review", () => {
  const steps = [setup, insert, index];
  assert.deepEqual(referenceTurn(steps, 0, []), {
    expected: setup.expected,
    assertions: [
      { type: "visible", locator: { by: "text", value: "Sample task" } },
    ],
  });
  for (const i of [1, 2]) {
    const op = operation.parse(referenceTurn(steps, i, [])?.open);
    assert.equal(permittedOperation(op, steps[i], []), true);
    assert.equal(permittedOperation(op, steps[i], [op]), false);
    assert.equal(
      referenceTurn(steps, i, [{ kind: "open", operation: op }])?.expected,
      steps[i].expected,
    );
    assert.equal(
      referenceTurn(steps, i, [
        { kind: "open", operation: { ...op, item: "Other" } },
      ]),
      undefined,
    );
    assert.equal(
      referenceTurn(
        steps.map((s, j) =>
          j === i
            ? { ...s, expected: s.expected + " Also inspect status." }
            : s,
        ),
        i,
        [],
      ),
      undefined,
    );
  }
  const op = operation.parse(referenceTurn(steps, 1, [])?.open);
  assert.equal(
    permittedOperation(
      op,
      {
        ...insert,
        action:
          'Remove the last task mention from T on Wiki page "Case notes".',
      },
      [],
    ),
    false,
  );
});
test("A canonical URL operation cannot fall back to typing the task key or open an unrelated URL", () => {
  const url = "https://intra-hub-dev.web.app/browse/QS1-1";
  const step = {
    ...insert,
    data: 'As editor, insert canonical URL U for alias T, exact title "Sample task", into the body after "Original text".',
  };
  assert.equal(referenceInput(insert, "T", "QS1-1", url), "QS1-1");
  assert.equal(referenceInput(step, "T", "QS1-1", url), url);
  for (const invalid of [
    undefined,
    url + "2",
    "https://example.invalid/browse/QS1-1",
  ])
    assert.throws(() => referenceInput(step, "T", "QS1-1", invalid));
  assert.throws(() =>
    referenceInput(
      { ...step, data: "Insert a legacy URL." },
      "T",
      "QS1-1",
      url,
    ),
  );
});
test("Atlas issues two scoped index reads and rejects evidence from another space", async (t) => {
  const api = new AtlasApi("test", "fixture");
  const filters: any[] = [];
  let space = "space";
  t.mock.method(globalThis, "fetch", async (_: string, init: RequestInit) => {
    filters.push(
      JSON.parse(
        String(init.body),
      ).structuredQuery.where.compositeFilter.filters.map((f: any) => [
        f.fieldFilter.field.fieldPath,
        f.fieldFilter.value.stringValue,
      ]),
    );
    const fields = Object.fromEntries(
      Object.entries({
        spaceId: space,
        issueKey: "QS1-1",
        pageId: "p",
        source: "auto",
      }).map(([key, stringValue]) => [key, { stringValue }]),
    );
    return Response.json([{ document: { fields } }]);
  });
  assert.deepEqual(await api.relationships("space", "p"), [
    { key: "QS1-1", source: "auto" },
  ]);
  assert.deepEqual(await api.pagesForTask("space", "QS1-1"), [
    { pageId: "p", source: "auto" },
  ]);
  assert.deepEqual(filters, [
    [
      ["spaceId", "space"],
      ["pageId", "p"],
    ],
    [
      ["spaceId", "space"],
      ["issueKey", "QS1-1"],
    ],
  ]);
  space = "different";
  await assert.rejects(api.pagesForTask("space", "QS1-1"));
});
