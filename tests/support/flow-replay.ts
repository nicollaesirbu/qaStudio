import { randomUUID } from "node:crypto";
export function flowReplayExecution() {
  const id = randomUUID(),
    caseId = randomUUID();
  const steps = [
    {
      action: "Prepare isolated task and Wiki fixtures",
      data: "T, Page",
      expected: "The owned task is ready",
    },
    {
      action: "Open the reader task",
      data: "T",
      expected: "The reader sees the task",
    },
    {
      action: "Clean up isolated fixtures",
      data: "Remove only resources created for this case",
      expected: "Fixtures are removed",
    },
  ];
  const recipe = {
    tasks: ["T"],
    pages: [
      {
        title: "Page",
        section: "",
        restricted: false,
        relation: "none",
        task: "T",
      },
    ],
  };
  const inventory = {
    flow: {
      key: "QSOLD",
      name: "QA old",
      attempted: true,
      issues: { T: "QSOLD-1" },
      cleanup: "Verified absent",
    },
    atlas: [
      {
        id: "space-old",
        key: "space-key-old",
        name: "Space old",
        cleanup: "Verified absent",
        pages: [
          { id: "page-old", title: "Page", section: "", restricted: false },
        ],
      },
    ],
    checks: [],
    browserChecks: [],
  };
  const assertion = {
    type: "text",
    locator: { by: "testId", value: "task" },
    value: "T · QSOLD",
  };
  const plan = {
    steps: steps.map((s, i) => ({
      step: i + 1,
      expected: s.expected,
      dependsOn: i ? [i] : [],
      blockedReason: "",
      actions: [],
      assertions: i === 2 ? [] : [assertion],
    })),
  };
  const open = { role: "reader", view: "full", item: "T" };
  const results = steps.map((s, i) => ({
    step: i + 1,
    expected: s.expected,
    status: "Passed",
    actions: [],
    assertions:
      i === 2
        ? [
            {
              type: "ownedResourcesAbsent",
              observed: inventory,
              status: "Passed",
            },
          ]
        : [{ ...assertion, status: "Passed", observed: { text: "T · QSOLD" } }],
    operations: i === 1 ? [open] : [],
    replay: {
      version: 1,
      events: i === 1 ? [{ kind: "open", operation: open }] : [],
      ...(i === 0 ? { recipe } : {}),
      ...(i === 2 ? { cleanup: true } : {}),
    },
    evidence:
      i === 2 ? ["step-3.json"] : [`step-${i + 1}.png`, `step-${i + 1}.json`],
    ...(i === 0
      ? {
          fixtures: inventory,
          cleanup: "Owned resources removed or no writes made",
        }
      : {}),
  }));
  return {
    id,
    case_id: caseId,
    user_id: "owner",
    project: "FL",
    state: "completed",
    verdict: "Passed",
    target: "https://intra-hub-dev.web.app/",
    environment: "QA",
    build: "fixture-v1",
    snapshot: {
      id: caseId,
      source_id: "FL-901",
      source_revision: "1",
      revision: 1,
      title: "Wiki role replay",
      functional_hash: "functional-v1",
      steps,
    },
    plan,
    results,
  } as any;
}
