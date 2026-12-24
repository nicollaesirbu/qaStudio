import { test } from "node:test";
import assert from "node:assert/strict";
import { explicitWikiRecipe, wikiInstruction } from "../server/wiki-decisions";
import { permittedOperation, validateRecipe } from "../server/executor-world";
import { ownSteps, empty, below } from "./support/wiki-page-comments";
test("page comments require a matching creation instruction and immutable account, role and text", () => {
  for (const remove of [true, false]) {
    const [first, ...steps] = ownSteps(remove),
      cfg = explicitWikiRecipe(first);
    assert.ok(cfg?.initialComment);
    assert.deepEqual(validateRecipe(JSON.stringify(cfg), first), cfg);
    assert.throws(() => validateRecipe(JSON.stringify(cfg), empty));
    assert.throws(() =>
      validateRecipe(
        JSON.stringify({
          ...cfg,
          initialComment: { ...cfg.initialComment, text: "Other" },
        }),
        first,
      ),
    );
    for (const invalid of [
      {
        data: first.data.replace(
          "QA-only membership verified",
          "suppressed real notifications",
        ),
      },
      { data: first.data.replace('as "QA Editor"', 'as "QA Reader"') },
      { expected: first.expected + " Verify external delivery." },
    ])
      assert.equal(explicitWikiRecipe({ ...first, ...invalid }), undefined);
    for (const source of steps) {
      assert.equal(wikiInstruction([empty, source], 1, "Owned", []), undefined);
      assert.equal(
        wikiInstruction([ownSteps(!remove)[0], source], 1, "Owned", []),
        undefined,
      );
    }
  }
});
test("edit, deletion and article placement guard the exact input, outcome, account and duplicate requests", () => {
  for (const [first, ...rest] of [
    ownSteps(true),
    ownSteps(false),
    [empty, ...below],
  ]) {
    assert.ok(wikiInstruction([first], 0, "Owned", []));
    for (const source of rest) {
      const steps = [first, source];
      const instruction = wikiInstruction(steps, 1, "Owned", []);
      assert.ok(instruction && "open" in instruction, source.action);
      const op = instruction.open;
      assert.equal(permittedOperation(op, source, []), true);
      assert.equal(permittedOperation(op, source, [op]), false);
      for (const change of [
        {
          role:
            op.role === "editor" ? ("reader" as const) : ("editor" as const),
        },
        { item: "Other" },
        { text: "Unexpected" },
        { target: "Foreign" },
      ])
        assert.equal(
          permittedOperation({ ...op, ...change }, source, []),
          false,
        );
      const checked = wikiInstruction(steps, 1, "Owned", [
        { kind: "open", operation: op },
      ]);
      assert.ok(
        checked && "assertions" in checked && checked.assertions.length > 0,
      );
      assert.equal(checked.expected, source.expected);
      for (const invalid of [
        { data: source.data + " Then delete everything." },
        { expected: source.expected + " Confirm delivery." },
        { action: "Do not " + source.action },
      ]) {
        assert.equal(
          wikiInstruction([first, { ...source, ...invalid }], 1, "Owned", []),
          undefined,
        );
      }
    }
  }
});
