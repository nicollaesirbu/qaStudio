import { test } from "node:test";
import assert from "node:assert/strict";
import { compileScript, runScript } from "../server/browser-script";
import {
  validateRecipe,
  setupRequested,
  ownedCleanupRequested,
  permittedOperation,
} from "../server/executor-world";
import { parseDecision, reviewGap } from "../server/live-browser";
import { ProjectFixture, ownedProject } from "../server/flow-fixtures";
import { AtlasApi, AtlasFixtures, encodeField } from "../server/atlas-fixtures";
import { requirePassed } from "../server/automation-contract";
const step = {
  action: "Prepare a task and two Wiki pages",
  data: "Task T-MAIN; 'Alpha' in 'Examples' and 'Restricted' in 'Private'",
  expected: "Initial data exists.",
};
const page = {
  title: "Alpha",
  section: "Examples",
  task: "T-MAIN",
  restricted: false,
  relation: "none",
};
const recipe = {
  tasks: ["T-MAIN"],
  pages: [
    page,
    { ...page, title: "Restricted", section: "Private", restricted: true },
  ],
};
test("fixture extraction requires an explicit setup, literal task, page, section and relationship", () => {
  assert.ok(setupRequested(step));
  assert.ok(!setupRequested({ ...step, action: "Inspect the task" }));
  assert.deepEqual(validateRecipe(JSON.stringify(recipe), step), recipe);
  for (const override of [
    { task: "T-EXTERNAL" },
    { relation: "manual" },
    { title: "Other" },
    { url: "https://elsewhere.test" },
    { section: "Other" },
    { content: "hidden" },
  ])
    assert.throws(() =>
      validateRecipe(
        JSON.stringify({ ...recipe, pages: [{ ...page, ...override }] }),
        step,
      ),
    );
  assert.throws(() =>
    validateRecipe(JSON.stringify({ ...recipe, tasks: ["T-OTHER"] }), step),
  );
});
test("temporary Playwright scripts contain no source data and stop at the first uncertain action", async () => {
  const a = {
    type: "fill" as const,
    locator: { by: "label" as const, value: "Email" },
    value: "'); throw Error('code'); //",
  };
  assert.ok(!compileScript([a]).includes(a.value));
  let count = 0;
  await assert.rejects(
    runScript([a, a], async (value) => {
      count++;
      assert.equal(value, a);
      throw Error("uncertain");
    }),
    /uncertain/,
  );
  assert.equal(count, 1);
  assert.throws(() =>
    parseDecision(
      JSON.stringify({ script: [a] }),
      step,
      "https://example.test",
    ),
  );
  assert.throws(() =>
    parseDecision(
      JSON.stringify({
        script: [{ type: "goto", path: "https://elsewhere.test" }],
      }),
      step,
      "https://example.test",
    ),
  );
  assert.throws(() =>
    parseDecision(
      JSON.stringify({ open: { role: "admin", view: "wiki", item: "Alpha" } }),
      step,
      "https://example.test",
    ),
  );
});
test("partial project setup reconciles only its own exact identity and verifies absence", async () => {
  let current: any,
    wrong = true,
    deleted = 0;
  const prior = process.env.FLOW_OWNER_UID;
  process.env.FLOW_OWNER_UID = "owner";
  const run = async (...args: string[]) => {
    const cmd = args.slice(0, 2).join(" ");
    if (cmd === "whoami") return { uid: "owner" };
    if (cmd === "user list")
      return [
        { uid: "a", email: "editor" },
        { uid: "b", email: "reader" },
      ];
    if (cmd === "project list")
      return current
        ? [{ ...current, name: wrong ? "Foreign" : current.name }]
        : [];
    if (cmd === "project create") {
      current = { key: args[2], name: args[3], leadUid: "owner" };
      throw Error("uncertain");
    }
    if (cmd === "issue list") return [];
    if (cmd === "project delete") {
      deleted++;
      current = args.includes("--permanent")
        ? undefined
        : { ...current, deletedAt: 1, deletedBy: "owner" };
      return {};
    }
    throw Error("unknown");
  };
  try {
    const f = new ProjectFixture(
      async () => {},
      run,
      async () => ({ QA_A_LOGIN: "editor", DEV_B_LOGIN: "reader" }),
    );
    await assert.rejects(
      f.provision(["T"], new AbortController().signal),
      /uncertain/,
    );
    await assert.rejects(f.cleanup(), /Ownership/);
    assert.equal(deleted, 0);
    wrong = false;
    assert.equal(
      ownedProject(
        { ...current, deletedAt: 1, deletedBy: "other" },
        f.ledger,
        "owner",
        true,
      ),
      false,
    );
    await f.cleanup();
    assert.equal(deleted, 2);
    assert.equal(f.ledger.cleanup, "Verified absent");
  } finally {
    if (prior) process.env.FLOW_OWNER_UID = prior;
    else delete process.env.FLOW_OWNER_UID;
  }
});
test("Atlas cleanup attempts every owned space and does not serialize authentication", async () => {
  const editor = new AtlasApi("editor", "private-secret"),
    reader = new AtlasApi("reader", "different");
  assert.ok(!JSON.stringify(editor).includes("private-secret"));
  assert.deepEqual(encodeField(["test"]), {
    arrayValue: { values: [{ stringValue: "test" }] },
  });
  const a = new AtlasFixtures(editor, reader, async () => {});
  const visits: string[] = [];
  editor.remove = async (s) => {
    visits.push(s.key);
    if (s.key === "A") throw Error("refuse");
  };
  for (const key of ["A", "B"])
    a.spaces.push({ key, name: key, id: key, pages: [], cleanup: "Pending" });
  await assert.rejects(a.cleanup(), /incomplete/);
  assert.deepEqual(visits, ["A", "B"]);
  assert.deepEqual(
    a.spaces.map((s) => s.cleanup),
    ["Unverified", "Verified absent"],
  );
});
test("role and fixture based results cannot be silently exported to a single session regression", () => {
  const c = { id: "c", functional_hash: "h" },
    e = {
      id: "r",
      case_id: "c",
      state: "completed",
      verdict: "Passed",
      snapshot: c,
      results: [{ fixtures: {} }],
    };
  assert.throws(
    () =>
      requirePassed(c, e, { id: "r", functional_hash: "h", verdict: "Passed" }),
    /role-aware/,
  );
});

