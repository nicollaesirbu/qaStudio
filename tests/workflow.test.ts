import { test } from "node:test";
import assert from "node:assert/strict";
import { providerCapacity } from "../server/provider-capacity";
import { workerLanes } from "../server/work-queue";
import {
  retryDelay,
  parseScope,
  stageOptions,
  scopeSummary,
} from "../src/story-workflow";
import { verifyEditMarkers } from "../server/wiki-collaboration";
import { ProjectFixture } from "../server/flow-fixtures";
import { runCodex } from "../server/codex";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";

test("workflow deduplicates keys, separates active work and excludes changed, unresolved and stale attempts", () => {
  assert.deepEqual(parseScope("fl-15, FL-15 \n FL-20", "FL"), [
    "FL-15",
    "FL-20",
  ]);
  assert.throws(() => parseScope("FL-1 JM3-3", "FL"));
  assert.throws(() =>
    parseScope(Array.from({ length: 51 }, (_, i) => "FL-" + i).join(","), "FL"),
  );
  const story: any = { cases: [], active: [] };
  assert.equal(stageOptions(story).analyze, true);
  const passed = {
    verdict: "Passed",
    executionState: "completed",
    executionId: "execution",
  };
  story.cases = [
    { id: 1 },
    { id: 2, needsClarification: true },
    { id: 3, sourceChanged: true },
    { id: 4, ...passed, browserEvidence: true },
    { id: 5, ...passed, automationState: "ready" },
    { id: 6, verdict: "Blocked" },
    { id: 7, verdict: "Failed" },
    { id: 8, verdict: "Passed" },
    { id: 9, ...passed, needsClarification: true },
  ];
  assert.deepEqual(
    stageOptions(story).execute.map((c) => c.id),
    [1],
  );
  assert.deepEqual(
    stageOptions(story).generate.map((c) => c.id),
    [4],
  );
  story.cases[0].executionState = "running";
  assert.equal(stageOptions(story).generate.length, 0);
  story.cases[0].verdict = "Passed";
  story.cases[4].automated = true;
  assert.deepEqual(scopeSummary(story.cases), {
    evidence: 1,
    passed: 3,
    failed: 1,
    blocked: 1,
    automated: 1,
    active: 1,
    clarification: 2,
    changed: 1,
    untested: 0,
  });
  story.active = [{ agent: "analysis" }];
  story.cases = [];
  assert.equal(stageOptions(story).analyze, false);
});
test("parallel worker lanes remain exclusive per lane and drain without starting new work", async () => {
  const calls: string[] = [];
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  const queue = workerLanes({
    a: async () => {
      calls.push("a");
      await promise;
    },
    b: async () => {
      calls.push("b");
      await promise;
    },
  });
  queue.poll();
  queue.poll();
  await Promise.resolve();
  assert.deepEqual(calls, ["a", "b"]);
  const result = queue.drain();
  resolve();
  await result;
  queue.poll();
  await Promise.resolve();
  assert.equal(calls.length, 2);
});
test("provider budget releases after failure, cancels pending jobs and never resubmits", async () => {
  const slot = providerCapacity(1),
    abort = new AbortController(),
    signal = new AbortController().signal;
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  const calls: string[] = [];
  const first = slot(signal, async () => {
    calls.push("a");
    await promise;
    throw Error("denied");
  });
  const second = slot(abort.signal, async () => calls.push("b"));
  const third = slot(signal, async () => calls.push("c"));
  abort.abort();
  await assert.rejects(second, /cancelled/);
  assert.deepEqual(calls, ["a"]);
  resolve();
  await assert.rejects(first, /denied/);
  await third;
  assert.deepEqual(calls, ["a", "c"]);
  await assert.rejects(slot(abort.signal, async () => calls.push("d")));
  assert.throws(() => providerCapacity(0));
});
test("recovered Codex streams require final completion; a terminal 429 returns a sanitized error", async () => {
  const dir = await mkdtemp(resolve(".local/stream-test-")),
    file = dir + "/codex";
  async function execute(events: any[]) {
    await writeFile(
      file,
      '#!/usr/bin/env node\nprocess.stdin.resume();process.stdin.on("end",()=>console.log(' +
        JSON.stringify(events.map((e) => JSON.stringify(e)).join("\n")) +
        "))",
      { mode: 0o700 },
    );
    return runCodex("hello", new AbortController().signal, file);
  }
  const progress = {
    type: "error",
    message: "Reconnecting... 1/5 (429 Too Many Requests) private data",
  };
  const message = {
    type: "item.completed",
    item: { type: "agent_message", text: "ready" },
  };
  try {
    assert.equal(
      (await execute([progress, message, { type: "turn.completed" }])).text,
      "ready",
    );
    await assert.rejects(execute([progress, message]), /rate limit/);
    await assert.rejects(
      execute([
        { type: "turn.failed", error: { message: "429 private data" } },
      ]),
      (e) =>
        e instanceof Error &&
        /429/.test(e.message) &&
        !e.message.includes("private data"),
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("two-session convergence requires the same document, both markers exactly once, and all prior text", () => {
  const ok = (left: string, right = left) =>
    verifyEditMarkers("old", ["AAA", "BBB"], [left, right]);
  assert.ok(ok("AAAoldBBB"));
  assert.ok(ok("oldBBBAAA"));
  assert.ok(!ok("AAABBB"));
  assert.ok(!ok("oldAAA", "oldBBB"));
  assert.ok(!ok("oldAAABBBAAA"));
  assert.ok(!verifyEditMarkers("old", ["A", "AA"], ["oldAAA", "oldAAA"]));
});
test("custom task titles require exact issue identity at cleanup and retain status readback", async () => {
  let project: any,
    issue: any,
    deletes = 0;
  const fixture = new ProjectFixture(
    async () => {},
    async (...args: string[]) => {
      const op = args.slice(0, 2).join(" ");
      if (op === "whoami") return { uid: "owner" };
      if (op === "project list") return project ? [project] : [];
      if (op === "user list")
        return [
          { uid: "editor", email: "a" },
          { uid: "peer", email: "b" },
        ];
      if (op === "project create")
        return (project = { key: args[2], name: args[3], leadUid: "owner" });
      if (op === "project members") return { members: ["editor", "peer"] };
      if (op === "project role") return {};
      if (op === "issue create")
        return (issue = {
          key: project.key + "-1",
          type: "task",
          status: "open",
          projectKey: project.key,
          title: args.at(-1),
        });
      if (op === "issue show") return issue;
      if (op === "issue list") return issue ? [issue] : [];
      if (op === "project delete") {
        deletes++;
        if (args.includes("--permanent")) {
          project = null;
          issue = null;
        } else Object.assign(project, { deletedAt: 1, deletedBy: "owner" });
        return {};
      }
      throw Error("Unexpected");
    },
    async () => ({ QA_A_LOGIN: "a", DEV_B_LOGIN: "b" }),
    () => "owner",
  );
  const signal = new AbortController().signal;
  await assert.rejects(
    fixture.provision(["T"], signal, { T: "--bad" }),
    /title/,
  );
  await fixture.provision(["T"], signal, { T: "Original title" });
  assert.equal(fixture.ledger.metadata.T.title, "Original title");
  assert.equal(fixture.ledger.metadata.T.status, "open");
  issue.key = project.key + "-2";
  await assert.rejects(fixture.cleanup(), /Unexpected/);
  assert.equal(deletes, 0);
  issue.key = fixture.ledger.issues.T;
  await fixture.cleanup();
  assert.equal(deletes, 2);
  assert.equal(fixture.ledger.cleanup, "Verified absent");
});

import { executionTables } from "../server/execution-report";
import { flowReplayExecution } from "./support/flow-replay";
test("workbook distinguishes role replay candidates from incomplete recordings", () => {
  const e = flowReplayExecution();
  const status = () =>
    executionTables([e])[2]
      .rows.slice(1)
      .map((row) => row[10]);
  assert.deepEqual(status(), Array(3).fill("Replay candidate"));
  e.results[1].evidence = [];
  assert.deepEqual(status(), Array(3).fill("Needs testability"));
});
import { isolatedPrerequisite } from "../server/isolated-prerequisites";
test("isolated setup distinguishes executable Wiki steps from missing external prerequisites", () => {
  const step = (data: string) => ({
    action: "Prepare isolated Wiki fixtures",
    data,
    expected: "Ready",
  });
  assert.equal(
    isolatedPrerequisite(step("Empty Atlas space. Template: Sprint report")),
    undefined,
  );
  assert.equal(
    isolatedPrerequisite(
      step('Page "A" with body "Ready" and reader and editor'),
    ),
    undefined,
  );
  for (const [data, why] of [
    ["An active sprint with two tasks", "task snapshot"],
    [
      "A project bound to Empty Atlas marketing space. Disposable completed sprint.",
      "task snapshot",
    ],
    [
      "A project bound to Empty Atlas space and a Confluence archive",
      "migration sample",
    ],
    ["A Confluence archive", "migration sample"],
    ["10 independent accounts", "ten isolated"],
    ["session-specific offline control", "connectivity"],
    ["fallback mode enabled", "controlled deployment"],
    [
      "Empty Atlas space. Real notifications disabled",
      "notification suppression",
    ],
    [
      "Empty Atlas space. Suppress external notifications",
      "notification suppression",
    ],
    ["Empty Atlas space. No real notifications.", "notification suppression"],
  ]) {
    assert.match(isolatedPrerequisite(step(data))!, new RegExp(why));
  }
});
import { syncTurn, syncSetup } from "../server/wiki-sync";
import { permittedOperation, validateRecipe } from "../server/executor-world";
test("two-editor protocol requires the original paragraph, the exact peer operation and the timing outcome", () => {
  const setup = {
    action: "Prepare isolated Wiki fixtures",
    data: 'Page "Demo" with body "Start". Two independent editors in separate sessions. Healthy connection. Automatic cleanup.',
    expected: 'Both editors see "Start" and one peer cursor each.',
  };
  const edit = {
    action:
      "Both editors simultaneously insert text at the end of the paragraph.",
    data: 'Page "Demo". Editor A inserts "left". Editor B inserts "right".',
    expected:
      "Both editors see both insertions exactly once and the original text within 2 seconds.",
  };
  const plan = [setup, edit];
  assert.equal(
    validateRecipe(JSON.stringify(syncSetup(setup)), setup).secondEditor,
    true,
  );
  for (const i of [0, 1]) {
    const op = syncTurn(plan, i, [])!.open!;
    assert.ok(permittedOperation(op as any, plan[i], []));
    assert.equal(
      syncTurn(plan, i, [{ kind: "open", operation: op }])?.assertions?.length,
      2,
    );
    assert.equal(
      syncTurn(plan, i, [
        { kind: "open", operation: { ...op, item: "unknown" } },
      ]),
      undefined,
    );
  }
  assert.equal(
    syncTurn(
      [setup, { ...edit, expected: edit.expected + " Also publish." }],
      1,
      [],
    ),
    undefined,
  );
  assert.equal(
    syncSetup({ ...setup, expected: "Both editors see something." }),
    undefined,
  );
});

import { markerRecipe, markerTurn, checkMarkers } from "../server/wiki-markers";
export const markerLabels = [
  "password",
  "пароль",
  "token",
  "api key",
  "secret",
];
test("synthetic marker review binds every required label to its own literal page and rejects arbitrary data", async () => {
  const pages = markerLabels
    .map(
      (v, i) =>
        "'Demo " + v + "' with body '" + v + ": SAMPLE-DUMMY-" + i + "'",
    )
    .join("; ");
  const setup = {
    action: "Prepare isolated Wiki fixtures",
    data:
      "Actor: QA-EDITOR, a test account with edit/read access only to its disposable space. Create five pages: " +
      pages +
      ". Values are inert text, not credentials. Automatic cleanup is required.",
    expected:
      "All five exact titles and bodies are available for inspection in the isolated space.",
  };
  const check = {
    action: "Check the isolated page text against the five listed patterns",
    data:
      "Actor: QA-EDITOR. View: each fixture's current page body. Patterns: " +
      markerLabels.join(", ") +
      ". Use the available review method; no particular scanner or UI label is required.",
    expected:
      "The review identifies all five literal occurrences and associates each with its exact page title.",
  };
  const config = validateRecipe(JSON.stringify(markerRecipe(setup)), setup);
  assert.equal(config.pages.length, 5);
  assert.equal(
    markerRecipe({ ...setup, data: setup.data.replace("DUMMY", "OTHER") }),
    undefined,
  );
  assert.equal(
    markerRecipe({ ...setup, data: setup.data.replace("пароль:", "token:") }),
    undefined,
  );
  assert.equal(
    markerTurn(
      [
        setup,
        { ...check, expected: check.expected + " Review previous versions." },
      ],
      1,
      [],
    ),
    undefined,
  );
  const op = markerTurn([setup, check], 1, [])!.open!;
  assert.ok(permittedOperation(op as any, check, []));
  assert.equal(
    markerTurn([setup, check], 1, [{ kind: "open", operation: op }])?.assertions
      ?.length,
    2,
  );
  config.pages[0].restricted = true;
  await assert.rejects(
    checkMarkers(config, async () => {
      throw Error("Should not open the page");
    }, []),
    /synthetic/,
  );
});

test("replay refuses a claim of suppression based on private membership", () => {
  const step = {
    action: "Prepare isolated Wiki fixtures",
    data: "Empty Atlas space. QA-only membership verified.",
    expected: "The space is empty.",
  };
  assert.equal(isolatedPrerequisite(step), undefined);
  assert.throws(
    () =>
      validateRecipe(JSON.stringify({ tasks: [], pages: [] }), {
        ...step,
        expected: "Notification suppression enabled.",
      }),
    /notification suppression/,
  );
});

test("only a bounded server request limit may delay the same workflow request", () => {
  assert.equal(retryDelay({ studioRetryAfter: "60" }), 60000);
  for (const error of [
    Error("provider 429"),
    null,
    { status: 429 },
    { studioRetryAfter: "61" },
    { studioRetryAfter: "0" },
    { studioRetryAfter: "1.5" },
    { studioRetryAfter: null },
  ])
    assert.equal(retryDelay(error), undefined);
});
