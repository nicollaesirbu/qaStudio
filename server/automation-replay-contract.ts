import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { planSchema, sameOrigin, action } from "./execution-plan";
import {
  operation,
  permittedOperation,
  ownedCleanupRequested,
  validateRecipe,
} from "./executor-world";
import { flowDev } from "./headless-target";
import { atlasOrigin } from "./atlas-fixtures";

export const replayReceipt = z
  .object({
    version: z.literal(1),
    recipe: z.unknown().optional(),
    events: z
      .array(
        z.discriminatedUnion("kind", [
          z.object({ kind: z.literal("open"), operation }).strict(),
          z
            .object({
              kind: z.literal("action"),
              index: z.number().int().min(0),
              action,
            })
            .strict(),
        ]),
      )
      .max(100),
    cleanup: z.literal(true).optional(),
  })
  .strict();
export const usesFlowReplay = (e: any) =>
  e.results?.some((r: any) => r.fixtures || r.operations?.length || r.replay);

export function verifiedCleanup(inventory: any) {
  return (
    !!inventory?.flow &&
    ((inventory.flow.attempted === true &&
      inventory.flow.cleanup === "Verified absent") ||
      (inventory.flow.attempted === false &&
        inventory.flow.cleanup === "No writes")) &&
    Array.isArray(inventory.atlas) &&
    inventory.atlas.every((s: any) => s.cleanup === "Verified absent")
  );
}

export function atlasBuild(inventory: any): string | undefined {
  const builds = [
    ...new Set(
      (Array.isArray(inventory?.checks) ? inventory.checks : [])
        .filter(
          (v: unknown): v is string =>
            typeof v === "string" && /^Atlas v\d+\.\d+\.\d+$/.test(v),
        )
        .map((v: string) => v.slice(6)),
    ),
  ];
  if (builds.length > 1) throw Error("Atlas build evidence is inconsistent.");
  return builds[0] as string | undefined;
}

// Old fixture recordings lack event order and cannot be reconstructed safely.
export function requireFlowReplay(e: any) {
  if (e.project !== "FL" || e.target !== flowDev)
    throw Error(
      "The role-aware Flow/Atlas replay requires the verified Flow Dev target.",
    );
  const plan = planSchema.parse(e.plan);
  if (
    !Array.isArray(e.results) ||
    plan.steps.length !== e.results.length ||
    plan.steps.length !== e.snapshot.steps.length
  )
    throw Error("Execution evidence is incomplete.");
  if (!verifiedCleanup(e.results[0]?.fixtures))
    throw Error(
      "Verified owned-resource cleanup is required before automation.",
    );
  let recipe;
  plan.steps.forEach((s, i) => {
    const r = e.results[i],
      source = e.snapshot.steps[i];
    if (
      s.step !== i + 1 ||
      s.expected !== source.expected ||
      s.blockedReason ||
      r.step !== s.step ||
      r.expected !== s.expected ||
      r.status !== "Passed" ||
      s.dependsOn.some((n) => n >= s.step)
    )
      throw Error("Every source step must retain its ordered Passed outcome.");
    const parsed = replayReceipt.safeParse(r.replay);
    if (!parsed.success)
      throw Error(
        "Rerun this fixture case to capture the ordered Flow/Atlas replay receipt.",
      );
    const receipt = parsed.data;
    if (i === 0)
      recipe = validateRecipe(JSON.stringify(receipt.recipe), source);
    else if (receipt.recipe) throw Error("Fixture setup may occur only once.");
    if (receipt.cleanup) {
      if (
        i !== plan.steps.length - 1 ||
        !ownedCleanupRequested(source) ||
        receipt.events.length ||
        s.actions.length ||
        s.assertions.length ||
        r.assertions?.length !== 1 ||
        r.assertions[0].type !== "ownedResourcesAbsent" ||
        r.assertions[0].status !== "Passed" ||
        !verifiedCleanup(r.assertions[0].observed)
      )
        throw Error("Cleanup evidence differs from the source step.");
      return;
    }
    if (!s.assertions.length || r.actions?.length !== s.actions.length)
      throw Error(
        "Every executable source step needs recorded actions and real assertions.",
      );
    const events = receipt.events.filter((v) => v.kind === "action");
    if (
      events.length !== s.actions.length ||
      events.some(
        (v, j) => v.index !== j || !isDeepStrictEqual(v.action, s.actions[j]),
      )
    )
      throw Error("Recorded action order is incomplete.");
    const operations = receipt.events
      .filter((v) => v.kind === "open")
      .map((v) => v.operation);
    if (!isDeepStrictEqual(operations, r.operations ?? []))
      throw Error("Recorded role operations differ from replay order.");
    operations.forEach((op, j) => {
      if (!permittedOperation(op, source, operations.slice(0, j)))
        throw Error("An operation is not authorized by its source step.");
    });
    s.actions.forEach((a, j) => {
      const recorded = r.actions[j];
      if (
        recorded.status !== "completed" ||
        recorded.type !== a.type ||
        ("locator" in a && !isDeepStrictEqual(recorded.locator, a.locator))
      )
        throw Error("Recorded actions differ from the approved plan.");
      if (a.type === "goto")
        throw Error("Fixture navigation requires an owned role operation.");
    });
    if (r.assertions?.length < s.assertions.length)
      throw Error("Recorded assertions are incomplete.");
    s.assertions.forEach((a, j) => {
      const { status, observed, ...recorded } = r.assertions[j];
      if (status !== "Passed" || !isDeepStrictEqual(recorded, a))
        throw Error("Recorded assertions differ from the approved plan.");
      if (a.type === "url") {
        const origin = new URL(a.path, e.target).origin;
        if (![new URL(flowDev).origin, atlasOrigin].includes(origin))
          throw Error("Unapproved replay origin.");
        sameOrigin(a.path, origin);
      }
    });
    for (const a of r.assertions.slice(s.assertions.length))
      if (a.type !== "restrictedLinksAbsent" || a.status !== "Passed")
        throw Error("Unsupported supplemental assertion cannot be replayed.");
  });
  return { plan, recipe: recipe! };
}
