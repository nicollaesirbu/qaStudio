#!/usr/bin/env node
// External Codex catalog fixture. QA Studio's API and persistence stay real.
const { createInterface } = require("node:readline");
if (process.argv.includes("login")) {
  console.log("Logged in using ChatGPT");
  process.exit(0);
}
if (!process.argv.includes("app-server")) process.exit(2);
const models = [
  [
    "fixture-standard",
    "Fixture Standard",
    ["low", "medium", "high"],
    "low",
    true,
  ],
  [
    "fixture-advanced",
    "Fixture Advanced",
    ["low", "medium", "high"],
    "medium",
    false,
  ],
  ["fixture-limited", "Fixture Limited", ["low"], "low", false],
].map(([model, displayName, efforts, defaultReasoningEffort, isDefault]) => ({
  model,
  displayName,
  defaultReasoningEffort,
  isDefault,
  supportedReasoningEfforts: efforts.map((reasoningEffort) => ({
    reasoningEffort,
  })),
}));
createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.method === "initialize")
    console.log(JSON.stringify({ id: request.id, result: {} }));
  if (request.method === "model/list")
    console.log(
      JSON.stringify({
        id: request.id,
        result: { data: models, nextCursor: null },
      }),
    );
});
