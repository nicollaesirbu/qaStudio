import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, rm, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { flowReplayExecution } from "./support/flow-replay";
import {
  requirePassed,
  verifiedEvidence,
  recommendationPrompt,
  flowStepDigest,
  canonical,
  digest,
  beginValidation,
  validationArtifactParts,
} from "../server/automation-contract";
import {
  requireFlowReplay,
  verifiedCleanup,
} from "../server/automation-replay-contract";
import {
  rebindFixtures,
  startFlowReplayBridge,
} from "../server/automation-flow-replay";
import { generateCase } from "../server/automation-generator";
import { evidenceRoot } from "../server/browser-executor";

const passed = (e: any) =>
  requirePassed(
    {
      id: e.case_id,
      user_id: e.user_id,
      project: e.project,
      functional_hash: e.snapshot.functional_hash,
    },
    e,
    {
      id: e.id,
      verdict: "Passed",
      functional_hash: e.snapshot.functional_hash,
    },
  );
test("Flow automation accepts complete role receipts and rejects missing order, cleanup, clarification and stale revision", () => {
  const e = flowReplayExecution();
  assert.equal(passed(e).steps.length, 3);
  const old = structuredClone(e);
  delete old.results[1].replay;
  assert.throws(() => passed(old), /Rerun.*ordered/);
  const order = structuredClone(e);
  order.results[1].replay.events = [];
  assert.throws(() => passed(order), /role operations/);
  const dirty = structuredClone(e);
  dirty.results[0].fixtures.flow.cleanup = "Unverified";
  assert.throws(() => passed(dirty), /cleanup/);
  assert.throws(
    () => requirePassed({ needs_clarification: true }, e, {}),
    /clarification/,
  );
  assert.throws(
    () => requirePassed({ analysis_origin: { revision: "2" } }, e, {}),
    /revision/,
  );
  const assertions = structuredClone(e);
  assertions.plan.steps[1].assertions[0].value = "Weakened";
  assert.throws(() => passed(assertions), /assertions differ/);
});
test("Flow action receipts bind data as well as locator and position", () => {
  const e = flowReplayExecution();
  const action = {
    type: "fill",
    locator: { by: "label", value: "Title" },
    value: "Fresh",
  };
  e.plan.steps[1].actions.push(action);
  e.results[1].actions.push({
    type: "fill",
    locator: action.locator,
    status: "completed",
  });
  e.results[1].replay.events.push({
    kind: "action",
    index: 0,
    action: structuredClone(action),
  });
  passed(e);
  e.plan.steps[1].actions[0].value = "Different";
  assert.throws(() => passed(e), /action order/);
});
test("fixture rebinding preserves text expectations and replaces only observed owned identities", () => {
  const before = flowReplayExecution().results[0].fixtures,
    after = structuredClone(before);
  after.flow.key = "QSNEW";
  after.flow.name = "QA new";
  after.flow.issues.T = "QSNEW-1";
  after.atlas[0].pages[0].id = "page-new";
  assert.deepEqual(
    rebindFixtures(
      {
        value: "T · QSOLD",
        url: "/browse/QSOLD-1",
        page: "/wiki/p/page-old",
        title: "Page",
      },
      before,
      after,
    ),
    {
      value: "T · QSNEW",
      url: "/browse/QSNEW-1",
      page: "/wiki/p/page-new",
      title: "Page",
    },
  );
  after.atlas[0].pages = [];
  assert.equal(rebindFixtures("T · QSOLD", before, after), "T · QSNEW");
  assert.throws(
    () => rebindFixtures("/wiki/p/page-old", before, after),
    /mapping/,
  );
});
test("Flow evidence requires bound replay, JSON cleanup and verified final inventory", async () => {
  const e = flowReplayExecution(),
    root = resolve(evidenceRoot(), e.id);
  await mkdir(root, { recursive: true });
  try {
    for (const r of e.results) {
      const record = r.replay.cleanup
        ? {
            step: r.step,
            inventory: r.assertions[0].observed,
            replay: r.replay,
          }
        : {
            step: r.step,
            dom: [],
            actions: r.actions,
            assertions: r.assertions,
            replay: r.replay,
            operations: r.operations,
          };
      await writeFile(
        resolve(root, `step-${r.step}.json`),
        JSON.stringify(record),
      );
      if (!r.replay.cleanup) {
        const png = Buffer.alloc(110);
        Buffer.from("89504e470d0a1a0a", "hex").copy(png);
        await writeFile(resolve(root, `step-${r.step}.png`), png);
      }
    }
    await writeFile(
      resolve(root, "inventory.json"),
      JSON.stringify(e.results[0].fixtures),
    );
    assert.equal((await verifiedEvidence(e)).length, 6);
    const file = resolve(root, "step-2.json"),
      record = JSON.parse(await readFile(file, "utf8"));
    record.replay.events = [];
    await writeFile(file, JSON.stringify(record));
    await assert.rejects(verifiedEvidence(e), /does not match/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
test("generated Flow tests preserve each source step and expose host adapter, recipe, operations and provenance", () => {
  const e = flowReplayExecution(),
    generated = generateCase(e, passed(e), "wiki", []);
  const spec = generated.files[generated.specPath];
  assert.match(spec, /src\/fixtures\/flow-atlas/);
  assert.match(
    spec,
    /flow.step\(0, \{ sourceStep: data.sourceSteps\[0\], plan: data.plan\[0\], replay: data.replay\[0\]/,
  );
  assert.match(spec, /flow.step\(2,/);
  assert.equal(generated.provenance.adapter, "flow-atlas-host-v1");
  assert.equal(generated.provenance.steps[2].cleanup, true);
  assert.equal(generated.provenance.steps[2].assertions, 1);
  assert.match(Object.values(generated.files).join("\n"), /"role": "reader"/);
});
test("replay capability enforces ordered attempts and verifies finally cleanup without accepting executable inputs", async () => {
  const e = flowReplayExecution(),
    dir = resolve(".local/automation-replay-test", e.id),
    receipts: string[] = [];
  const signal = new AbortController().signal;
  const bridge = await startFlowReplayBridge(
    e,
    signal,
    dir,
    2,
    async (_e, attempt) => {
      let completed = 0;
      receipts.push(attempt);
      return {
        async step(index) {
          if (index !== completed) throw Error("order");
          completed++;
        },
        async close() {
          const inventory = structuredClone(e.results[0].fixtures);
          inventory.flow.key = attempt;
          inventory.flow.issues.T = attempt + "-1";
          inventory.atlas[0].id = attempt + "-space";
          inventory.atlas[0].pages[0].id = attempt + "-page";
          return { completed, inventory };
        },
      };
    },
  );
  const call = (body: any, token: string = bridge.env.QA_FLOW_REPLAY_TOKEN) =>
    fetch(bridge.env.QA_FLOW_REPLAY_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    });
  try {
    assert.equal((await call({ action: "start" }, "bad")).status, 409);
    for (let repeat = 0; repeat < 2; repeat++) {
      const { id } = await (await call({ action: "start" })).json();
      assert.equal((await call({ action: "step", id, index: 1 })).status, 409);
      for (let index = 0; index < 3; index++)
        assert.equal((await call({ action: "step", id, index })).status, 200);
      assert.equal(
        (await call({ action: "exec", id, command: "anything" })).status,
        409,
      );
      assert.equal((await call({ action: "close", id })).status, 200);
    }
    const verification = await bridge.finish();
    assert.equal(verification.attempts, 2);
    assert.equal(verification.cleanup, "Verified absent");
    assert.equal(new Set(verification.identities).size, 8);
    assert.equal(new Set(receipts).size, 2);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
test("an abandoned incomplete attempt is cleaned and cannot pass validation", async () => {
  const e = flowReplayExecution(),
    dir = resolve(".local/automation-replay-test", e.id);
  let cleaned = false;
  const bridge = await startFlowReplayBridge(
    e,
    new AbortController().signal,
    dir,
    1,
    async () => ({
      async step() {},
      async close() {
        cleaned = true;
        return { completed: 0, inventory: e.results[0].fixtures };
      },
    }),
  );
  await fetch(bridge.env.QA_FLOW_REPLAY_URL, {
    method: "POST",
    headers: { Authorization: "Bearer " + bridge.env.QA_FLOW_REPLAY_TOKEN },
    body: JSON.stringify({ action: "start" }),
  });
  await assert.rejects(bridge.finish(), /Every replay/);
  assert.equal(cleaned, true);
  assert.equal(
    verifiedCleanup({
      flow: { attempted: false, cleanup: "No writes" },
      atlas: [],
    }),
    true,
  );
  await rm(dir, { recursive: true, force: true });
});
test("generated Flow TypeScript executes independently and in parallel through the scoped host capability", async () => {
  const { scaffold, verifyReport } =
    await import("../server/automation-generator");
  const { writeFiles, command, appRoot } =
    await import("../server/automation-git");
  const { symlink } = await import("node:fs/promises");
  const { chromium, expect } = await import("@playwright/test");
  const e = flowReplayExecution(),
    directory = resolve(".local/automation-replay-test", e.id);
  const generated = generateCase(e, passed(e), "wiki", []),
    signal = new AbortController().signal;
  await mkdir(directory, { recursive: true });
  const browser = await chromium.launch({
    channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
  });
  try {
    await writeFiles(directory, await scaffold());
    await writeFiles(directory, generated.files);
    await symlink(
      resolve(appRoot, "node_modules"),
      resolve(directory, "node_modules"),
      "dir",
    );
    await command(
      process.execPath,
      [resolve(appRoot, "node_modules/typescript/bin/tsc"), "--noEmit"],
      directory,
      signal,
    );
    for (const repetitions of [1, 2]) {
      const bridge = await startFlowReplayBridge(
        e,
        signal,
        resolve(directory, "inventories-" + repetitions),
        repetitions,
        async (_e, attempt) => {
          const context = await browser.newContext(),
            page = await context.newPage();
          let completed = 0;
          await page.setContent('<h1 data-testid="task">T · QSOLD</h1>');
          return {
            async step(index) {
              assert.equal(index, completed);
              if (index < 2)
                await expect(page.getByTestId("task")).toHaveText("T · QSOLD");
              completed++;
            },
            async close() {
              await context.close();
              const inventory = structuredClone(e.results[0].fixtures);
              inventory.flow.key = attempt;
              inventory.flow.issues.T = attempt + "-1";
              inventory.atlas[0].id = attempt + "-space";
              inventory.atlas[0].pages[0].id = attempt + "-page";
              return { completed, inventory };
            },
          };
        },
        true,
      );
      const report = resolve(directory, "report-" + repetitions + ".json");
      try {
        await command(
          process.execPath,
          [
            resolve(appRoot, "node_modules/@playwright/test/cli.js"),
            "test",
            "--workers=2",
            "--repeat-each=" + repetitions,
          ],
          directory,
          signal,
          { ...bridge.env, QA_TARGET_URL: e.target, QA_REPORT_FILE: report },
        );
      } finally {
        assert.equal((await bridge.finish()).attempts, repetitions);
      }
      assert.equal(
        verifyReport(JSON.parse(await readFile(report, "utf8")), repetitions)
          .passed,
        repetitions,
      );
    }
  } finally {
    await browser.close();
    await rm(directory, { recursive: true, force: true });
  }
});
test("host driver runs original business assertions on freshly rebound fixtures and rejects a changed build", async () => {
  const { createFlowDriver } = await import("../server/automation-flow-replay");
  const { chromium } = await import("@playwright/test");
  const e = flowReplayExecution(),
    dir = resolve(".local/automation-replay-test", e.id);
  let cleanup = 0,
    setup = 0;
  const launches: any[] = [];
  const dependencies: import("../server/automation-flow-replay").ReplayDependencies =
    {
      async launch(_target, _signal) {
        const browser = await chromium.launch({
          channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
        });
        const context = await browser.newContext();
        await context.route("**/*", (route) =>
          route.fulfill({
            contentType: "text/html; charset=utf-8",
            body: '<h1 data-testid="task">T · QSNEW</h1>',
          }),
        );
        const page = await context.newPage();
        const launch = { page, context, close: () => browser.close() };
        launches.push(launch);
        return launch;
      },
      async prepare() {
        return "fixture-v1";
      },
      world(browser) {
        const inventory = structuredClone(e.results[0].fixtures);
        inventory.flow.key = "QSNEW";
        inventory.flow.name = "QA new";
        inventory.flow.issues.T = "QSNEW-1";
        let ready = false;
        return {
          inventory,
          get ready() {
            return ready;
          },
          lastPage: browser.page,
          async setup() {
            setup++;
            ready = true;
            inventory.flow.cleanup = "Pending";
          },
          async inspectManual() {
            return [];
          },
          async open() {
            return browser.page;
          },
          owns() {
            return true;
          },
          async allowedPageLink() {
            return undefined;
          },
          async checkRestrictedVisibility() {
            return undefined;
          },
          async cleanup() {
            if (ready) {
              cleanup++;
              ready = false;
            }
            inventory.flow.cleanup = "Verified absent";
          },
        };
      },
    };
  try {
    const driver = await createFlowDriver(
      e,
      dir,
      new AbortController().signal,
      dependencies,
    );
    for (let i = 0; i < 3; i++) await driver.step(i);
    assert.equal((await driver.close()).completed, 3);
    assert.equal(setup, 1);
    assert.equal(cleanup, 1);
    const receipt = JSON.parse(
      await readFile(resolve(dir, "step-2.json"), "utf8"),
    );
    assert.equal(receipt.status, "Passed");
    assert.equal(receipt.expected, e.snapshot.steps[1].expected);
    assert.ok(receipt.dom.some((el: any) => el.text === "T · QSNEW"));
    const stale = await createFlowDriver(
      e,
      resolve(dir, "stale"),
      new AbortController().signal,
      { ...dependencies, prepare: async () => "changed" },
    );
    await assert.rejects(stale.step(0), /build changed/);
    await stale.close();
    assert.equal(setup, 1);
  } finally {
    for (const launch of launches) await launch.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("cleanup proof rejects missing write state, missing deletion proof and retained Atlas resources", () => {
  assert.equal(verifiedCleanup({ flow: {}, atlas: [] }), false);
  assert.equal(
    verifiedCleanup({ flow: { attempted: false }, atlas: [] }),
    false,
  );
  assert.equal(
    verifiedCleanup({
      flow: { attempted: false, cleanup: "Verified absent" },
      atlas: [],
    }),
    false,
  );
  assert.equal(
    verifiedCleanup({
      flow: { attempted: true, cleanup: "No writes" },
      atlas: [],
    }),
    false,
  );
  assert.equal(
    verifiedCleanup({
      flow: { attempted: true, cleanup: "Verified absent" },
      atlas: [{ cleanup: "Pending" }],
    }),
    false,
  );
  assert.equal(
    verifiedCleanup({
      flow: { attempted: false, cleanup: "No writes" },
      atlas: [],
    }),
    true,
  );
});

test("automation source gate detects source changes even when analysis and execution agree on an old revision", async () => {
  const { requireCurrentSource } =
    await import("../server/automation-contract");
  const e = flowReplayExecution(),
    c = { source_id: e.snapshot.source_id, analysis_origin: { revision: "1" } };
  requireCurrentSource(c, e, { id: c.source_id, revision: "1" });
  assert.throws(
    () => requireCurrentSource(c, e, { id: c.source_id, revision: "2" }),
    /no longer current/,
  );
  assert.throws(
    () => requireCurrentSource(c, e, undefined),
    /no longer current/,
  );
  assert.throws(
    () =>
      requireCurrentSource({ ...c, analysis_origin: { revision: null } }, e, {
        id: c.source_id,
        revision: "1",
      }),
    /no longer current/,
  );
});

test("manual cases use the recorded source version and older unversioned snapshots stay compatible", async () => {
  const { requireCurrentSource } =
    await import("../server/automation-contract");
  const c = { source_id: "FL-901" };
  const e = { snapshot: { source_id: c.source_id, source_revision: "1" } };
  const source = { id: c.source_id, revision: "1" };
  requireCurrentSource(c, e, source);
  requireCurrentSource(c, { snapshot: { source_id: c.source_id } }, undefined);
  requireCurrentSource(
    c,
    { snapshot: { source_id: c.source_id, source_revision: null } },
    source,
  );
  for (const stale of [
    undefined,
    { ...source, id: "FL-902" },
    { ...source, revision: "2" },
  ]) {
    assert.throws(() => requireCurrentSource(c, e, stale), /run it again/);
  }
  assert.throws(
    () =>
      requireCurrentSource(
        c,
        { snapshot: { ...e.snapshot, source_id: "FL-902" } },
        source,
      ),
    /run it again/,
  );
  requireCurrentSource(
    c,
    { snapshot: { ...e.snapshot, source_revision: "2" } },
    { ...source, revision: "2" },
  );
});

test("dynamic pages bind after their creation event and captured Atlas version gates replay without weakening cleanup", async () => {
  const { createFlowDriver } = await import("../server/automation-flow-replay");
  const { atlasBuild } = await import("../server/automation-replay-contract");
  const { chromium } = await import("@playwright/test");
  const e = flowReplayExecution(),
    dir = resolve(".local/automation-replay-test", e.id);
  const dynamic = {
    id: "dynamic-old",
    title: "Created page",
    section: "",
    restricted: false,
  };
  e.results[0].fixtures.atlas[0].pages.push(dynamic);
  e.results[0].fixtures.checks.push("Atlas v0.1.97");
  e.snapshot.steps[1] = {
    action: "Create page and edit its body",
    data: 'Actor "qa-editor"; page "Created page"; template "Blank"; body "Changed body"',
    expected: "Created page retains the changed body",
  };
  const source = e.snapshot.steps[1],
    op = {
      role: "editor",
      view: "createPage",
      item: "Created page",
      text: "Blank",
    };
  const action = {
    type: "fill",
    locator: { by: "testId", value: "edit-dynamic-old" },
    value: "Changed body",
  };
  const assertions = [
    { type: "value", locator: action.locator, value: "Changed body" },
    { type: "url", path: "https://ap-wiki-dev.web.app/wiki/p/dynamic-old" },
  ];
  Object.assign(e.plan.steps[1], {
    expected: source.expected,
    actions: [action],
    assertions,
  });
  Object.assign(e.results[1], {
    expected: source.expected,
    operations: [op],
    actions: [{ type: "fill", locator: action.locator, status: "completed" }],
    assertions: assertions.map((a) => ({
      ...a,
      status: "Passed",
      observed: {},
    })),
    replay: {
      version: 1,
      events: [
        { kind: "open", operation: op },
        { kind: "action", index: 0, action },
      ],
    },
  });
  let cleanup = 0,
    opens = 0,
    version: string | undefined = "v0.1.97";
  const launches: any[] = [];
  const dependencies: import("../server/automation-flow-replay").ReplayDependencies =
    {
      async launch() {
        const browser = await chromium.launch({
            channel: process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
          }),
          context = await browser.newContext();
        await context.route("**/*", (r) =>
          r.fulfill({
            contentType: "text/html; charset=utf-8",
            body: '<h1 data-testid="task">T · QSNEW</h1><label>Body<input data-testid="edit-dynamic-new"></label>',
          }),
        );
        const page = await context.newPage();
        const launch = { page, context, close: () => browser.close() };
        launches.push(launch);
        return launch;
      },
      async prepare() {
        return e.build;
      },
      world(browser) {
        const inventory = structuredClone(e.results[0].fixtures);
        inventory.flow.key = "QSNEW";
        inventory.flow.name = "QA new";
        inventory.flow.issues.T = "QSNEW-1";
        inventory.atlas[0].pages = inventory.atlas[0].pages.filter(
          (p: any) => p.id !== "dynamic-old",
        );
        inventory.checks = version ? ["Atlas " + version] : [];
        let ready = false;
        return {
          inventory,
          lastPage: browser.page,
          get ready() {
            return ready;
          },
          async setup() {
            ready = true;
            inventory.flow.cleanup = "Pending";
          },
          async inspectManual() {
            return [];
          },
          async open() {
            opens++;
            inventory.atlas[0].pages.push({ ...dynamic, id: "dynamic-new" });
            await browser.page.goto(
              "https://ap-wiki-dev.web.app/wiki/p/dynamic-new",
            );
            return browser.page;
          },
          owns() {
            return true;
          },
          async allowedPageLink() {
            return undefined;
          },
          async checkRestrictedVisibility() {
            return undefined;
          },
          async cleanup() {
            if (ready) {
              cleanup++;
              ready = false;
            }
            inventory.flow.cleanup = "Verified absent";
          },
        };
      },
    };
  try {
    const driver = await createFlowDriver(
      e,
      dir,
      new AbortController().signal,
      dependencies,
    );
    for (let index = 0; index < 3; index++) await driver.step(index);
    assert.equal((await driver.close()).completed, 3);
    assert.equal(opens, 1);
    assert.equal(cleanup, 1);
    const receipt = JSON.parse(
      await readFile(resolve(dir, "step-2.json"), "utf8"),
    );
    assert.deepEqual(receipt.builds, { flow: e.build, atlas: "v0.1.97" });
    for (const next of ["v0.1.98", undefined]) {
      version = next;
      const stale = await createFlowDriver(
        e,
        resolve(dir, String(next)),
        new AbortController().signal,
        dependencies,
      );
      await assert.rejects(stale.step(0), /Atlas build changed/);
      await stale.close();
    }
    assert.equal(opens, 1);
    assert.equal(cleanup, 3);
    assert.equal(atlasBuild({ checks: [] }), undefined);
    assert.throws(
      () => atlasBuild({ checks: ["Atlas v0.1.97", "Atlas v0.1.98"] }),
      /inconsistent/,
    );
  } finally {
    for (const launch of launches) await launch.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test("recommendation includes observed role actions and finally cleanup without copying private inventory", () => {
  const e = flowReplayExecution();
  e.results[0].fixtures.secret = "NEVER_COPY_SESSION";
  e.results[0].fixtures.checks.push("private login NEVER_COPY_SESSION");
  const prompt = recommendationPrompt(e);
  assert.match(prompt, /"kind":"open","operation":/);
  assert.match(prompt, /"observedCleanup":\{"verified":true/);
  assert.match(prompt, /"cleanup":"Verified absent"/);
  assert.match(prompt, /rebound to freshly observed owned identities/);
  assert.match(prompt, /even when no source cleanup step exists/);
  assert.doesNotMatch(prompt, /NEVER_COPY_SESSION/);
});
test("strict replay validates data, assertions and ordered operations before any trusted step executes", async () => {
  const e = flowReplayExecution(),
    directory = resolve(".local/automation-replay-test", e.id);
  let completed = 0;
  const bridge = await startFlowReplayBridge(
    e,
    new AbortController().signal,
    directory,
    1,
    async () => ({
      async step(index) {
        assert.equal(index, completed);
        completed++;
      },
      async close() {
        return { completed, inventory: e.results[0].fixtures };
      },
    }),
    true,
  );
  const call = (body: any) =>
    fetch(bridge.env.QA_FLOW_REPLAY_URL, {
      method: "POST",
      headers: { Authorization: "Bearer " + bridge.env.QA_FLOW_REPLAY_TOKEN },
      body: JSON.stringify(body),
    });
  try {
    const { id } = await (await call({ action: "start" })).json();
    assert.equal((await call({ action: "step", id, index: 0 })).status, 409);
    for (const mutate of [
      (v: any) => (v.snapshot.steps[0].data = "changed data"),
      (v: any) => (v.snapshot.steps[0].expected = "changed result"),
      (v: any) => (v.plan.steps[0].assertions[0].value = "weakened assertion"),
      (v: any) =>
        v.results[0].replay.events.push({
          kind: "open",
          operation: { role: "editor", item: "T", view: "full" },
        }),
    ]) {
      const changed = structuredClone(e);
      mutate(changed);
      assert.equal(
        (
          await call({
            action: "step",
            id,
            index: 0,
            digest: flowStepDigest(changed, 0),
          })
        ).status,
        409,
      );
    }
    assert.equal(completed, 0);
    assert.equal(
      (
        await call({
          action: "step",
          id,
          index: 0,
          digest: flowStepDigest(e, 0),
          actions: [],
        })
      ).status,
      409,
    );
    for (let index = 0; index < 3; index++)
      assert.equal(
        (
          await call({
            action: "step",
            id,
            index,
            digest: flowStepDigest(e, index),
          })
        ).status,
        200,
      );
    assert.equal((await call({ action: "close", id })).status, 200);
    assert.equal((await bridge.finish()).attempts, 1);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
test("revalidation retains previous verification and review history in distinct artifact namespaces", () => {
  const previous = {
    status: "Passed",
    checks: [{ passed: 3 }],
    validatedAt: "2026-12-24T00:00:00Z",
    filesHash: "original",
  };
  const first = beginValidation(previous, "a".repeat(40), "owner");
  assert.deepEqual(first.history, [previous]);
  const failed = { ...first, status: "Failed" };
  const next = beginValidation(failed, "a".repeat(40), "owner");
  assert.deepEqual(next.history[0], previous);
  assert.equal(next.history[1].status, "Failed");
  assert.equal(next.history[1].reviewedBy, "owner");
  assert.equal(next.history[1].history, undefined);
  assert.notDeepEqual(
    validationArtifactParts(first),
    validationArtifactParts(next),
  );
  assert.deepEqual(validationArtifactParts(previous), []);
  assert.throws(() => validationArtifactParts({ runId: "../private" }));
});
