import { test } from "node:test";
import assert from "node:assert/strict";
import { explicitWikiRecipe, wikiInstruction } from "../server/wiki-decisions";
import { permittedOperation, validateRecipe } from "../server/executor-world";
import { isolatedPrerequisite } from "../server/isolated-prerequisites";
import { connectionSetup, reconnectState } from "../server/wiki-connection";
import { online, offline, merge, readSetup } from "./support/wiki-connection";

test("reconnection diagnostics distinguish order from missing, unknown or duplicated content and omit untrusted text", () => {
  const required = ["B connected", "Baseline", "A local"];
  assert.deepEqual(reconnectState(required, required, 1), {
    paragraphs: 3,
    order: required,
    exactCounts: [1, 1, 1],
    comparison: "exact",
    peerCursors: 1,
  });
  const swapped = [required[0], required[2], required[1]];
  assert.deepEqual(reconnectState(swapped, required, 0), {
    paragraphs: 3,
    order: swapped,
    exactCounts: [1, 1, 1],
    comparison: "same paragraphs in a different order",
    peerCursors: 0,
  });
  const unknown = reconnectState(
    ["B connected", "B connected", "unexpected personal text"],
    required,
    2,
  );
  assert.deepEqual(unknown.exactCounts, [2, 0, 0]);
  assert.equal(unknown.comparison, "different paragraph count or text");
  assert.ok(!JSON.stringify(unknown).includes("personal"));
  assert.equal(
    reconnectState(["B connected", "Baseline ", "A local"], required, 1)
      .comparison,
    "different paragraph count or text",
  );
  assert.deepEqual(
    reconnectState(["Baseline"], required, 1).exactCounts,
    [0, 1, 0],
  );
});

test("only explicit roles, network control and exact owned text grant access to connection actions", () => {
  for (const steps of [online, offline, merge(false), merge(true)]) {
    const initial = steps[0];
    const cfg = explicitWikiRecipe(initial);
    assert.ok(cfg?.connection);
    assert.equal(isolatedPrerequisite(initial), undefined);
    assert.deepEqual(validateRecipe(JSON.stringify(cfg), initial), cfg);
    for (const altered of [
      { pages: [{ ...cfg.pages[0], content: "News" }] },
      { pages: [{ ...cfg.pages[0], restricted: true }] },
      { secondEditor: true },
      { connection: { ...cfg.connection, append: "extra" } },
    ])
      assert.throws(() =>
        validateRecipe(JSON.stringify({ ...cfg, ...altered }), initial),
      );
  }
  for (const altered of [
    { ...readSetup, data: readSetup.data + " Force a merge failure." },
    { ...readSetup, data: readSetup.data.replace("Author A", "Colleague B") },
    {
      ...readSetup,
      data: readSetup.data.replace(
        "QA-only membership verified",
        "unverified membership",
      ),
    },
    {
      ...merge(true)[0],
      expected: merge(true)[0].expected.replace("B connected", "A local"),
    },
    {
      ...merge(true)[0],
      expected: merge(true)[0].expected.replace("B connected", "Baseline"),
    },
    {
      ...merge(true)[0],
      data: merge(true)[0].data.replace(
        "reader with edit permission",
        "reader without edit permission",
      ),
    },
  ]) {
    assert.equal(connectionSetup(altered), undefined);
    assert.match(isolatedPrerequisite(altered) ?? "", /connectivity/);
    assert.equal(explicitWikiRecipe(altered), undefined);
  }
});

test("replay binds each actor, input, order and expected state in both reconnect variants", () => {
  for (const steps of [online, offline, merge(true), merge(false)]) {
    const plan = steps.map((step, i) => {
      const first = wikiInstruction(steps, i, "Owned", []);
      if (!i) {
        assert.ok(first && "assertions" in first);
        return "setup";
      }
      assert.ok(first && "open" in first, step.action);
      const op = first.open;
      assert.ok(permittedOperation(op, step, []));
      assert.equal(
        permittedOperation(
          { ...op, role: op.role === "editor" ? "reader" : "editor" },
          step,
          [],
        ),
        false,
      );
      const events = [{ kind: "open", operation: op }];
      const next = wikiInstruction(steps, i, "Owned", events);
      assert.ok(next && "assertions" in next && next.assertions.length);
      assert.equal(next.expected, step.expected);
      assert.equal(
        wikiInstruction(steps, i, "Owned", events.concat(events)),
        undefined,
      );
      for (const altered of [
        { expected: step.expected + " Check local persistence." },
        { action: "Do not " + step.action },
        { data: step.data + " Change Session B." },
      ])
        assert.equal(
          wikiInstruction(
            steps.map((s, j) => (i === j ? { ...s, ...altered } : s)),
            i,
            "Owned",
            [],
          ),
          undefined,
        );
      return op.view;
    });
    assert.deepEqual(
      plan,
      steps === online
        ? ["setup", "openSession"]
        : steps === offline
          ? ["setup", "openSession", "disconnectA"]
          : [
              "setup",
              "openSession",
              "openSession",
              "disconnectA",
              "appendOffline",
              "prependOnline",
              "reconnectA",
              ...(steps.length === 8 ? ["reloadPeer"] : []),
            ],
    );
  }
});
