import { isMember } from "./team-policy";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db, query } from "./db";
import { storyKey, functionalHash } from "./domain";
import { headlessTarget, flowDev } from "./headless-target";
import { executionCommand } from "../execution-command";
import { codexStatus } from "./codex";

const input = z
  .object({
    requestKey: z.string().uuid(),
    retryId: z.string().uuid().optional(),
    ownedOnly: z.literal(true).optional(),
    selection: z
      .array(
        z.strictObject({
          id: z.string().uuid(),
          revision: z.number().int().positive(),
        }),
      )
      .min(1)
      .max(200)
      .optional(),
    message: z.string().trim().max(200).refine(executionCommand),
  })
  .strict();

export async function queueChatExecution(
  user: string,
  project: string,
  story: string,
  body: unknown,
) {
  if (user !== "owner" && !isMember(user))
    throw Object.assign(Error("Only the local owner can run browser tests."), {
      statusCode: 403,
    });
  storyKey.parse(story);
  const b = input.parse(body);
  const target = headlessTarget(project);
  const conflict = (message: string): never => {
    throw Object.assign(Error(message), { statusCode: 409 });
  };
  if (b.ownedOnly && (project !== "FL" || target !== flowDev))
    conflict("Isolated fixture execution requires the Flow Dev target.");
  if (b.selection && b.retryId)
    conflict("Choose either selected cases or one previous execution.");
  if (!(await codexStatus(user)).available)
    conflict("Connect your AI provider before running browser tests.");
  const fingerprint = functionalHash([
    project,
    story,
    target,
    b.message,
    ...(b.retryId ? [b.retryId] : []),
    ...(b.selection ? [b.selection] : []),
    ...(b.ownedOnly ? ["isolated"] : []),
  ]);
  const conn = await db.connect();
  try {
    await conn.query("BEGIN");
    await conn.query("SELECT pg_advisory_xact_lock(431003)");
    const prior = (
      await conn.query(
        "SELECT snapshot FROM browser_executions WHERE user_id=$1 AND request_key=$2",
        [user, b.requestKey],
      )
    ).rows[0];
    if (prior) {
      if (prior.snapshot.chatFingerprint !== fingerprint)
        conflict("Request key already used.");
      await conn.query("COMMIT");
      return { messageId: prior.snapshot.chatMessage };
    }
    const params = [user, project, story];
    if (
      (
        await conn.query(
          "SELECT 1 FROM browser_executions WHERE user_id=$1 AND project=$2 AND snapshot->>'source_id'=$3 AND snapshot ? 'chatMessage' AND state IN ('queued','running')",
          params,
        )
      ).rowCount
    )
      conflict("A browser run is already active for this story.");
    const { rows } = await conn.query(
      `SELECT c.*,s.revision AS source_revision FROM cases c JOIN sources s ON (c.user_id,c.project,c.source_id)=(s.user_id,s.project,s.id)
 WHERE c.user_id=$1 AND c.project=$2 AND c.source_id=$3 ORDER BY c.created_at,c.id FOR SHARE`,
      params,
    );
    let eligible = rows.filter((c) => !c.needs_clarification);
    let ownedOnly = b.ownedOnly;
    if (b.selection) {
      const selection = new Map(b.selection.map((c) => [c.id, c.revision]));
      eligible = eligible.filter((c) => selection.get(c.id) === c.revision);
      if (eligible.length !== b.selection.length)
        conflict(
          "A selected case changed, needs clarification or is outside this story. Refresh and review the selection.",
        );
    }
    if (b.retryId) {
      const prior = (
        await conn.query(
          "SELECT case_id,snapshot FROM browser_executions WHERE id=$1 AND user_id=$2 AND project=$3 AND snapshot->>'source_id'=$4 AND snapshot ? 'chatMessage' AND verdict IS NOT NULL AND state NOT IN ('queued','running')",
          [b.retryId, ...params],
        )
      ).rows[0];
      ownedOnly = prior?.snapshot.ownedOnly || ownedOnly;
      eligible = eligible.filter(
        (c) =>
          c.id === prior?.case_id &&
          prior.snapshot.functional_hash === c.functional_hash &&
          prior.snapshot.revision === c.revision,
      );
      if (!eligible.length)
        conflict(
          "The selected case is unavailable, changed or needs clarification. Review the current case.",
        );
    }
    if (
      ownedOnly &&
      eligible.some(
        (c) =>
          c.analysis_origin?.revision &&
          c.analysis_origin.revision !== c.source_revision,
      )
    )
      conflict(
        "The imported source revision changed. Review the analysis before executing.",
      );
    if (!eligible.length)
      conflict(
        rows.length
          ? "Blocked — all saved cases need clarification."
          : "Blocked — this story has no saved cases.",
      );
    const messageId = (
      await conn.query(
        "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES($1,$2,$3,'executor','user',$4) RETURNING id",
        [...params, b.retryId ? "Run again · " + eligible[0].title : b.message],
      )
    ).rows[0].id;
    for (const [i, selected] of eligible.entries()) {
      const snapshot = {
        ...selected,
        ownedOnly,
        chatExcluded:
          b.retryId || b.selection ? 0 : rows.length - eligible.length,
        retryOf: b.retryId,
        excludedCases:
          i === 0 && !b.retryId && !b.selection
            ? rows
                .filter((c) => c.needs_clarification)
                .map(({ id, title, source_id, functional_hash }) => ({
                  id,
                  title,
                  source_id,
                  functional_hash,
                }))
            : undefined,
        chatMessage: messageId,
        chatFingerprint: fingerprint,
      };
      await conn.query(
        `INSERT INTO browser_executions(id,user_id,project,case_id,snapshot,target,environment,build,request_key,state,created_at)
 VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued',clock_timestamp())`,
        [
          randomUUID(),
          user,
          project,
          selected.id,
          snapshot,
          target,
          target === flowDev ? "Dev" : "Web",
          "Not captured",
          i === 0 ? b.requestKey : randomUUID(),
        ],
      );
    }
    await conn.query("COMMIT");
    return { messageId };
  } catch (error) {
    await conn.query("ROLLBACK");
    throw error;
  } finally {
    conn.release();
  }
}

export async function attachExecutions(
  messages: any[],
  user: string,
  project: string,
  story: string,
) {
  if (!messages.length) return;
  const rows = await query(
    `SELECT snapshot->>'chatMessage' AS message,(snapshot->>'chatExcluded')::integer AS excluded, snapshot->>'title' AS title,snapshot->>'revision' AS revision,
 jsonb_array_length(snapshot->'steps') AS total, id,state,verdict,reason,target,environment,build,ai_configuration,created_at,
 (SELECT jsonb_agg(jsonb_build_object('step',s->'step','status',s->'status','actual',s->'actual','expected',s->'expected','evidence',s->'evidence','diagnostics',s->'diagnostics','cleanup',s->'cleanup','visualTurns',s->'visualTurns','scripts',jsonb_array_length(coalesce(s->'scripts','[]')))) FROM jsonb_array_elements(results) s) AS steps
 FROM browser_executions WHERE user_id=$1 AND project=$2 AND snapshot->>'source_id'=$3 AND snapshot->>'chatMessage'=ANY($4::text[]) ORDER BY created_at`,
    [user, project, story, messages.map((m) => m.id)],
  );
  for (const m of messages)
    m.executions = rows.filter((r) => r.message === String(m.id));
}
