import { z } from "zod";
export const branchName = z
  .string()
  .min(1)
  .max(160)
  .regex(/^[A-Za-z0-9][A-Za-z0-9_/-]*$/);
export const regressionConfig = z
  .object({
    localPath: z.string().min(1).max(1000),
    baseBranch: branchName.default("qaAutomation"),
    mergeBranch: z.union([branchName, z.literal("")]).default("pre-release"),
    platform: z.literal("web").default("web"),
  })
  .strict();
export const regressionInput = z
  .object({
    target: z.string().url().max(1000),
    environment: z.enum(["Dev", "QA", "Staging"]),
    build: z.string().trim().min(1).max(200),
    reruns: z.number().int().min(0).max(5).default(0),
    workers: z.number().int().min(1).max(4).default(1),
    timeoutMinutes: z.number().int().min(1).max(240).default(60),
    reviewed: z.literal(true),
    isolatedData: z.literal(true),
    requestKey: z.string().uuid(),
  })
  .strict();
export type RegressionCase = {
  id: string;
  title: string;
  file: string;
  line: number;
};
export type RegressionResult = RegressionCase & {
  status: "Passed" | "Failed" | "Blocked";
  duration: number;
  error?: string;
};
export function aggregateRegression(
  inventory: RegressionCase[],
  attempts: { results: RegressionResult[] }[],
  terminal = false,
) {
  const rows = inventory.map((item) => {
    const history = attempts.flatMap((a, i) =>
      a.results
        .filter((r) => r.id === item.id)
        .map((r) => ({ ...r, attempt: i + 1 })),
    );
    const last = history.at(-1);
    const status =
      last?.status === "Blocked" && history.some((r) => r.status === "Failed")
        ? "Failed"
        : last?.status || (terminal ? "Blocked" : "Pending");
    return {
      ...item,
      status,
      recovered:
        status === "Passed" && history.some((r) => r.status === "Failed"),
      history,
    };
  });
  const count = (status: string) =>
    rows.filter((r) => r.status === status).length;
  const summary = {
    total: rows.length,
    executed: count("Passed") + count("Failed"),
    passed: count("Passed"),
    failed: count("Failed"),
    blocked: count("Blocked"),
    pending: count("Pending"),
    recovered: rows.filter((r) => r.recovered).length,
    attempts: attempts.length,
  };
  const verdict = summary.failed
    ? "Failed"
    : !rows.length || summary.blocked || summary.pending
      ? "Blocked"
      : summary.recovered
        ? "Passed with reruns"
        : "Passed";
  return { rows, summary, verdict };
}
export function failedSelection(
  inventory: RegressionCase[],
  attempts: { results: RegressionResult[] }[],
) {
  return aggregateRegression(inventory, attempts)
    .rows.filter((r) => r.status === "Failed")
    .map(({ id, title, file, line }) => ({ id, title, file, line }));
}
export function assertInventory(
  actual: RegressionCase[],
  expected?: RegressionCase[],
) {
  if (
    !actual.length ||
    actual.length > 20000 ||
    new Set(actual.map((t) => t.id)).size !== actual.length
  )
    throw Error(
      "Regression discovery is empty, duplicated or exceeds the supported limit.",
    );
  for (const t of actual)
    if (
      !t.id ||
      !t.title ||
      !t.file.startsWith("tests/") ||
      t.file.includes("..") ||
      t.file.includes("\\") ||
      !Number.isInteger(t.line) ||
      t.line < 1
    )
      throw Error("Invalid regression test identity.");
  if (
    expected &&
    (actual.length !== expected.length ||
      actual.some(
        (t) =>
          !expected.some(
            (e) => e.id === t.id && e.file === t.file && e.line === t.line,
          ),
      ))
  )
    throw Error("Rerun discovery differs from the exact Failed selection.");
}
