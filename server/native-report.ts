import { readFile, readdir, stat } from "node:fs/promises";
import { resolve } from "node:path";
import { confinedFile } from "./native-evidence";
import { safeMessage } from "./mobile-domain";
import { validateNativeReport, type NativeCase } from "./native-domain";
export async function boundedRead(
  root: string,
  file: string,
  max = 64 * 1024 * 1024,
) {
  const full = await confinedFile(root, file);
  if ((await stat(full)).size > max)
    throw Error("Native report exceeds limit.");
  return readFile(full, "utf8");
}
export async function readNativeReport(
  root: string,
  runName: string,
  platform: string,
  exitCode: number | null,
  readTrx: (xml: string) => any,
  expectedRerun: string[] = [],
) {
  const readProblems: string[] = [];
  let summary: any = {},
    parsed: any = { records: new Map() };
  try {
    summary = JSON.parse(
      await boundedRead(root, resolve(root, "execution-summary.json"), 4e6),
    );
  } catch {
    readProblems.push("Runner summary is missing or invalid.");
  }
  try {
    parsed = readTrx(await boundedRead(root, resolve(root, "results.trx")));
  } catch {
    readProblems.push("TRX is missing or invalid; no test result inferred.");
  }
  const results: NativeCase[] = [];
  const evidence: { path: string; testName?: string }[] = [];
  for (const record of parsed.records.values()) {
    const method = record.definition.getElementsByTagName("TestMethod")[0];
    const message = Array.from(
      record.result.getElementsByTagName("Message") as any[],
    )
      .map((n: any) => n.textContent)
      .join("\n");
    results.push({
      id: record.id,
      fullName: record.fullName,
      fixture: method?.getAttribute("className") || "",
      status:
        record.status === "Connection"
          ? "Blocked"
          : record.outcome === "Passed"
            ? "Passed"
            : record.outcome === "Failed"
              ? "Failed"
              : record.outcome === "NotExecuted"
                ? "Skipped"
                : "Blocked",
      message: safeMessage(message),
      duration: record.result.getAttribute("duration") || "",
    });
    for (const node of Array.from(
      record.result.getElementsByTagName("ResultFile") as any[],
    )) {
      const resultBase = resolve(
        root,
        "artifacts/vstest",
        record.deploymentRoot,
        "In",
        record.result.getAttribute("relativeResultsDirectory") ||
          record.result.getAttribute("executionId"),
      );
      evidence.push({
        path: resolve(resultBase, (node as any).getAttribute("path")),
        testName: record.fullName,
      });
    }
  }
  let discovered: string[] = [];
  try {
    discovered = (
      await boundedRead(root, resolve(root, "requested-tests.txt"), 4e6)
    )
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
  } catch {
    readProblems.push("Test discovery inventory is missing or invalid.");
  }
  const expected = [
    ...new Set([
      ...discovered,
      ...(summary.prerequisiteSelection?.addedPrerequisites || []),
    ]),
  ];
  const problems = validateNativeReport(
    summary,
    results,
    expected,
    exitCode,
    runName,
    platform,
  );
  problems.push(...readProblems);
  if (parsed.aborted)
    problems.push("TRX reports an aborted/infrastructure-failed run.");
  if (
    expectedRerun.length &&
    JSON.stringify(
      [
        ...new Set([
          ...expectedRerun,
          ...(summary.prerequisiteSelection?.addedPrerequisites || []),
        ]),
      ].sort(),
    ) !== JSON.stringify(results.map((r) => r.fullName).sort())
  )
    problems.push(
      "Rerun results differ from the reviewed failed fixture groups.",
    );
  for (const name of [
    "results.trx",
    "execution-summary.json",
    "console.log",
    "runner.log",
    "adb-logcat.txt",
  ]) {
    try {
      await stat(resolve(root, name));
      evidence.push({ path: resolve(root, name) });
    } catch {}
  }
  const allure = resolve(root, "allure-results");
  for (const name of (await readdir(allure).catch(() => []))
    .filter((n) => n.endsWith("-result.json"))
    .slice(0, 20000)) {
    try {
      const data = JSON.parse(
        await boundedRead(root, resolve(allure, name), 4e6),
      );
      const walk = (o: any, depth = 0) => {
        if (depth > 20) return;
        for (const a of o.attachments || [])
          if (typeof a.source === "string")
            evidence.push({
              path: resolve(allure, a.source),
              testName: data.fullName,
            });
        for (const step of o.steps || []) walk(step, depth + 1);
      };
      walk(data);
    } catch {
      problems.push("An Allure result attachment index could not be read.");
    }
  }
  for (const path of summary.videoRecording?.paths || [])
    if (typeof path === "string") evidence.push({ path: resolve(root, path) });
  return {
    results,
    problems,
    evidence,
    runName,
    frameworkRunId: String(summary.runId || ""),
    applicationBuild: summary.applicationBuild,
    startedAt: summary.startedAt,
    endedAt: summary.endedAt,
  };
}
