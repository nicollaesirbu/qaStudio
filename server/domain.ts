import { createHash } from "node:crypto";
import { z } from "zod";
export const agents = [
  "analysis",
  "executor",
  "automation",
  "regression",
] as const;
export const storyKey = z
  .string()
  .max(60)
  .regex(/^[A-Z][A-Z0-9]*-\d+$/);
export const runInput = z.object({
  agent: z.enum(agents),
  storyId: storyKey.optional(),
  analysisFormat: z.enum(["csv", "xlsx", "flow"]).optional(),
  sourceIds: z
    .array(z.string().regex(/^[A-Z][A-Z0-9]*-\d+$/))
    .max(3)
    .default([]),
  message: z.string().trim().min(1).max(8000),
  provider: z.enum(["auto", "chatgpt", "codex", "claude"]).default("auto"),
  environment: z.enum(["Dev", "QA", "Staging"]).default("Dev"),
  platforms: z
    .array(z.enum(["web", "android", "ios"]))
    .min(1)
    .max(3)
    .default(["web"]),
  retries: z.number().int().min(0).max(5).default(0),
  requestKey: z.string().uuid(),
});
export const caseInput = z.object({
  sourceId: z.string().min(1).max(100),
  title: z.string().min(1).max(200),
  steps: z
    .array(
      z.object({
        action: z.string().min(1).max(2000),
        data: z.string().max(2000),
        expected: z.string().min(1).max(2000),
      }),
    )
    .min(1)
    .max(100),
});
export const functionalHash = (steps: unknown) =>
  createHash("sha256").update(JSON.stringify(steps)).digest("hex");
export function verdict(steps: { status: string }[]) {
  return steps.some((s) => s.status === "Failed")
    ? "Failed"
    : steps.length > 0 && steps.every((s) => s.status === "Passed")
      ? "Passed"
      : "Blocked";
}
export function eligible(
  hash: string,
  attempt: { functional_hash: string; verdict: string } | undefined,
) {
  return (
    !!attempt &&
    attempt.verdict === "Passed" &&
    attempt.functional_hash === hash
  );
}
export function mayRun(role: string, agent: string) {
  return agent !== "regression" || role === "lead";
}
export const blockers: Record<string, string> = {
  analysis:
    "AI access is not configured. Google sign-in does not authorize a ChatGPT or Claude allowance.",
  executor:
    "A versioned Flow Test Management case and an execution adapter are required before running steps.",
  automation:
    "A verified Passed case version, repository and automation adapter are required before generating tests on a separate branch.",
  regression:
    "Configure the repository, build commands, device checks and environment before starting a regression.",
};
