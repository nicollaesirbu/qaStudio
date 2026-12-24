import { test } from "node:test";
import assert from "node:assert/strict";
import { membershipTarget } from "./support/atlas-membership";
import { encodeField } from "../server/atlas-fixtures";
const sample = { title: "Owned", section: "", restricted: false };

test("Atlas requires the complete membership set, exact role map and empty watchers before using a fresh space", async () => {
  const changes: Array<(f: Record<string, any>) => void> = [
    (f) => delete f.memberIds,
    (f) => (f.memberIds = encodeField([])),
    (f) =>
      (f.memberIds = encodeField(["fixture-owner-uid", "fixture-owner-uid"])),
    (f) => (f.memberIds = encodeField(["fixture-owner-uid", "unrelated"])),
    (f) => f.memberIds.arrayValue.values.push(encodeField("unrelated")),
    (f) =>
      f.memberIds.arrayValue.values.push(encodeField("fixture-reader-uid")),
    (f) =>
      (f.memberIds.arrayValue.values[1] = {
        stringValue: "fixture-reader-uid",
        integerValue: "4",
      }),
    (f) =>
      (f.roles.mapValue.fields["fixture-reader-uid"] = encodeField("editor")),
    (f) => (f.roles.mapValue.fields.unrelated = encodeField("viewer")),
    (f) => delete f.roles.mapValue.fields["fixture-owner-uid"],
    (f) => (f.watcherIds = encodeField(["unrelated"])),
    (f) => (f.watchers = encodeField({ "fixture-reader-uid": true })),
    (f) => (f.watchedBy = encodeField(["fixture-owner-uid"])),
    (f) => (f.subscriberIds = encodeField(["unrelated"])),
    (f) => (f.followers = encodeField(["unrelated"])),
    (f) => (f.watcherIds = { arrayValue: { values: null } }),
  ];
  for (const mutate of changes) {
    const { atlas, writes, checks, records, checkpoints } =
      membershipTarget(mutate);
    await assert.rejects(
      atlas.prepare([sample], new AbortController().signal),
      /Atlas isolation check failed/,
    );
    assert.deepEqual(writes, ["spaces"]);
    assert.equal(checks.length, 1);
    assert.match(checks[0], /membership verification failed/);
    assert.doesNotMatch(
      checkpoints.join(""),
      /unrelated|fixture-owner-uid|fixture-reader-uid|QA-only membership verified/,
    );
    await atlas.cleanup();
    assert.equal(records.size, 0);
    assert.equal(atlas.spaces[0].cleanup, "Verified absent");
  }
});

test("QA-only proof distinguishes viewer, editor and private spaces without claiming notification settings", async () => {
  for (const secondEditor of [false, true]) {
    const { atlas, checks, records, writes, checkpoints } = membershipTarget(
      (f) => {
        f.memberIds.arrayValue.values.reverse();
        f.watcherIds = { arrayValue: {} };
        f.watchers = encodeField({});
        f.watchList = encodeField([]);
        f.subscribers = { mapValue: {} };
      },
    );
    await atlas.prepare(
      [sample, { ...sample, restricted: true, title: "Restricted" }],
      new AbortController().signal,
      { secondEditor },
    );
    assert.deepEqual(writes, ["spaces", "pages", "spaces", "pages"]);
    assert.equal(checks.length, 2);
    assert.match(
      checks[0],
      secondEditor ? /admin and editor/ : /admin and viewer/,
    );
    assert.match(checks[1], /admin alone/);
    for (const [i, check] of checks.entries()) {
      assert.ok(check.includes(atlas.spaces[i].key));
      assert.match(
        check,
        /QA-only membership verified.*Exact memberIds and roles.*No populated watcher/,
      );
      assert.doesNotMatch(
        check,
        /suppress|notif|fixture-owner-uid|fixture-reader-uid/i,
      );
      assert.ok(
        checkpoints
          .map((s) => JSON.parse(s))
          .some(
            (s) => s.checks.includes(check) && s.atlas[i].pages.length === 0,
          ),
      );
    }
    await atlas.cleanup();
    assert.equal(records.size, 0);
  }
});

test("a restricted space cannot include the second account and an empty space cannot skip readback", async () => {
  for (const emptySpace of [false, true]) {
    const { atlas, writes } = membershipTarget((f) =>
      f.memberIds.arrayValue.values.push(encodeField("fixture-reader-uid")),
    );
    await assert.rejects(
      atlas.prepare(
        emptySpace ? [] : [{ ...sample, restricted: true }],
        new AbortController().signal,
        { emptySpace },
      ),
      /memberIds/,
    );
    assert.deepEqual(writes, ["spaces"]);
    await atlas.cleanup();
  }
});
