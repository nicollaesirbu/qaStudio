import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  mkdtemp,
  rm,
  symlink,
  readFile,
  writeFile,
  copyFile,
} from "node:fs/promises";
import { join } from "node:path";
import { tmpdir, homedir } from "node:os";
import { childEnv } from "./codex";
import { requireFlowReplay } from "./automation-replay-contract";

// The workbook is a point-in-time view. The Automation agent must still
// verify the current case, source revision and actual evidence files.
function replayCandidate(r: any) {
  if (r.state !== "completed" || r.verdict !== "Passed") return false;
  try {
    requireFlowReplay(r);
    return r.results.every((s: any) =>
      (s.replay.cleanup ? ["json"] : ["json", "png"]).every((ext) =>
        s.evidence?.includes("step-" + s.step + "." + ext),
      ),
    );
  } catch {
    return false;
  }
}

type Cell = string | number | null;
type Sheet = { name: string; widths: number[]; rows: Cell[][] };
function describe(a: any) {
  const l = a.locator;
  return [a.type, l?.by, l?.value, l?.name, a.value, a.status]
    .filter((v) => v !== undefined)
    .join(" ");
}
function observed(s: any) {
  const failures = (s?.assertions ?? [])
    .filter((a: any) => a.status === "Failed")
    .map(describe);
  const gap = s?.diagnostics?.findLast(
    (v: string) =>
      v.startsWith("Agent explanation") || v.startsWith("Coverage review"),
  );
  return [s?.actual, ...failures, s?.status === "Blocked" ? gap : null]
    .filter(Boolean)
    .join("\n");
}
function status(s: any) {
  return !s || s.actual === "A required earlier step did not pass."
    ? "Not run"
    : s.status;
}
const iso = (date: any) => (date ? new Date(date).toISOString() : null);
export function executionTables(runs: any[], excluded: any[] = []) {
  const results: Sheet = {
    name: "Test results",
    widths: [
      41, 41, 47, 19, 22, 20, 20, 25, 25, 15, 62, 55, 43, 42, 34, 19, 20, 44,
      40, 34,
    ],
    rows: [
      [
        "Run ID",
        "Test Case ID",
        "Title",
        "Requirement ID(s)",
        "Design status",
        "Execution mode",
        "Execution status",
        "Started at (UTC)",
        "Finished at (UTC)",
        "Attempt count",
        "Actual result",
        "Failure or blocker reason",
        "Evidence reference(s)",
        "Created data",
        "Cleanup result",
        "Environment",
        "Build",
        "Target",
        "Functional hash",
        "Browser / viewport",
      ],
    ],
  };
  const steps: Sheet = {
    name: "Step results",
    widths: [41, 41, 14, 14, 49, 55, 58, 20, 25, 50, 41],
    rows: [
      [
        "Run ID",
        "Test Case ID",
        "Attempt",
        "Step number",
        "Action",
        "Expected result",
        "Actual result",
        "Execution status",
        "Timestamp (UTC)",
        "Evidence reference(s)",
        "Execution ID",
      ],
    ],
  };
  const mapping: Sheet = {
    name: "Playwright mapping",
    widths: [41, 14, 23, 40, 58, 32, 55, 35, 57, 33, 24, 42, 45, 14],
    rows: [
      [
        "Test Case ID",
        "Step number",
        "Role / session",
        "Page / control",
        "Observed locator",
        "Locator verification",
        "Assertion",
        "Wait condition",
        "Fixture / test data",
        "Cleanup / reset",
        "Automation readiness",
        "Gap / recommendation",
        "Source reference(s)",
        "Attempt",
      ],
    ],
  };
  const groups = new Map<string, any[]>();
  for (const r of runs) {
    const key = [
      r.case_id,
      r.snapshot.functional_hash,
      r.snapshot.revision,
    ].join("/");
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(r);
  }
  const runId = String(runs[0].snapshot.chatMessage || runs[0].id);
  for (const attempts of groups.values()) {
    const last = attempts.at(-1),
      c = last.snapshot;
    const stop =
      last.results.find((s: any) => s.status === "Failed") ??
      last.results.find((s: any) => s.status === "Blocked");
    const failure = [
      last.reason,
      stop && "Step " + stop.step + " — " + observed(stop),
    ]
      .filter(Boolean)
      .join("\n");
    const data = attempts
      .map((r) => r.results[0]?.fixtures)
      .filter(Boolean)
      .map((f) =>
        [
          f.flow.key,
          ...Object.values(f.flow.issues ?? {}),
          ...(f.atlas ?? []).map((a: any) => a.key),
        ].join(", "),
      )
      .join("\n");
    const env = last.results[0]?.browser;
    results.rows.push([
      runId,
      last.case_id,
      c.title,
      c.source_id,
      "Ready",
      "Formal",
      last.verdict ?? "Not run",
      iso(attempts[0].results[0]?.startedAt),
      iso(last.updated_at),
      attempts.length,
      stop
        ? observed(stop)
        : last.reason || last.results.at(-1)?.actual || "No step observation",
      failure,
      attempts.map((r) => "/api/executions/" + r.id + "/report").join("\n"),
      data,
      attempts.map((r) => r.results[0]?.cleanup ?? "Not recorded").join("\n"),
      last.environment,
      last.build,
      last.target,
      c.functional_hash,
      env
        ? env.name + " " + env.version + " / " + env.viewport
        : "Not captured",
    ]);
    attempts.forEach((r, index) => {
      const first = r.results[0],
        fixture = first?.fixtures,
        candidate = fixture && replayCandidate(r);
      r.snapshot.steps.forEach((source: any, i: number) => {
        const s = r.results.find((s: any) => s.step === i + 1);
        const ref = "/api/executions/" + r.id;
        const evidence = (s?.evidence ?? [])
          .map((file: string) => ref + "/evidence/" + file)
          .join("\n");
        steps.rows.push([
          runId,
          r.case_id,
          index + 1,
          i + 1,
          source.action,
          source.expected,
          observed(s) || r.reason || "No step observation",
          status(s),
          iso(s?.finishedAt),
          evidence,
          r.id,
        ]);
        if (status(s) === "Not run") return;
        const ops = s.operations ?? [],
          locators = [...(s.actions ?? []), ...(s.assertions ?? [])].filter(
            (a) => a.locator,
          );
        const verified = locators.filter(
          (a) => a.matched === 1 || a.observed?.count === 1,
        ).length;
        const ready =
          r.verdict === "Passed" &&
          !fixture &&
          verified === locators.length &&
          verified > 0 &&
          s.evidence?.length === 2;
        mapping.rows.push([
          r.case_id,
          i + 1,
          [...new Set(ops.map((op: any) => op.role))].join(", ") ||
            s.role ||
            (fixture ? "Fixture sessions" : "Browser"),
          ops.map((op: any) => op.view + " " + op.item).join("\n") ||
            s.path ||
            "See step evidence",
          locators.map(describe).join("\n"),
          verified + " of " + locators.length + " matched one element",
          (s.assertions ?? []).map(describe).join("\n"),
          (s.assertions ?? []).map((a: any) => a.type).join(", ") ||
            "No completed assertion",
          source.data,
          first?.cleanup ?? "Not recorded",
          candidate
            ? "Replay candidate"
            : ready
              ? "Ready"
              : "Needs testability",
          candidate
            ? "Verify current source and evidence, then validate with new isolated fixtures."
            : ready
              ? "Verify replay in isolation"
              : fixture
                ? "Reproduce role setup and cleanup. Review the step evidence."
                : "Check the missing or failed observations before replay.",
          ref + "/report",
          index + 1,
        ]);
      });
    });
  }
  for (const c of excluded)
    results.rows.push([
      runId,
      c.id,
      c.title,
      c.source_id,
      "Needs clarification",
      "Formal",
      "Not run",
      null,
      null,
      0,
      "No execution",
      "Resolve the saved clarification before execution.",
      "",
      "",
      "No writes",
      "",
      "",
      "",
      c.functional_hash,
      "",
    ]);
  return [results, steps, mapping];
}

export async function workbook(tables: Sheet[]) {
  return renderWorkbook("execution", tables);
}

export async function renderWorkbook(
  kind: "execution" | "analysis",
  input: unknown,
) {
  const dir = await mkdtemp(join(tmpdir(), "qa-report-"));
  const runtime = join(
    homedir(),
    ".cache/codex-runtimes/codex-primary-runtime/dependencies/node",
  );
  try {
    await symlink(join(runtime, "node_modules"), join(dir, "node_modules"));
    await copyFile(`scripts/${kind}-workbook.mjs`, join(dir, "build.mjs"));
    await writeFile(join(dir, "input.json"), JSON.stringify(input), {
      mode: 0o600,
    });
    await promisify(execFile)(join(runtime, "bin/node"), ["build.mjs"], {
      cwd: dir,
      env: childEnv(),
      timeout: 60000,
    });
    return await readFile(join(dir, "report.xlsx"));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
