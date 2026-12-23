import { z } from "zod";
import { branchName } from "./regression-domain";
export const mobileConfig = z
  .object({
    localPath: z.string().min(1).max(1000),
    baseBranch: branchName.default("qaAutomation"),
    sourceBranch: branchName.default("pre-release"),
    remote: z
      .string()
      .regex(/^[A-Za-z0-9_-]+$/)
      .default("origin"),
    unityPath: z.string().max(1000).default(""),
    iosHost: z
      .string()
      .regex(/^[A-Za-z0-9.-]*$/)
      .max(253)
      .default(""),
    altHost: z
      .string()
      .regex(/^[A-Za-z0-9.-]+$/)
      .max(253)
      .default("127.0.0.1"),
    altPort: z.number().int().min(1).max(65535).default(13000),
    altSecure: z.boolean().default(false),
    androidDeviceId: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]*$/)
      .max(200)
      .default(""),
    androidAppId: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]*$/)
      .max(200)
      .default(""),
    iosAppId: z
      .string()
      .regex(/^[A-Za-z0-9_.:-]*$/)
      .max(200)
      .default(""),
    iosDeviceId: z
      .string()
      .regex(/^[A-Za-z0-9-]*$/)
      .max(200)
      .default(""),
  })
  .strict();
export type MobileConfig = z.infer<typeof mobileConfig>;
export const mobileRequest = z
  .object({
    action: z.enum(["preflight", "devices", "prepare"]),
    requestKey: z.string().uuid(),
    reviewed: z.boolean().default(false),
  })
  .strict()
  .refine(
    (r) => r.action !== "prepare" || r.reviewed,
    "Review branch changes, both builds and scoped Remote publication before preparing.",
  );
export const preparationId = z
  .string()
  .regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,100}$/);
export const text = (v: unknown, max = 1000): string =>
  typeof v === "string" ? v.slice(0, max) : "";
export function safeMessage(value: unknown) {
  return text(value instanceof Error ? value.message : value, 2000)
    .replace(/(Bearer\s+)[A-Za-z0-9._~+\/-]+/gi, "$1[redacted]")
    .replace(
      /((?:password|secret|access[_ -]?key|authorization|api[_ -]?key)\s*[:=]\s*)[^\s,;]+/gi,
      "$1[redacted]",
    )
    .replace(/(https?:\/\/)[^/@\s]+:[^/@\s]+@/g, "$1[redacted]@");
}
export function preparationView(state: any) {
  const platforms: Record<string, any> = {};
  for (const platform of ["android", "ios"]) {
    const a = state.artifacts?.[platform] || state.published?.[platform];
    const p = state.platforms?.[platform];
    const ready =
      !!a &&
      a.contentMode === "Remote" &&
      !!a.buildToken &&
      !!a.path &&
      (platform !== "ios" || !!a.signedReceiptPath) &&
      (p ? p.status === "ready" : state.status === "ready");
    platforms[platform] = {
      state: ready
        ? "ready"
        : p?.status === "ready" || state.status === "ready"
          ? "unverified"
          : text(p?.status || state.builds?.[platform]?.status || "pending"),
      reason: safeMessage(p?.reason || state.builds?.[platform]?.failure),
      artifact: a
        ? Object.fromEntries(
            [
              "path",
              "version",
              "versionCode",
              "revision",
              "buildToken",
              "contentMode",
              "contentVersion",
              "contentEnvironment",
              "receiptPath",
              "signedReceiptPath",
              "sha256",
            ].map((k) => [k, text(String(a[k] ?? ""))]),
          )
        : null,
      publicationVerified: ready,
      signingVerified: platform === "ios" && ready,
    };
  }
  return {
    id: preparationId.parse(state.id),
    state: text(state.status),
    branch: text(state.branch),
    baseSha: text(state.baseSha),
    sourceSha: text(state.sourceSha),
    candidateSha: text(state.candidateSha),
    failure: safeMessage(state.failure),
    conflicts: (state.conflicts || [])
      .map((c: any) => text(typeof c === "string" ? c : c.path))
      .slice(0, 200),
    gates: (Array.isArray(state.gates)
      ? state.gates
      : Object.entries(state.gates || {}).map(([mode, g]) => ({
          mode,
          ...(g as object),
        }))
    ).map((g: any) => ({
      mode: text(g.mode || g.name),
      ok: g.ok === true,
      counts: Object.fromEntries(
        Object.entries(g.counts || {}).filter(
          ([, v]) => typeof v === "number" && Number.isFinite(v),
        ),
      ),
      problems: (g.problems || []).map(safeMessage).slice(0, 30),
    })),
    checks: (state.prerequisites?.checks || []).map((c: any) => ({
      name: text(c.name),
      ok: c.ok === true,
      detail: safeMessage(c.detail),
    })),
    platforms,
    deviceTestsExecuted: false,
  };
}
export function finalMobileState(
  action: string,
  result: any,
  exitCode: number | null,
) {
  if (exitCode !== 0 || !result) return "blocked";
  if (action === "prepare" || action === "resume")
    return result.state === "ready" &&
      ["android", "ios"].every(
        (p) =>
          result.platforms?.[p]?.state === "ready" &&
          result.platforms[p].publicationVerified,
      ) &&
      result.platforms.ios.signingVerified
      ? "ready"
      : "blocked";
  return result.ok === true ? "completed" : "blocked";
}