test("permission checks, role isolation, partial writes and cleanup are verified without using an external account", async () => {
  const editor = new AtlasApi("owner", "private"),
    reader = new AtlasApi("reader", "private");
  const store = new Map<string, any>();
  editor.create = async (kind, id, fields) => {
    store.set(kind + "/" + id, fields);
  };
  editor.read = async (kind, id) => ({
    status: 200,
    data: { fields: encodeField(store.get(kind + "/" + id)).mapValue.fields },
  });
  reader.read = async (kind, id) => {
    const page = store.get(kind + "/" + id);
    const allowed = store
      .get("spaces/" + page.spaceId)
      .memberIds.includes("reader");
    return { status: allowed ? 200 : 403, data: {} };
  };
  editor.remove = async (space) => {
    await editor.verifySpace(space);
    store.delete("spaces/" + space.id);
    for (const p of space.pages) store.delete("pages/" + p.id);
  };
  const snapshots: string[] = [];
  const atlas = new AtlasFixtures(editor, reader, async () => {
    snapshots.push(JSON.stringify(atlas.spaces));
  });
  const signal = new AbortController().signal;
  await atlas.prepare(recipe.pages, signal);
  assert.equal(atlas.spaces.length, 2);
  assert.ok(snapshots.length >= 6);
  for (const s of atlas.spaces) {
    assert.equal(s.pages.length, 2);
    assert.equal(store.get("pages/" + s.pages[1].id).parentId, s.pages[0].id);
  }
  assert.deepEqual(await atlas.verifyAccess(atlas.spaces[1].pages[1].id), {
    editor: 200,
    reader: 403,
  });
  await assert.rejects(atlas.verifyAccess("foreign"), /Unknown/);
  const previous = reader.read;
  reader.read = async () => ({ status: 200, data: {} });
  await assert.rejects(
    atlas.verifyAccess(atlas.spaces[1].pages[1].id),
    /Access changed/,
  );
  reader.read = previous;
  await atlas.cleanup();
  assert.equal(store.size, 0);
  const broken = new AtlasFixtures(editor, reader, async () => {});
  reader.read = async () => ({ status: 200, data: {} });
  await assert.rejects(
    broken.prepare([recipe.pages[1]], signal),
    /read-back mismatch/,
  );
  await broken.cleanup();
  assert.equal(store.size, 0);
  await assert.rejects(
    new AtlasFixtures(editor, editor, async () => {}).prepare(
      recipe.pages,
      signal,
    ),
    /Duplicate/,
  );
  const cancelled = AbortSignal.abort();
  await assert.rejects(
    new AtlasFixtures(editor, reader, async () => {}).prepare(
      recipe.pages,
      cancelled,
    ),
  );
  assert.equal(store.size, 0);
});

