import { jobAllowed } from "./team-link";
import { prepareTarget } from "./headless-target";
import type { Page } from "playwright";
import { liveSteps } from "./live-browser";
import { runConfigured } from "./ai-settings";
import { savedBrowserAuth } from "./browser-auth";
import { db, query } from "./db";
import { codexStatus } from "./codex";
import { validatePlan } from "./execution-plan";
import {
  openBrowser,
  domSnapshot,
  plannerPrompt,
  executePlan,
} from "./browser-executor";
import { browserSlots, claimBrowser } from "./work-queue";
import { isolatedPrerequisite } from "./isolated-prerequisites";
import { flowDev } from "./headless-target";
const controllers = new Set<AbortController>();
export function stopExecution() {
  for (const current of controllers) current.abort();
}
export async function executionTick(preflightOnly = false) {
  const c = await db.connect();
  let r: any;
  try {
    await c.query("BEGIN");
    await c.query("SELECT pg_advisory_xact_lock(431002)");
    await c.query(
      "UPDATE browser_executions SET state='interrupted',verdict=CASE WHEN results @> '[{\"status\":\"Failed\"}]'::jsonb THEN 'Failed' ELSE 'Blocked' END,reason='Worker interrupted; no automatic retry.',updated_at=now() WHERE state IN ('running','planning') AND updated_at<now()-interval '30 seconds'",
    );
    if (preflightOnly) {
      // An unavailable fixture requires no browser slot. Keep authorization,
      // revision checks and the normal attempt history for every such case.
      const pending = (
        await c.query(
          `SELECT id,snapshot->'steps'->0 AS first_step
        FROM browser_executions
        WHERE state='queued' AND project='FL' AND target=$1
        AND snapshot @> '{"ownedOnly":true}'::jsonb AND snapshot ? 'chatMessage'
        ORDER BY created_at,id LIMIT 500`,
          [flowDev],
        )
      ).rows;
      const candidate = pending.find(
        (row) => row.first_step && isolatedPrerequisite(row.first_step),
      );
      if (candidate)
        r = (
          await c.query(
            "SELECT * FROM browser_executions WHERE id=$1 AND state='queued' FOR UPDATE SKIP LOCKED",
            [candidate.id],
          )
        ).rows[0];
    } else {
      r = (await c.query(claimBrowser, [browserSlots])).rows[0];
    }
    if (!r) {
      await c.query("COMMIT");
      return false;
    }
    await c.query(
      "UPDATE browser_executions SET state=$2,updated_at=now() WHERE id=$1",
      [r.id, r.state === "queued_plan" ? "planning" : "running"],
    );
    await c.query("COMMIT");
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
  const abort = new AbortController();
  controllers.add(abort);
  const allowed = async () =>
    (await jobAllowed(r, "execute")) &&
    !!(
      await query(
        "SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.active AND m.user_id=$1 AND m.project=$2",
        [r.user_id, r.project],
      )
    ).length;
  const pulse = setInterval(async () => {
    try {
      const [row] = await query(
        "SELECT state FROM browser_executions WHERE id=$1",
        [r.id],
      );
      if (!["planning", "running"].includes(row?.state) || !(await allowed()))
        abort.abort();
      else
        await query(
          "UPDATE browser_executions SET updated_at=now() WHERE id=$1 AND state IN ('planning','running')",
          [r.id],
        );
    } catch {
      abort.abort();
    }
  }, 1000);
  const timeout = setTimeout(() => abort.abort(), 10 * 60 * 1000);
  try {
    if (!(await allowed())) throw Error("Project authorization unavailable.");
    const [current] = await query(
      `SELECT c.functional_hash,c.needs_clarification,c.revision,s.revision AS source_revision
           FROM cases c LEFT JOIN sources s ON (c.user_id,c.project,c.source_id)=(s.user_id,s.project,s.id) WHERE c.id=$1`,
      [r.case_id],
    );
    if (
      current?.functional_hash !== r.snapshot.functional_hash ||
      (r.snapshot.ownedOnly &&
        current?.source_revision !== r.snapshot.source_revision) ||
      (r.snapshot.chatMessage &&
        (current.needs_clarification ||
          current.revision !== r.snapshot.revision))
    )
      throw Error("Case changed. Prepare a new execution.");
    const storageState = r.snapshot.chatMessage
      ? undefined
      : await savedBrowserAuth(r.user_id, r.project, r.target);
    if (r.state === "queued_plan") {
      if (!(await codexStatus(r.user_id)).available)
        throw Error("No AI provider is connected.");
      const browser = await openBrowser(r.target, abort.signal, {
        storageState,
      });
      let dom;
      try {
        await browser.page.goto(r.target, { waitUntil: "domcontentloaded" });
        dom = await domSnapshot(browser.page);
      } finally {
        await browser.close();
      }
      const answer = await runConfigured(
        r.user_id,
        plannerPrompt(r.snapshot, dom, r.target),
        abort.signal,
        "executor",
      );
      await query(
        "UPDATE browser_executions SET ai_configuration=$2 WHERE id=$1",
        [r.id, answer.configuration ?? null],
      );
      let plan;
      try {
        plan = validatePlan(
          JSON.parse(answer.text),
          r.snapshot.steps,
          r.target,
        );
      } catch {
        throw Error(
          "AI returned an invalid or incomplete plan. No steps were executed.",
        );
      }
      if (!(await allowed()) || abort.signal.aborted)
        throw Error("Execution cancelled or access revoked.");
      await query(
        "UPDATE browser_executions SET state='ready',plan=$2,updated_at=now() WHERE id=$1 AND state='planning'",
        [r.id, JSON.stringify(plan)],
      );
    } else {
      const live = r.snapshot.chatMessage
        ? {
            userId: r.user_id,
            project: r.project,
            snapshot: r.snapshot,
            prepare: async (page: Page) => {
              r.build = await prepareTarget(
                page,
                r.project,
                r.target,
                abort.signal,
              );
              await query(
                "UPDATE browser_executions SET build=$2 WHERE id=$1 AND state='running'",
                [r.id, r.build],
              );
            },
            ask: async (prompt: string, images: string[] = []) => {
              const answer = await runConfigured(
                r.user_id,
                prompt,
                abort.signal,
                "executor",
                images,
              );
              const current = await query(
                "UPDATE browser_executions e SET ai_configuration=$2 WHERE e.id=$1 AND e.state='running' AND EXISTS (SELECT 1 FROM cases c WHERE c.id=e.case_id AND c.functional_hash=e.snapshot->>'functional_hash' AND c.revision::text=e.snapshot->>'revision' AND NOT c.needs_clarification) RETURNING id",
                [r.id, answer.configuration],
              );
              if (!current.length || !(await allowed()) || abort.signal.aborted)
                throw Error("Execution unavailable");
              return answer.text;
            },
          }
        : undefined;
      const plan = live
        ? liveSteps(r.snapshot.steps)
        : validatePlan(r.plan, r.snapshot.steps, r.target);
      if (r.snapshot.ownedOnly) {
        const missing =
          live && r.project === "FL" && r.target === flowDev
            ? isolatedPrerequisite(r.snapshot.steps[0])
            : "No isolated setup is available for this target. No browser actions were run.";
        if (missing) plan.steps[0].blockedReason = missing;
      }
      if (
        preflightOnly &&
        (!r.snapshot.ownedOnly || !plan.steps[0].blockedReason)
      )
        throw Error("Case changed. Prepare a new execution.");
      const result =
        plan.steps[0].blockedReason && r.snapshot.ownedOnly
          ? {
              verdict: "Blocked",
              results: plan.steps.map((step, i) => ({
                step: step.step,
                expected: step.expected,
                status: "Blocked",
                actual: i
                  ? "A required earlier step did not pass."
                  : step.blockedReason,
                actions: [],
                assertions: [],
                evidence: [],
                cleanup: "No writes",
                finishedAt: new Date().toISOString(),
              })),
            }
          : await executePlan({
              id: r.id,
              target: r.target,
              plan,
              live,
              signal: abort.signal,
              storageState,
              onStep: async (results) => {
                await query(
                  "UPDATE browser_executions SET results=$2,plan=$4,verdict=CASE WHEN state='cancelled' THEN $3 ELSE verdict END,updated_at=now() WHERE id=$1 AND state IN ('running','cancelled')",
                  [
                    r.id,
                    JSON.stringify(results),
                    results.some((s) => s.status === "Failed")
                      ? "Failed"
                      : "Blocked",
                    JSON.stringify(plan),
                  ],
                );
              },
            });
      if (!(await allowed()) || abort.signal.aborted)
        throw Error("Execution cancelled, timed out or access revoked.");
      const conn = await db.connect();
      try {
        await conn.query("BEGIN");
        const changed = await conn.query(
          "UPDATE browser_executions SET state='completed',verdict=$2,results=$3,plan=$4,updated_at=now() WHERE id=$1 AND state='running' RETURNING id",
          [
            r.id,
            result.verdict,
            JSON.stringify(result.results),
            JSON.stringify(plan),
          ],
        );
        if (changed.rowCount)
          await conn.query(
            "INSERT INTO attempts(id,case_id,functional_hash,verdict,steps,environment,build) VALUES($1,$2,$3,$4,$5,$6,$7)",
            [
              r.id,
              r.case_id,
              r.snapshot.functional_hash,
              result.verdict,
              JSON.stringify(result.results),
              r.environment,
              r.build,
            ],
          );
        await conn.query("COMMIT");
      } catch (e) {
        await conn.query("ROLLBACK");
        throw e;
      } finally {
        conn.release();
      }
    }
  } catch (e) {
    await query(
      "UPDATE browser_executions SET state='blocked',verdict=CASE WHEN results @> '[{\"status\":\"Failed\"}]'::jsonb THEN 'Failed' ELSE 'Blocked' END,reason=$2,updated_at=now() WHERE id=$1 AND state IN ('planning','running')",
      [
        r.id,
        e instanceof Error &&
        [
          "Project authorization unavailable.",
          "Case changed. Prepare a new execution.",
          "No AI provider is connected.",
          "AI returned an invalid or incomplete plan. No steps were executed.",
          "Execution cancelled, timed out or access revoked.",
          "Execution cancelled or access revoked.",
        ].includes(e.message)
          ? e.message
          : "Browser preparation or execution unavailable. Check target access and local browser.",
      ],
    );
  } finally {
    clearInterval(pulse);
    clearTimeout(timeout);
    controllers.delete(abort);
  }
  return true;
}
