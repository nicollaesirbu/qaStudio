import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { initializeRepository, git } from "../server/automation-git";
import {
  prepareRegression,
  runRegressionAttempt,
  regressionWorktree,
  regressionRoot,
} from "../server/regression-engine";
import {
  aggregateRegression,
  failedSelection,
  assertInventory,
} from "../server/regression-domain";
import { db } from "../server/db";
const repo = resolve(".local", "regression-test-" + randomUUID()),
  signal = new AbortController().signal,
  ids: string[] = [];
let target: string,
  stableHits = 0,
  recoveryHits = 0;
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  if (req.url === "/stable") {
    stableHits++;
    res.end("<h1>Stable</h1>");
  } else if (req.url === "/recover") {
    recoveryHits++;
    res.end(
      "<h1>" + (recoveryHits === 1 ? "Not ready" : "Recovered") + "</h1>",
    );
  } else res.end("<h1>Fixture</h1>");
});
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  target = "http://127.0.0.1:" + (server.address() as any).port + "/";
  await initializeRepository("owner", "TEST", signal, repo);
  await writeFile(resolve(repo, "conflict.txt"), "original\n");
  await git(repo, ["add", "conflict.txt"], signal);
  await git(repo, ["commit", "-m", "Create conflict fixture"], signal);
  await git(repo, ["branch", "qaAutomation"], signal);
  await git(repo, ["checkout", "-b", "pre-release"], signal);
  await mkdir(resolve(repo, "tests/forms"), { recursive: true });
  for (const [name, url, expected] of [
    ["stable", "stable", "Stable"],
    ["recover", "recover", "Recovered"],
  ])
    await writeFile(
      resolve(repo, "tests/forms/" + name + ".spec.ts"),
      `import {test} from '../../src/fixtures/test';\ntest('${name}',async({recorded})=>{await recorded.action({type:'goto',path:'/${url}'});await recorded.assertion({type:'text',locator:{by:'role',value:'heading',name:'${expected}'},value:'${expected}'});});\n`,
    );
  await git(repo, ["add", "tests"], signal);
  await git(repo, ["commit", "-m", "Add synthetic regression cases"], signal);
  await git(repo, ["checkout", "main"], signal);
});
after(async () => {
  for (const id of ids) {
    await git(
      repo,
      ["worktree", "remove", "--force", regressionWorktree(id)],
      signal,
    ).catch(() => {});
    await rm(resolve(regressionRoot(), "artifacts", id), {
      recursive: true,
      force: true,
    });
  }
  await rm(repo, { recursive: true, force: true });
  await new Promise<void>((r) => server.close(() => r()));
  await db.end();
});
test("regression counts preserve original failures and show recovery without masking missing results", () => {
  const inventory = [
    { id: "one", title: "One", file: "tests/one.spec.ts", line: 1 },
    { id: "two", title: "Two", file: "tests/two.spec.ts", line: 1 },
  ];
  const attempt = {
    results: [
      { ...inventory[0], status: "Failed" as const, duration: 1 },
      { ...inventory[1], status: "Passed" as const, duration: 1 },
    ],
  };
  assert.equal(failedSelection(inventory, [attempt]).length, 1);
  const recovered = aggregateRegression(
    inventory,
    [
      attempt,
      { results: [{ ...inventory[0], status: "Passed", duration: 1 }] },
    ],
    true,
  );
  assert.equal(recovered.verdict, "Passed with reruns");
  assert.equal(recovered.summary.recovered, 1);
  assert.equal(recovered.rows[0].history[0].status, "Failed");
  assert.equal(
    aggregateRegression(
      inventory,
      [
        attempt,
        { results: [{ ...inventory[0], status: "Blocked", duration: 1 }] },
      ],
      true,
    ).verdict,
    "Failed",
  );
  assert.equal(aggregateRegression(inventory, [], true).summary.blocked, 2);
  assert.throws(() => assertInventory([], inventory));
  assert.throws(() => assertInventory(inventory, [inventory[0]]));
});
test("branch preparation merges pinned revisions and reruns exactly the Failed browser case", async () => {
  const id = randomUUID();
  ids.push(id);
  const base = await git(repo, ["rev-parse", "qaAutomation"], signal),
    merge = await git(repo, ["rev-parse", "pre-release"], signal);
  let pin: any;
  const prepared = await prepareRegression(
    id,
    { localPath: repo, baseBranch: "qaAutomation", mergeBranch: "pre-release" },
    signal,
    async (p) => {
      pin = p;
    },
  );
  assert.equal(pin.base, base);
  assert.equal(pin.merge, merge);
  assert.notEqual(prepared.head, base);
  assert.equal(await git(repo, ["rev-parse", "qaAutomation"], signal), base);
  assert.equal(await git(repo, ["rev-parse", "pre-release"], signal), merge);
  const updates: any[] = [];
  const first = await runRegressionAttempt({
    id,
    ordinal: 1,
    path: regressionWorktree(id),
    target,
    workers: 2,
    timeoutMs: 30000,
    signal,
    onProgress: async (i, r) => {
      updates.push({ inventory: i.length, results: r.length });
    },
  });
  assert.deepEqual(first.errors, []);
  assert.equal(first.inventory.length, 2);
  assert.equal(first.results.filter((r) => r.status === "Failed").length, 1);
  assert(updates.some((u) => u.results === 1));
  const selection = failedSelection(first.inventory, [first]);
  const second = await runRegressionAttempt({
    id,
    ordinal: 2,
    path: regressionWorktree(id),
    target,
    workers: 2,
    timeoutMs: 30000,
    signal,
    selection,
    onProgress: async () => {},
  });
  assert.deepEqual(second.errors, []);
  assert.equal(second.inventory.length, 1);
  assert.equal(second.results[0].id, selection[0].id);
  assert.equal(second.results[0].status, "Passed");
  assert.equal(stableHits, 1);
  assert.equal(recoveryHits, 2);
  assert.equal(
    aggregateRegression(first.inventory, [first, second], true).verdict,
    "Passed with reruns",
  );
});
test("merge conflicts block preparation without changing either source branch", async () => {
  await git(repo, ["checkout", "-b", "conflict-base", "main"], signal);
  await writeFile(resolve(repo, "conflict.txt"), "base\n");
  await git(repo, ["add", "conflict.txt"], signal);
  await git(repo, ["commit", "-m", "Base change"], signal);
  await git(repo, ["checkout", "-b", "conflict-source", "main"], signal);
  await writeFile(resolve(repo, "conflict.txt"), "source\n");
  await git(repo, ["add", "conflict.txt"], signal);
  await git(repo, ["commit", "-m", "Source change"], signal);
  await git(repo, ["checkout", "main"], signal);
  const id = randomUUID();
  ids.push(id);
  const base = await git(repo, ["rev-parse", "conflict-base"], signal),
    source = await git(repo, ["rev-parse", "conflict-source"], signal);
  await assert.rejects(
    prepareRegression(
      id,
      {
        localPath: repo,
        baseBranch: "conflict-base",
        mergeBranch: "conflict-source",
      },
      signal,
      async () => {},
    ),
    /Merge conflicts/,
  );
  assert.equal(await git(repo, ["rev-parse", "conflict-base"], signal), base);
  assert.equal(
    await git(repo, ["rev-parse", "conflict-source"], signal),
    source,
  );
  assert.equal(
    await git(regressionWorktree(id), ["status", "--porcelain"], signal),
    "",
  );
});

test("cancellation stops the active runner and leaves an incomplete attempt instead of Passed", async () => {
  const id = randomUUID();
  ids.push(id);
  await prepareRegression(
    id,
    { localPath: repo, baseBranch: "qaAutomation", mergeBranch: "pre-release" },
    signal,
    async () => {},
  );
  const abort = new AbortController();
  const result = await runRegressionAttempt({
    id,
    ordinal: 1,
    path: regressionWorktree(id),
    target,
    workers: 1,
    timeoutMs: 30000,
    signal: abort.signal,
    onProgress: async () => {
      abort.abort();
    },
  });
  assert.equal(abort.signal.aborted, true);
  assert(result.errors.length > 0);
  assert.notEqual(result.exitCode, 0);
});
