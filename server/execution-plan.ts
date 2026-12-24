import { z } from "zod";
export const locatorSchema = z.discriminatedUnion("by", [
  z
    .object({
      by: z.literal("role"),
      value: z.string().min(1).max(80),
      name: z.string().max(300),
    })
    .strict(),
  z
    .object({
      by: z.literal("text"),
      value: z.string().min(1).max(500),
      scope: z.literal("issue-panel").optional(),
    })
    .strict(),
  z
    .object({
      by: z.enum(["label", "testId", "css"]),
      value: z.string().min(1).max(500),
    })
    .strict(),
]);
export const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("click"), locator: locatorSchema }).strict(),
  z
    .object({
      type: z.literal("fill"),
      locator: locatorSchema,
      value: z.string().max(2000),
    })
    .strict(),
  z
    .object({
      type: z.literal("select"),
      locator: locatorSchema,
      value: z.string().max(300),
    })
    .strict(),
  z
    .object({
      type: z.literal("check"),
      locator: locatorSchema,
      checked: z.boolean(),
    })
    .strict(),
  z.object({ type: z.literal("goto"), path: z.string().max(1000) }).strict(),
]);
export const assertion = z.discriminatedUnion("type", [
  z
    .object({
      type: z.enum([
        "visible",
        "hidden",
        "enabled",
        "disabled",
        "checked",
        "unchecked",
      ]),
      locator: locatorSchema,
    })
    .strict(),
  z
    .object({
      type: z.enum(["text", "value"]),
      locator: locatorSchema,
      value: z.string().max(2000),
    })
    .strict(),
  z
    .object({
      type: z.literal("count"),
      locator: locatorSchema,
      value: z.number().int().min(0).max(1000),
    })
    .strict(),
  z.object({ type: z.literal("url"), path: z.string().max(1000) }).strict(),
]);
export const planSchema = z
  .object({
    steps: z
      .array(
        z
          .object({
            step: z.number().int().positive(),
            expected: z.string().min(1).max(2000),
            dependsOn: z.array(z.number().int().positive()).max(100),
            actions: z.array(action).max(15),
            assertions: z.array(assertion).max(15),
            blockedReason: z.string().max(1000),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();
export type Plan = z.infer<typeof planSchema>;
export function validatePlan(
  value: unknown,
  steps: { expected: string }[],
  target: string,
) {
  const plan = planSchema.parse(value);
  if (plan.steps.length !== steps.length)
    throw Error("Every source step must appear exactly once.");
  plan.steps.forEach((s, i) => {
    if (s.step !== i + 1 || s.expected !== steps[i].expected)
      throw Error(
        "Step order and expected results must match the saved case exactly.",
      );
    if (s.dependsOn.some((n) => n >= s.step))
      throw Error("Dependencies must refer to earlier steps.");
    if (!s.blockedReason && !s.assertions.length)
      throw Error("Every executable step needs an assertion.");
    for (const a of [...s.actions, ...s.assertions]) {
      if ("locator" in a && "scope" in a.locator)
        throw Error("Only the live executor can verify a panel scope.");
      if ("path" in a) sameOrigin(a.path, target);
    }
  });
  return plan;
}
export function sameOrigin(path: string, target: string) {
  const u = new URL(path, target),
    base = new URL(target);
  if (
    !["https:", "http:"].includes(u.protocol) ||
    u.origin !== base.origin ||
    u.username ||
    u.password
  )
    throw Error("Navigation must stay on the selected target origin.");
  return u.href;
}
export function targetURL(raw: string) {
  const u = new URL(raw);
  if (
    !["https:", "http:"].includes(u.protocol) ||
    u.username ||
    u.password ||
    u.hash ||
    u.search
  )
    throw Error(
      "Use an HTTP(S) target URL without credentials, query or fragment.",
    );
  const studio = new URL(process.env.APP_ORIGIN || "http://127.0.0.1:4310");
  if (
    u.origin === studio.origin ||
    (["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) &&
      u.port === studio.port)
  )
    throw Error("QA Studio itself cannot be an execution target.");
  return u.href;
}
export const executionInput = z
  .object({
    caseId: z.string().uuid(),
    revision: z.number().int().positive(),
    target: z.string().url().max(1000),
    environment: z.string().min(1).max(100),
    build: z.string().min(1).max(200),
    requestKey: z.string().uuid(),
  })
  .strict();
