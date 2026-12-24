import { test } from "node:test";
import assert from "node:assert/strict";
import { clearContextInput } from "../server/chat-context";

test("context reset accepts general agents and individual story stages with exact message IDs", () => {
  for (const agent of ["analysis", "executor", "automation", "regression"]) {
    const request = { agent, lastMessageId: "9007199254740993" };
    assert.deepEqual(clearContextInput.parse(request), request);
    assert.equal(
      clearContextInput.safeParse({ ...request, storyId: "FL-35" }).success,
      agent !== "regression",
    );
  }
});

test("context reset rejects ambiguous scopes, actor overrides and missing or invalid IDs", () => {
  for (const invalid of [
    { agent: "all" },
    { storyId: "" },
    { storyId: null },
    { storyId: "*" },
    { user: "other" },
    { lastMessageId: undefined },
    { lastMessageId: "0" },
    { lastMessageId: 2 },
  ])
    assert.equal(
      clearContextInput.safeParse({
        agent: "analysis",
        lastMessageId: "1",
        ...invalid,
      }).success,
      false,
    );
});