test("editor writes must name the exact task and page in the current action and cannot be replayed", () => {
  const op = {
    role: "editor" as const,
    view: "table" as const,
    item: "Table A",
    task: "T-A",
  };
  const source = {
    action: "Relate both table fixtures",
    data: "Include T-A in a table on Table A",
    expected: "Saved task row",
  };
  assert.ok(permittedOperation(op, source, []));
  for (const change of [
    { role: "reader" as const },
    { view: "mention" as const },
    { item: "Table B" },
    { task: "T" },
  ])
    assert.ok(!permittedOperation({ ...op, ...change }, source, []));
  assert.ok(!permittedOperation(op, source, [op]));
  assert.ok(
    !permittedOperation(op, { ...source, action: "Inspect table" }, []),
  );
  assert.ok(
    permittedOperation(
      { ...op, view: "mention" },
      { ...source, action: "As E, insert a mention of T-A and save it." },
      [],
    ),
  );
});

test("generic manual links cannot replace the specified Flow view or disclose sensitive review diagnostics", () => {
  const op = {
    role: "editor" as const,
    view: "manual" as const,
    item: "Notes",
    task: "T",
  };
  const source = {
    action: "Establish a relationship.",
    data: "Manually link Notes to T",
    expected: "Linked",
  };
  assert.ok(permittedOperation(op, source, []));
  assert.ok(
    !permittedOperation(
      op,
      { ...source, action: "Create a manual link in the right panel." },
      [],
    ),
  );
  assert.ok(!permittedOperation(op, source, [op]));
  assert.equal(
    reviewGap(
      JSON.stringify({ covered: false, reason: "Missing reader access check" }),
    ),
    "Missing reader access check",
  );
  for (const reason of [
    "user@example.test",
    "https://example.test",
    "secret",
    "token",
  ])
    assert.ok(
      !reviewGap(JSON.stringify({ covered: false, reason })).includes(reason),
    );
});

import { executionTables } from "../server/execution-report";
test("run exports retain step attempts and design exclusions without converting a dependency to a failure", () => {
  const snapshot = {
    chatMessage: "23",
    title: "Task",
    revision: 1,
    source_id: "FL-10",
    functional_hash: "hash",
    steps: [step, step],
  };
  const run = {
    case_id: "a",
    snapshot,
    id: "1",
    verdict: "Blocked",
    results: [
      { step: 1, status: "Blocked", actual: "Missing data", evidence: [] },
      {
        step: 2,
        status: "Blocked",
        actual: "A required earlier step did not pass.",
      },
    ],
  };
  const [summary, steps, mapping] = executionTables(
    [run, { ...run, id: "2" }],
    [{ ...snapshot, id: "b" }],
  );
  assert.equal(summary.rows.length, 3);
  assert.equal(summary.rows[1][9], 2);
  assert.equal(summary.rows[2][6], "Not run");
  assert.equal(steps.rows.length, 5);
  assert.equal(steps.rows[2][7], "Not run");
  assert.equal(steps.rows[3][2], 2);
  assert.equal(mapping.rows.length, 3);
  assert.equal(mapping.rows[1][10], "Needs testability");
});

test("synthetic section labels require an explicit request and cannot replace literal names", () => {
  const raw = JSON.stringify({
    ...recipe,
    pages: recipe.pages.map((p) => ({ ...p, section: "" })),
  });
  const input = {
    ...step,
    data: "Task T-MAIN with Alpha and Restricted. Use identifiable page titles and section labels.",
  };
  assert.deepEqual(
    validateRecipe(raw, input).pages.map((p) => p.section),
    ["QA section 1 for Alpha", "QA section 2 for Restricted"],
  );
  assert.equal(
    validateRecipe(raw, {
      ...input,
      data: "Task T-MAIN with Alpha and Restricted.",
    }).pages[0].section,
    "",
  );
  assert.equal(
    validateRecipe(JSON.stringify(recipe), step).pages[0].section,
    "Examples",
  );
});

test("an explicit final teardown accepts only the test fixtures created for this case", () => {
  const source = {
    action: "Clean up the isolated fixtures.",
    data: "Remove only the task, pages and sections created for this case, using the authorized fixture editor.",
    expected:
      "Test-created fixtures are removed without changing existing user content.",
  };
  assert.ok(ownedCleanupRequested(source));
  assert.ok(
    !ownedCleanupRequested({ ...source, data: "Remove every project" }),
  );
  assert.ok(
    !ownedCleanupRequested({
      ...source,
      action: "Clean up the isolated fixtures and publish results",
    }),
  );
});
