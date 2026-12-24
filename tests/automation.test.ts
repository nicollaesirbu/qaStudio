import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  requirePassed,
  verifiedEvidence,
  digest,
  canonical,
  beginValidation,
  validationArtifactParts,
} from "../server/automation-contract";
import { generateCase, verifyReport } from "../server/automation-generator";
import {
  initializeRepository,
  createWorktree,
  writeFiles,
  commitGenerated,
  git,
  worktreePath,
  automationRoot,
  githubRemote,
  verifyGenerated,
} from "../server/automation-git";
import { validateGenerated } from "../server/automation-worker";
import { executePlan, evidenceRoot } from "../server/browser-executor";
import { db } from "../server/db";
const id = randomUUID(),
  caseId = randomUUID(),
  controller = new AbortController(),
  signal = controller.signal;
let target: string;
const server = createServer((req, res) => {
  res.setHeader("Content-Type", "text/html");
  res.end(
    '<h1>Automation fixture</h1><label>Name <input id="name"></label><button onclick="document.querySelector(\'#result\').textContent=\'Hello \'+document.querySelector(\'#name\').value">Submit</button><p data-testid="result" id="result">Ready</p>',
  );
});
before(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  target = "http://127.0.0.1:" + (server.address() as any).port + "/";
});
after(async () => {
  await new Promise<void>((r) => server.close(() => r()));
  await db.end();
});
const sourceSteps = [
  { action: "Enter QA and submit", data: "QA", expected: "Hello QA is shown" },
];
function execution() {
  return {
    id,
    case_id: caseId,
    user_id: "owner",
    project: "TEST",
    state: "completed",
    verdict: "Passed",
    target,
    build: "fixture-v1",
    environment: "QA",
    snapshot: {
      id: caseId,
      source_id: "LOCAL-FIXTURE",
      source_revision: "1",
      revision: 1,
      title: "Submit form",
      functional_hash: "functional-v1",
      steps: sourceSteps,
    },
    plan: {
      steps: [
        {
          step: 1,
          expected: sourceSteps[0].expected,
          dependsOn: [],
          blockedReason: "",
          actions: [
            {
              type: "fill",
              locator: { by: "label", value: "Name" },
              value: "QA",
            },
            {
              type: "click",
              locator: { by: "role", value: "button", name: "Submit" },
            },
          ],
          assertions: [
            {
              type: "text",
              locator: { by: "testId", value: "result" },
              value: "Hello QA",
            },
          ],
        },
      ],
    },
    results: [] as any[],
  };
}
function c() {
  return {
    id: caseId,
    user_id: "owner",
    project: "TEST",
    functional_hash: "functional-v1",
  };
}
function a() {
  return { id, verdict: "Passed", functional_hash: "functional-v1" };
}
test("failed, stale and incomplete executions cannot be automated", () => {
  const e = execution();
  assert.throws(() => requirePassed(c(), e, a()), /incomplete/);
  assert.throws(
    () => requirePassed(c(), { ...e, verdict: "Failed" }, a()),
    /Passed/,
  );
  assert.throws(
    () => requirePassed({ ...c(), functional_hash: "new" }, e, a()),
    /version/,
  );
  assert.throws(
    () => requirePassed(c(), e, { ...a(), id: randomUUID() }),
    /Passed/,
  );
});
test("remote configuration rejects credentials, paths and unsupported transports", () => {
  assert.equal(
    githubRemote("https://github.com/example/test-suite"),
    "https://github.com/example/test-suite.git",
  );
  for (const url of [
    "https://secret@github.com/a/b",
    "file:///tmp/repo",
    "git@github.com:a/b",
    "https://evil.test/a/b",
    "https://github.com/a/../b",
  ])
    assert.throws(() => githubRemote(url));
});
test("validation cannot treat skipped, retried or zero tests as Passed", () => {
  assert.throws(() =>
    verifyReport(
      {
        stats: { expected: 0, unexpected: 0, skipped: 0, flaky: 0 },
        suites: [],
      },
      1,
    ),
  );
  assert.throws(() =>
    verifyReport(
      { stats: { expected: 1, unexpected: 0, skipped: 1, flaky: 0 } },
      1,
    ),
  );
});
test("Passed evidence compiles to a real Playwright test and commits only its validated branch", async () => {
  const e = execution(),
    repo = resolve(".local", "automation-test-" + id);
  let created = false;
  try {
    const result = await executePlan({
      id,
      target,
      plan: e.plan as any,
      signal,
      onStep: async () => {},
    });
    assert.equal(result.verdict, "Passed");
    e.results = result.results;
    const plan = requirePassed(c(), e, a()),
      evidence = await verifiedEvidence(e);
    const tampered = structuredClone(e);
    tampered.results[0].assertions[0].value = "Weakened";
    assert.throws(() => requirePassed(c(), tampered, a()), /assertions differ/);
    const generated = generateCase(e, plan, "forms", evidence);
    assert.equal(generated.provenance.steps[0].assertions, 1);
    assert(
      generated.files[generated.specPath].includes(
        "await recorded.assertion(data.plan[0].assertions[0])",
      ),
    );
    await initializeRepository("owner", "TEST", signal, repo);
    const base = await git(repo, ["rev-parse", "main"], signal);
    const tree = await createWorktree(repo, id, signal);
    created = true;
    await writeFiles(tree.path, generated.files);
    const job = {
      id,
      user_id: "owner",
      project: "TEST",
      snapshot: { execution: e },
      branch: tree.branch,
      base_commit: tree.base,
      files: generated.files,
      manifest: { specPath: generated.specPath },
    };
    const validation = await validateGenerated(job, signal);
    assert.equal(validation.status, "Passed");
    assert.deepEqual(
      validation.checks.map((c) => c.passed),
      [1, 2],
    );
    assert.equal(validation.filesHash, digest(canonical(generated.files)));
    const commit = await commitGenerated(
      tree.path,
      tree.branch,
      base,
      generated.files,
      signal,
    );
    assert.match(commit, /^[a-f0-9]{40}$/);
    assert.equal(await git(repo, ["rev-parse", "main"], signal), base);
    assert.equal(await git(tree.path, ["status", "--porcelain"], signal), "");
    const originalReport = await readFile(
      resolve(automationRoot(), "artifacts", id, "independent.json"),
      "utf8",
    );
    const pending = beginValidation(validation, commit, "owner");
    const revalidated = await validateGenerated(
      { ...job, commit_sha: commit, validation: pending },
      signal,
    );
    assert.equal(revalidated.status, "Passed");
    assert.deepEqual(revalidated.history, pending.history);
    assert.equal(revalidated.commitSha, commit);
    assert.equal(
      await readFile(
        resolve(automationRoot(), "artifacts", id, "independent.json"),
        "utf8",
      ),
      originalReport,
    );
    assert.ok(
      await readFile(
        resolve(
          automationRoot(),
          "artifacts",
          id,
          ...validationArtifactParts(pending),
          "independent.json",
        ),
        "utf8",
      ),
    );
    assert.equal(await git(tree.path, ["rev-parse", "HEAD"], signal), commit);
    await assert.rejects(
      validateGenerated(
        { ...job, commit_sha: "f".repeat(40), validation: pending },
        signal,
      ),
      /branch moved/,
    );
    await writeFile(
      resolve(tree.path, generated.specPath),
      generated.files[generated.specPath] + "// changed\n",
    );
    await assert.rejects(
      verifyGenerated(tree.path, generated.files, signal),
      /changed/,
    );
    const proof = resolve(evidenceRoot(), id, "step-1.json");
    await writeFile(proof, "{}");
    await assert.rejects(verifiedEvidence(e), /does not match/);
  } finally {
    if (created)
      await git(
        repo,
        ["worktree", "remove", "--force", worktreePath(id)],
        signal,
      );
    await rm(repo, { recursive: true, force: true });
    await rm(resolve(evidenceRoot(), id), { recursive: true, force: true });
    await rm(resolve(automationRoot(), "artifacts", id), {
      recursive: true,
      force: true,
    });
  }
});
