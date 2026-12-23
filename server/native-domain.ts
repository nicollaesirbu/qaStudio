import { z } from "zod";
export const nativeStart = z
  .object({
    preparationJobId: z.string().uuid(),
    platform: z.enum(["Android", "IOS"]),
    deviceId: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/),
    reruns: z.number().int().min(0).max(5).default(0),
    acceptReset: z.literal(true),
    reviewed: z.literal(true),
    requestKey: z.string().uuid(),
  })
  .strict();
export type NativeCase = {
  id: string;
  fullName: string;
  fixture: string;
  status: "Passed" | "Failed" | "Blocked" | "Skipped";
  message: string;
  duration: string;
};
export function nativeAggregate(attempts: { results: NativeCase[] }[]) {
  const rows = new Map<
    string,
    NativeCase & { recovered: boolean; history: any[] }
  >();
  for (const [index, a] of attempts.entries())
    for (const result of a.results) {
      const previous = rows.get(result.fullName);
      const history = [
        ...(previous?.history || []),
        { ...result, attempt: index + 1 },
      ];
      const status =
        ["Blocked", "Skipped"].includes(result.status) &&
        previous?.status === "Failed"
          ? "Failed"
          : result.status;
      rows.set(result.fullName, {
        ...result,
        status,
        history,
        recovered:
          status === "Passed" && history.some((h) => h.status === "Failed"),
      });
    }
  const all = [...rows.values()];
  const count = (status: string) =>
    all.filter((r) => r.status === status).length;
  const summary = {
    total: all.length,
    executed: count("Passed") + count("Failed"),
    passed: count("Passed"),
    failed: count("Failed"),
    blocked: count("Blocked"),
    skipped: count("Skipped"),
    recovered: all.filter((r) => r.recovered).length,
    attempts: attempts.length,
  };
  const verdict = summary.failed
    ? "Failed"
    : summary.blocked || !summary.executed
      ? "Blocked"
      : summary.recovered
        ? "Passed with reruns"
        : summary.skipped
          ? "Passed with omissions"
          : "Passed";
  return { rows: all, summary, verdict };
}
export function failedFixtureSelection(attempts: { results: NativeCase[] }[]) {
  const all = nativeAggregate(attempts).rows;
  const fixtures = [
    ...new Set(all.filter((r) => r.status === "Failed").map((r) => r.fixture)),
  ].sort();
  for (const fixture of fixtures)
    if (!/^JM3Autotests\.Tests\.[A-Za-z_][A-Za-z0-9_.]*$/.test(fixture))
      throw Error(
        "Unsupported fixture identity; rerun requires reviewed adapter support.",
      );
  return {
    fixtures,
    failures: all.filter((r) => r.status === "Failed").map((r) => r.fullName),
    expected: all
      .filter((r) => fixtures.includes(r.fixture))
      .map((r) => r.fullName)
      .sort(),
  };
}
export function nativeFilter(fixtures: string[]) {
  if (!fixtures.length) return "TestCategory=Regression";
  for (const f of fixtures)
    if (!/^JM3Autotests\.Tests\.[A-Za-z_][A-Za-z0-9_.]*$/.test(f))
      throw Error("Invalid fixture selector.");
  return (
    "TestCategory=Regression&(" +
    fixtures.map((f) => "FullyQualifiedName~" + f + ".").join("|") +
    ")"
  );
}
export function validateNativeReport(
  summary: any,
  cases: NativeCase[],
  expected: string[],
  exitCode: number | null,
  runName: string,
  platform: string,
) {
  const problems: string[] = [];
  if (
    summary?.runName !== runName ||
    summary?.platform !== platform ||
    summary?.mode !== "FreshRun"
  )
    problems.push("Runner identity does not match the requested attempt.");
  if (
    !cases.length ||
    new Set(cases.map((r) => r.fullName)).size !== cases.length
  )
    problems.push("Results are empty or duplicated.");
  const names = cases.map((r) => r.fullName).sort();
  if (
    !expected.length ||
    JSON.stringify(names) !== JSON.stringify([...expected].sort())
  )
    problems.push("Discovered and reported test identities differ.");
  if (summary?.failure || !summary?.trxCreated)
    problems.push("Runner reported an infrastructure failure or missing TRX.");
  if (
    ![0, 1].includes(exitCode as number) ||
    summary?.exitCode !== exitCode ||
    exitCode !== summary?.testExitCode ||
    summary?.testExitCode !== (cases.some((r) => r.status === "Failed") ? 1 : 0)
  )
    problems.push("Process and test results disagree.");
  return problems;
}
