import { flowStepDigest } from "./automation-contract";
import { createServer } from "node:http";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { openBrowser, locate, check, domSnapshot } from "./browser-executor";
import { ExecutorWorld } from "./executor-world";
import { prepareTarget, flowDev } from "./headless-target";
import { preflight, maskSelector } from "./browser-script";
import {
  requireFlowReplay,
  verifiedCleanup,
  atlasBuild,
} from "./automation-replay-contract";

// Rebind only identities owned by the original receipt; never infer new expectations.
export function rebindFixtures<T>(value: T, before: any, after: any): T {
  const replacements = new Map<string, string>();
  const serialized = JSON.stringify(value);
  const pair = (a: unknown, b: unknown) => {
    if (typeof a === "string" && !serialized.includes(a)) return;
    if (typeof a !== "string" || typeof b !== "string" || !a || !b)
      throw Error("Fixture identity mapping is incomplete.");
    replacements.set(a, b);
  };
  if (before.flow.attempted) {
    pair(before.flow.key, after.flow.key);
    pair(before.flow.name, after.flow.name);
    for (const [alias, key] of Object.entries(before.flow.issues))
      pair(key, after.flow.issues[alias]);
  }
  for (let i = 0; i < before.atlas.length; i++) {
    const a = before.atlas[i],
      b = after.atlas[i];
    pair(a.id, b?.id);
    pair(a.key, b?.key);
    pair(a.name, b?.name);
    for (const page of a.pages) {
      if (!serialized.includes(page.id)) continue;
      const matches = (b?.pages ?? []).filter(
        (p: any) => p.title === page.title && p.section === page.section,
      );
      if (matches.length !== 1)
        throw Error("Fixture page mapping is ambiguous.");
      pair(page.id, matches[0].id);
    }
  }
  const keys = [...replacements.keys()].sort((a, b) => b.length - a.length);
  const expression = keys.length
    ? new RegExp(
        keys.map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|"),
        "g",
      )
    : null;
  const walk = (item: any): any =>
    typeof item === "string"
      ? expression
        ? item.replace(expression, (match) => replacements.get(match)!)
        : item
      : Array.isArray(item)
        ? item.map(walk)
        : item && typeof item === "object"
          ? Object.fromEntries(
              Object.entries(item).map(([k, v]) => [k, walk(v)]),
            )
          : item;
  return walk(value);
}

export type ReplayDriver = {
  step(index: number): Promise<void>;
  close(): Promise<{ inventory: any; completed: number }>;
};
type ReplayWorld = Pick<
  ExecutorWorld,
  | "setup"
  | "lastPage"
  | "ready"
  | "inventory"
  | "inspectManual"
  | "open"
  | "owns"
  | "allowedPageLink"
  | "checkRestrictedVisibility"
  | "cleanup"
