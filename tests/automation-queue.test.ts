import { test } from "node:test";
import assert from "node:assert/strict";
import {
  nextAutomation,
  type AutomationSlot,
} from "../server/automation-queue";
const job = (
  id: string,
  state: string,
  opts: Partial<AutomationSlot> = {},
): AutomationSlot => ({
  id,
  case_id: id,
  state,
  owned: true,
  replay: true,
  ...opts,
});
test("two verified validation slots and one local writer exclude overlapping cases", () => {
  const active = job("a", "validating");
  const second = job("b", "queued_validate");
  const third = job("c", "queued_validate");
  const writing = job("d", "generating");
  const commit = job("e", "queued_commit");
  assert.equal(
    nextAutomation(
      [active, writing],
      [commit, job("duplicate", "queued_validate", { case_id: "a" }), second],
    ),
    second,
  );
  assert.equal(
    nextAutomation(
      [active, { ...second, state: "validating" }],
      [third, commit],
    ),
    commit,
  );
  assert.equal(
    nextAutomation(
      [active, { ...second, state: "validating" }, writing],
      [third, commit],
    ),
    undefined,
  );
  assert.equal(nextAutomation([writing], [commit]), undefined);
  assert.equal(
    nextAutomation([active], [job("dup", "queued_commit", { case_id: "a" })]),
    undefined,
  );
});
test("unowned, unversioned and remote work is exclusive and cannot be starved", () => {
  const queued = job("pending", "queued_validate");
  for (const pending of [
    job("p", "queued_push"),
    job("t", "queued", { owned: false }),
    job("o", "queued_validate", { replay: false }),
  ]) {
    assert.equal(nextAutomation([], [pending, queued]), pending);
    assert.equal(
      nextAutomation([job("a", "validating")], [pending, queued]),
      undefined,
    );
  }
  for (const active of [
    job("p", "pushing"),
    job("t", "generating", { owned: false }),
    job("o", "validating", { replay: false }),
  ])
    assert.equal(nextAutomation([active], [queued]), undefined);
});
