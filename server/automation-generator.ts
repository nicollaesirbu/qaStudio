import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import {
  usesFlowReplay,
  requireFlowReplay,
} from "./automation-replay-contract";
import { canonical, digest } from "./automation-contract";
import type { Plan } from "./execution-plan";
const template = (name: string) =>
  readFile(
    new URL("./automation-template/" + name + ".ts.txt", import.meta.url),
    "utf8",
  );
export async function scaffold() {
  const files: Record<string, string> = {
    ".gitignore": "node_modules\n.artifacts/\n.env\n*.log\n",
    "package.json":
      JSON.stringify(
        {
          name: "qa-studio-generated-tests",
          private: true,
          type: "module",
          scripts: { test: "playwright test", check: "tsc --noEmit" },
          devDependencies: {
            "@playwright/test": "1.66.1",
            "@types/node": "24.10.1",
            typescript: "5.9.3",
          },
        },
        null,
        2,
      ) + "\n",
    "tsconfig.json":
      JSON.stringify(
        {
          compilerOptions: {
            target: "ES2022",
            module: "ESNext",
            moduleResolution: "Bundler",
            strict: true,
            noEmit: true,
            skipLibCheck: true,
            esModuleInterop: true,
            types: ["node"],
          },
          include: ["tests", "src", "playwright.config.ts"],
        },
        null,
        2,
      ) + "\n",
    "playwright.config.ts": await template("config"),
    "src/page_objects/recorded-page.ts": await template("page"),
    "src/fixtures/test.ts": await template("fixture"),
    "README.md":
      "# QA Studio generated browser tests\n\nGenerated from reviewed Passed executor plans. Run `npm ci` and `npm run check`, then set QA_TARGET_URL to the verified test environment and run `npm test`. Authentication may use a private QA_AUTH_STATE file; never commit credentials or session files. A fresh browser context is created per test. Shared server-side data requires a project-specific isolation and cleanup adapter. No automatic repair, expectation changes, retries, PR creation or merging.\n",
    ".qa-studio.json":
      JSON.stringify({ adapter: "recorded-playwright-v1", version: 1 }) + "\n",
  };
  return files;
}
export function generateCase(
  e: any,
  plan: Plan,
  category: string,
  evidence: any[],
) {
  if (!/^[a-z][a-z0-9-]{0,39}$/.test(category))
    throw Error("Invalid functional category");
  const id = e.case_id.replaceAll("-", "");
  const dataPath = `src/test-data/${id}.ts`,
    specPath = `tests/${category}/${id}.spec.ts`;
  const flow = usesFlowReplay(e);
  if (flow) requireFlowReplay(e);
  const data = {
    sourceSteps: e.snapshot.steps,
    plan: plan.steps,
    ...(flow
      ? {
          adapter: "flow-atlas-host-v1",
          replay: e.results.map((r: any) => r.replay),
        }
      : {}),
  };
  const spec = [
    `import { test } from '../../src/fixtures/${flow ? "flow-atlas-contract" : "test"}';`,
    `import { data } from '../../src/test-data/${id}';`,
    `test(${JSON.stringify(e.snapshot.title + " [" + e.case_id + "]")}, async ({ ${flow ? "flow" : "recorded"} }, testInfo) => {`,
    `  testInfo.annotations.push({type:'case',description:${JSON.stringify(e.case_id)}},{type:'execution',description:${JSON.stringify(e.id)}},{type:'functional-version',description:${JSON.stringify(e.snapshot.functional_hash)}});`,
    ...(flow ? [`  test.setTimeout(600000);`] : []),
    ...plan.steps.flatMap((s, i) => [
      `  await test.step(${JSON.stringify(String(s.step) + ". " + e.snapshot.steps[i].action)}, async () => {`,
      ...(flow
        ? [
            `    await flow.step(${i}, { sourceStep: data.sourceSteps[${i}], plan: data.plan[${i}], replay: data.replay[${i}] });`,
          ]
        : [
            ...s.actions.map(
              (_, j) =>
                `    await recorded.action(data.plan[${i}].actions[${j}]);`,
            ),
            ...s.assertions.map(
              (_, j) =>
                `    await recorded.assertion(data.plan[${i}].assertions[${j}]);`,
            ),
          ]),
      "  });",
    ]),
    "});",
    "",
  ].join("\n");
  const provenance = {
    adapter: flow ? "flow-atlas-host-v1" : "recorded-playwright-v1",
    caseId: e.case_id,
    project: e.project,
    sourceId: e.snapshot.source_id,
    sourceRevision: e.snapshot.source_revision,
    caseRevision: e.snapshot.revision,
    functionalHash: e.snapshot.functional_hash,
    executionId: e.id,
    build: e.build,
    environment: e.environment,
    category,
    steps: plan.steps.map((s) => ({
      step: s.step,
      expected: s.expected,
      actions: s.actions.length,
      assertions:
        e.results[s.step - 1]?.assertions?.length ?? s.assertions.length,
      ...(flow
        ? {
            roleOperations: e.results[s.step - 1].operations?.length ?? 0,
            cleanup: !!e.results[s.step - 1].replay.cleanup,
          }
        : {}),
    })),
    planHash: digest(canonical(plan)),
    ...(flow
      ? { stepContractVersion: 1, replayHash: digest(canonical(data.replay)) }
      : {}),
    evidence,
  };
  return {
    files: {
      ...(flow
        ? {
            ["docs/flow-atlas-replay.md"]: readFileSync(
              new URL(
                "./automation-template/flow-replay.md.txt",
                import.meta.url,
              ),
              "utf8",
            ),
            ["src/fixtures/flow-atlas-contract.ts"]: readFileSync(
              new URL(
                "./automation-template/flow-contract-fixture.ts.txt",
                import.meta.url,
              ),
              "utf8",
            ),
          }
        : {}),
      [dataPath]:
        "export const data = " + JSON.stringify(data, null, 2) + ";\n",
      [specPath]: spec,
      [`coverage/${id}.json`]: JSON.stringify(provenance, null, 2) + "\n",
    } as Record<string, string>,
    specPath,
    provenance,
  };
}
export function verifyReport(report: any, expected: number) {
  const stats = report?.stats;
  const tests: any[] = [];
  const visit = (suite: any) => {
    for (const spec of suite.specs || [])
      for (const t of spec.tests || []) tests.push(t);
    for (const child of suite.suites || []) visit(child);
  };
  for (const s of report?.suites || []) visit(s);
  if (
    !stats ||
    stats.expected !== expected ||
    stats.unexpected !== 0 ||
    stats.skipped !== 0 ||
    stats.flaky !== 0 ||
    report.errors?.length ||
    tests.length !== expected ||
    tests.some(
      (t) =>
        t.expectedStatus !== "passed" ||
        t.status !== "expected" ||
        t.results?.length !== 1 ||
        t.results[0].status !== "passed",
    )
  )
    throw Error("Generated tests did not all pass without retries or skips.");
  return { passed: expected, failed: 0, skipped: 0, retries: 0 };
}
