import type { PoolClient } from "pg";

export type AutomationSlot = {
  id: string;
  case_id: string;
  state: string;
  owned: boolean;
  replay: boolean;
};
function exclusive(j: AutomationSlot) {
  if (!j.owned || !j.case_id) return true;
  if (["queued_validate", "validating"].includes(j.state)) return !j.replay;
  return !["queued", "generating", "queued_commit", "committing"].includes(
    j.state,
  );
}

export function nextAutomation(
  active: AutomationSlot[],
  pending: AutomationSlot[],
) {
  if (!active.length) return pending[0];
  if (active.some(exclusive)) return;
  const validating = active.filter((j) => j.state === "validating").length;
  for (const j of pending) {
    // Do not let a continuous stream of owned jobs starve a pending ordinary run.
    if (exclusive(j)) return;
    if (active.some((a) => a.case_id === j.case_id)) continue;
    if (
      j.state === "queued_validate"
        ? validating < 2
        : validating === active.length
    )
      return j;
  }
}

const fields = `id,case_id,state,
 coalesce(user_id='owner' AND project='FL' AND repository IS NOT NULL AND repository->>'remote_url' IS NULL
 AND snapshot @> '{"execution":{"snapshot":{"ownedOnly":true}}}'::jsonb,false) AS owned,
 coalesce(manifest @> '{"provenance":{"adapter":"flow-atlas-host-v1","stepContractVersion":1}}'::jsonb,false) AS replay`;

// Under the same advisory lock in every process. Only the claim is transactional.
// Validation still verifies the full receipt, worktree and branch before use.
export async function claimAutomationJob(conn: PoolClient) {
  await conn.query("SELECT pg_advisory_xact_lock(431003)");
  await conn.query(
    "UPDATE automation_jobs SET state='interrupted',reason='Worker interrupted. Inspect the retained branch and any remote effects before resubmitting.',updated_at=now() WHERE state IN ('generating','validating','committing','pushing') AND updated_at<now()-interval '30 seconds'",
  );
  const active = (
    await conn.query<AutomationSlot>(
      `SELECT ${fields} FROM automation_jobs WHERE state IN ('generating','validating','committing','pushing')`,
    )
  ).rows;
  if (active.length >= 3 || active.some(exclusive)) return;
  const pending = (
    await conn.query<AutomationSlot>(
      `SELECT ${fields} FROM automation_jobs WHERE state IN ('queued','queued_validate','queued_commit','queued_push') ORDER BY updated_at,created_at,id FOR UPDATE SKIP LOCKED LIMIT 64`,
    )
  ).rows;
  const selected = nextAutomation(active, pending);
  if (!selected) return;
  const state = (
    {
      queued: "generating",
      queued_validate: "validating",
      queued_commit: "committing",
      queued_push: "pushing",
    } as Record<string, string>
  )[selected.state];
  const job = (
    await conn.query(
      "UPDATE automation_jobs SET state=$2,updated_at=now() WHERE id=$1 AND state=$3 RETURNING *",
      [selected.id, state, selected.state],
    )
  ).rows[0];
  if (job) return { ...job, state: selected.state, active: state };
}