>;
export type ReplayDependencies = {
  launch: typeof openBrowser;
  prepare: typeof prepareTarget;
  world: (
    browser: Awaited<ReturnType<typeof openBrowser>>,
    dir: string,
    signal: AbortSignal,
    user: string,
  ) => ReplayWorld;
};
const dependencies: ReplayDependencies = {
  launch: openBrowser,
  prepare: prepareTarget,
  world: (browser, dir, signal, user) =>
    new ExecutorWorld(browser, dir, signal, openBrowser, user),
};
export async function createFlowDriver(
  e: any,
  dir: string,
  signal: AbortSignal,
  adapter: ReplayDependencies = dependencies,
): Promise<ReplayDriver> {
  const { plan, recipe } = requireFlowReplay(e);
  const sourceAtlasBuild = atlasBuild(e.results[0].fixtures);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const browser = await adapter.launch(flowDev, signal, { atlas: true });
  const world = adapter.world(browser, dir, signal, e.user_id);
  let page = browser.page,
    completed = 0,
    initialized = false;
  const capture = async (
    step: number,
    status: string,
    expected: string,
    detail?: string,
  ) => {
    await writeFile(
      resolve(dir, "step-" + step + ".json"),
      JSON.stringify(
        {
          step,
          status,
          expected,
          detail,
          replay: e.results[step - 1].replay,
          builds: { flow: e.build, atlas: sourceAtlasBuild ?? "Not captured" },
          ...(initialized && world.ready
            ? { dom: await domSnapshot(page) }
            : {}),
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    if (initialized && world.ready)
      await writeFile(
        resolve(dir, "step-" + step + ".png"),
        await page.screenshot({
          mask: [page.locator(maskSelector)],
          animations: "disabled",
          style:
            "[data-qa-sensitive], [aria-label*='account' i] {visibility:hidden!important}",
        }),
        { mode: 0o600 },
      );
  };
  return {
    async step(index) {
      if (index !== completed)
        throw Error("Replay steps must run exactly once in source order.");
      signal.throwIfAborted();
      const result = e.results[index],
        source = e.snapshot.steps[index],
        step = plan.steps[index];
      try {
        if (!initialized) {
          await page.goto(flowDev, { waitUntil: "domcontentloaded" });
          const build = await adapter.prepare(page, "FL", flowDev, signal);
          if (!e.build || e.build === "Not captured" || build !== e.build)
            throw Error(
              "Target build changed or was not captured; rerun the source case first.",
            );
          await world.setup(recipe);
          if (
            sourceAtlasBuild &&
            atlasBuild(world.inventory) !== sourceAtlasBuild
          )
            throw Error(
              "Atlas build changed or could not be verified; rerun the source case first.",
            );
          page = world.lastPage ?? page;
          initialized = true;
        }
        if (result.replay.cleanup) {
          await world.cleanup();
        } else {
          if (index > 0) {
            const missing = await world.inspectManual(
              e.snapshot.steps[0],
              source,
            );
            page = world.lastPage ?? page;
            if (missing.length)
              throw Error("Required task-view action is unavailable.");
          }
          for (const event of result.replay.events) {
            if (event.kind === "open")
              page = await world.open(event.operation, source);
            else {
              if (!world.owns(page))
                throw Error("Replay left its owned resources.");
              const a = rebindFixtures(
                step.actions[event.index],
                e.results[0].fixtures,
                world.inventory,
              );
              if (a.type === "goto") throw Error("Use owned role navigation.");
              const permitted =
                a.type === "click"
                  ? await world.allowedPageLink(locate(page, a.locator), source)
                  : undefined;
              const l = await preflight(page, locate, a, [], permitted);
              if (a.type === "click") {
                await l.click();
                if (permitted)
                  await page.waitForURL(
                    (u) => u.origin + u.pathname === permitted,
                  );
              } else if (a.type === "fill") await l.fill(a.value);
              else if (a.type === "select") await l.selectOption(a.value);
              else if (a.type === "check") await l.setChecked(a.checked);
            }
          }
          if (!world.owns(page))
            throw Error("Replay assertions left the owned resources.");
          for (const assertion of step.assertions) {
            const a = rebindFixtures(
              assertion,
              e.results[0].fixtures,
              world.inventory,
            );
            await check(page, a, new URL(page.url()).origin);
          }
          if (
            result.assertions.some(
              (a: any) => a.type === "restrictedLinksAbsent",
            )
          ) {
            const restriction = await world.checkRestrictedVisibility(
              page,
              source,
            );
            if (!restriction || restriction.leak || restriction.inconclusive)
              throw Error(
                "Restricted-link assertion or its positive control did not pass.",
              );
          }
        }
        completed++;
        await capture(step.step, "Passed", source.expected);
      } catch (error) {
        // Login errors can contain credential inputs in Playwright call logs.
        // Retain browser assertion diagnostics only after isolated setup completed.
        const detail =
          initialized && error instanceof Error
            ? error.message.replace(/\u001b\[[0-9;]*m/g, "").slice(0, 3000)
            : "Fixture setup or target build verification did not complete.";
        await capture(step.step, "Failed", source.expected, detail).catch(
          () => {},
        );
        throw error;
      }
    },
    async close() {
      try {
        await world.cleanup();
      } finally {
        await browser.close();
      }
      if (!verifiedCleanup(world.inventory))
        throw Error("Replay cleanup is incomplete.");
      return { inventory: world.inventory, completed };
    },
  };
}

// The managed child receives only a short-lived capability. It cannot choose
// URLs, credentials, recipes, actions or expectations, nor invoke arbitrary code.
export async function startFlowReplayBridge(
  execution: any,
  signal: AbortSignal,
  directory: string,
  attempts: number,
  create: typeof createFlowDriver = createFlowDriver,
  requireContract = false,
) {
  requireFlowReplay(execution);
  const token = randomUUID(),
    sessions = new Map<
      string,
      {
        driver: ReplayDriver;
        busy: boolean;
        closed: boolean;
        passed: boolean;
        inventory?: any;
      }
    >();
  let starts = 0;
  const close = async (id: string) => {
    const session = sessions.get(id);
    if (!session || session.closed) throw Error("Replay session unavailable.");
    session.closed = true;
    const receipt = await session.driver.close();
    session.inventory = receipt.inventory;
    session.passed =
      receipt.completed === execution.plan.steps.length &&
      verifiedCleanup(receipt.inventory);
    await writeFile(
      resolve(directory, id, "receipt.json"),
      JSON.stringify(receipt, null, 2),
      { mode: 0o600 },
    );
    if (!session.passed) throw Error("Replay or cleanup is incomplete.");
  };
  const server = createServer(async (req, res) => {
    res.setHeader("Content-Type", "application/json");
    try {
      const supplied = Buffer.from(req.headers.authorization ?? ""),
        expected = Buffer.from("Bearer " + token);
      if (
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected) ||
        req.method !== "POST" ||
        req.url !== "/replay"
      )
        throw Error("Invalid replay capability.");
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 1024) throw Error("Invalid request.");
      }
      const input = JSON.parse(body);
      signal.throwIfAborted();
      if (input.action === "start" && Object.keys(input).length === 1) {
        if (++starts > attempts) throw Error("Replay attempt budget exceeded.");
        const id = randomUUID(),
          dir = resolve(directory, id);
        await mkdir(dir, { recursive: true, mode: 0o700 });
        const driver = await create(execution, dir, signal);
        sessions.set(id, { driver, busy: false, closed: false, passed: false });
        res.end(JSON.stringify({ id }));
        return;
      }
      const session = sessions.get(input.id);
      if (!session || session.closed || session.busy)
        throw Error("Replay session unavailable.");
      session.busy = true;
      try {
        if (
          input.action === "step" &&
          Number.isInteger(input.index) &&
          input.index >= 0 &&
          input.index < execution.plan.steps.length &&
          ((Object.keys(input).length === 4 &&
            typeof input.digest === "string" &&
            input.digest === flowStepDigest(execution, input.index)) ||
            (!requireContract &&
              Object.keys(input).length === 3 &&
              !("digest" in input)))
        )
          await session.driver.step(input.index);
        else if (input.action === "close" && Object.keys(input).length === 2)
          await close(input.id);
        else throw Error("Unsupported replay request.");
      } finally {
        session.busy = false;
      }
      res.end(JSON.stringify({ ok: true }));
    } catch {
      res.statusCode = 409;
      res.end(
        JSON.stringify({
          error:
            "Replay failed. Review this attempt's owned inventory and source assertions.",
        }),
      );
    }
  });
  await new Promise<void>((yes, no) => {
    server.once("error", no);
    server.listen(0, "127.0.0.1", yes);
  });
  const address = server.address() as { port: number };
  return {
    env: {
      QA_FLOW_REPLAY_URL: `http://127.0.0.1:${address.port}/replay`,
      QA_FLOW_REPLAY_TOKEN: token,
    },
    async finish() {
      // Stop accepting commands before verifying all attempts and cleaning abandoned sessions.
      await new Promise<void>((yes, no) =>
        server.close((error) => (error ? no(error) : yes())),
      );
      const outcomes = await Promise.allSettled(
        [...sessions].filter(([, s]) => !s.closed).map(([id]) => close(id)),
      );
      if (
        starts !== attempts ||
        sessions.size !== attempts ||
        outcomes.some((o) => o.status === "rejected") ||
        [...sessions.values()].some((s) => !s.closed || !s.passed)
      )
        throw Error(
          "Every replay attempt must complete with verified cleanup.",
        );
      const keys = [...sessions.values()];
      const identities = keys.flatMap((s) => {
        const inventory = s.inventory;
        return [
          ...(inventory.flow.attempted
            ? [
                "flow-project:" + inventory.flow.key,
                ...Object.values(inventory.flow.issues).map(
                  (key) => "flow-issue:" + key,
                ),
              ]
            : []),
          ...inventory.atlas.flatMap((space: any) => [
            "atlas-space:" + space.id,
            ...space.pages.map((page: any) => "atlas-page:" + page.id),
          ]),
        ];
      });
      if (new Set(identities).size !== identities.length)
        throw Error("Replay attempts reused owned resources.");
      return { attempts: keys.length, cleanup: "Verified absent", identities };
    },
  };
}
