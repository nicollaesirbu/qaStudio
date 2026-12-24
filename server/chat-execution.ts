import { randomUUID } from "node:crypto";
import { z } from "zod";
import { db, query } from "./db";
import { storyKey, functionalHash } from "./domain";
import { targetURL } from "./execution-plan";
import { codexStatus } from "./codex";

const input = z
  .object({
    requestKey: z.string().uuid(),
    target: z.string().url().max(1000),
    environment: z.string().trim().min(1).max(100),
    build: z.string().trim().min(1).max(200),
    cases: z
      .array(
        z
          .object({
            id: z.string().uuid(),
            revision: z.number().int().positive(),
          })
          .strict(),
      )
      .min(1)
      .max(100),
  })
  .strict();

export async function queueChatExecution(
  user: string,
  project: string,
  story: string,
  body: unknown,
) {
  if (user !== "owner")
    throw Object.assign(Error("Only the local owner can run browser tests."), {
      statusCode: 403,
    });
  storyKey.parse(story);
  const b = input.parse(body);
  let target;
  try {
    target = targetURL(b.target);
  } catch (error) {
    throw Object.assign(error as Error, { statusCode: 400 });
  }
  const conflict = (message: string): never => {
    throw Object.assign(Error(message), { statusCode: 409 });
  };
  if (!(await codexStatus(user)).available)
    conflict("Connect Codex CLI before running browser tests.");
  const fingerprint = functionalHash([
    project,
    story,
    target,
    b.environment,
    b.build,
    b.cases,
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
 WHERE c.user_id=$1 AND c.project=$2 AND c.source_id=$3 AND c.id=ANY($4::uuid[]) FOR SHARE`,
      [...params, b.cases.map((c) => c.id)],
    );
    if (
      rows.length !== b.cases.length ||
      !b.cases.every((c) =>
        rows.some(
          (r) =>
            r.id === c.id &&
            r.revision === c.revision &&
            !r.needs_clarification,
        ),
      )
    )
      conflict(
        "Selection changed, needs clarification or is unavailable. Review the current cases.",
      );
    const messageId = (
      await conn.query(
        "INSERT INTO messages(user_id,project,story_id,agent,role,body) VALUES($1,$2,$3,'executor','user',$4) RETURNING id",
        [
          ...params,
          `Execute ${rows.length} selected browser test(s) for ${story}.`,
        ],
      )
    ).rows[0].id;
    for (const [i, selected] of b.cases.entries()) {
      const snapshot = {
        ...rows.find((r) => r.id === selected.id),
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
          b.environment,
          b.build,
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
    `SELECT snapshot->>'chatMessage' AS message, snapshot->>'title' AS title,snapshot->>'revision' AS revision,
 jsonb_array_length(snapshot->'steps') AS total, id,state,verdict,reason,target,environment,build,ai_configuration,created_at,
 (SELECT jsonb_agg(jsonb_build_object('step',s->'step','status',s->'status','actual',s->'actual','expected',s->'expected','evidence',s->'evidence')) FROM jsonb_array_elements(results) s) AS steps
 FROM browser_executions WHERE user_id=$1 AND project=$2 AND snapshot->>'source_id'=$3 AND snapshot->>'chatMessage'=ANY($4::text[]) ORDER BY created_at`,
    [user, project, story, messages.map((m) => m.id)],
  );
  for (const m of messages)
    m.executions = rows.filter((r) => r.message === String(m.id));
}
