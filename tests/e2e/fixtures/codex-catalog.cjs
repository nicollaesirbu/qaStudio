#!/usr/bin/env node
// External Codex catalog fixture. QA Studio's API and persistence stay real.
const { createInterface } = require("node:readline");
if (process.argv.includes("login")) {
  console.log("Logged in using ChatGPT");
  process.exit(0);
}
if (process.argv.includes("exec")) {
  let input = "";
  process.stdin.on("data", (chunk) => (input += chunk));
  process.stdin.on("end", () => {
    if (input.startsWith("QA Studio coverage check.")) {
      console.log(
        JSON.stringify({
          type: "item.completed",
          item: {
            type: "agent_message",
            text: JSON.stringify({ covered: true }),
          },
        }),
      );
      return;
    }
    if (input.startsWith("QA Studio live browser turn.")) {
      const { current, completed, dom, context } = JSON.parse(
        input.split("Observation JSON:\n")[1],
      );
      const button = dom.find(
        (el) => el.tag === "button" && el.text === current.action,
      );
      const click = (name) => ({
        type: "click",
        locator: { by: "role", value: "button", name },
      });
      const decision =
        current.action === "Recover search" && process.argv.includes("--image")
          ? !completed.length
            ? {
                script: [
                  {
                    type: "fill",
                    locator: { by: "label", value: "Search work items" },
                    value: "T-OPEN",
                  },
                  click("Open"),
                ],
              }
            : completed.length === 2
              ? context.diagnostics.some((d) => d.includes("dialog blocks"))
                ? { action: click("Confirm") }
                : { action: click("Background") }
              : !context.diagnostics.some((d) =>
                    d.includes("Ambiguous assertion locator"),
                  )
                ? {
                    expected: current.expected,
                    assertions: [
                      {
                        type: "visible",
                        locator: { by: "text", value: current.expected },
                      },
                    ],
                  }
                : {
                    expected: current.expected,
                    assertions: [
                      {
                        type: "visible",
                        locator: {
                          by: "role",
                          value: "heading",
                          name: "Search result",
                        },
                      },
                      {
                        type: "text",
                        locator: { by: "testId", value: "result" },
                        value: current.expected,
                      },
                    ],
                  }
          : current.action === "Invalid"
            ? { verdict: "Passed" }
            : button && !completed.length
              ? {
                  action: {
                    type: "click",
                    locator: { by: "role", value: "button", name: button.text },
                  },
                }
              : completed.length && dom.some((el) => el.testId === "result")
                ? {
                    expected: current.expected,
                    assertions: [
                      {
                        type: "text",
                        locator: { by: "testId", value: "result" },
                        value: current.expected,
                      },
                    ],
                  }
                : { blocked: "precondition" };
      console.log(
        JSON.stringify({
          type: "item.completed",
          item: { type: "agent_message", text: JSON.stringify(decision) },
        }),
      );
      return;
    }
    const history = JSON.parse(
      input.split("Conversation (JSON):\n")[1].split("\nReturn ONLY")[0],
    );
    const message = history.at(-1).body;
    const result = message.includes("malformed")
      ? "invalid JSON"
      : JSON.stringify({
          message:
            message === "Check conversation"
              ? "Earlier markers: " +
                history
                  .slice(0, -1)
                  .filter((turn) => turn.body.includes("old-marker")).length +
                ". Current story attached: " +
                history.some((turn) =>
                  turn.body.startsWith("Attached Flow sources,"),
                )
              : message.includes("renamed") &&
                  history.some(
                    (turn) =>
                      turn.body.includes("The correct specification opens") &&
                      turn.body.includes("omittedCases") &&
                      !turn.body.includes("Private scenario"),
                  )
                ? "Reviewed the saved specification steps."
                : "Review the clear scenario and the unresolved empty state.",
          cases: [
            {
              title: message.includes("renamed")
                ? "Renamed specification case"
                : 'Open "linked", specification',
              criterion: "A task links to its specification.",
              needsClarification: false,
              steps: [
                {
                  action: "Open a task with a linked specification",
                  data: "Task in the selected project",
                  expected: "The specification link is visible",
                },
                {
                  action: "Open the specification",
                  data: "Linked page",
                  expected: "The correct specification opens",
                },
              ],
            },
            {
              title: "Task without a specification",
              criterion: "Empty state is unspecified.",
              clarification:
                "What should a task without a linked specification show?",
              needsClarification: true,
              steps: [
                {
                  action: "Open an unlinked task",
                  data: "No linked pages",
                  expected:
                    "Needs clarification: the empty-state presentation is unspecified",
                },
              ],
            },
          ],
        });
    console.log(
      JSON.stringify({
        type: "item.completed",
        item: { type: "agent_message", text: result },
      }),
    );
    console.log(
      JSON.stringify({ type: "turn.completed", usage: { output_tokens: 100 } }),
    );
  });
} else if (!process.argv.includes("app-server")) process.exit(2);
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
if (process.argv.includes("app-server"))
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
