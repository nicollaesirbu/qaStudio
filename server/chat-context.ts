import { z } from "zod";
import { agents, storyKey } from "./domain";
import { query } from "./db";

export const clearContextInput = z
  .object({
    agent: z.enum(agents),
    storyId: storyKey.optional(),
    lastMessageId: z.string().regex(/^[1-9]\d{0,18}$/),
  })
  .strict()
  .refine(({ agent, storyId }) => !storyId || agent !== "regression");

// Shared by the transcript, the worker's prompt history and the reset operation.
export const activeConversation = `user_id=$1 AND project=$2 AND agent=$3
  AND story_id IS NOT DISTINCT FROM $4::text AND archived_at IS NULL`;

export async function clearContext(
  user: string,
  project: string,
  input: z.infer<typeof clearContextInput>,
) {
  // Use one snapshot for the checks and update. A stale tab cannot archive
  // a newer conversation, or detach an execution from its live controls.
  const [result] = await query(
    `WITH guard AS (
       SELECT EXISTS (
         SELECT 1 FROM runs WHERE user_id=$1 AND project=$2 AND agent=$3
           AND request->>'storyId' IS NOT DISTINCT FROM $4::text
           AND state IN ('queued','running')
       ) OR ($3='executor' AND EXISTS (
         SELECT 1 FROM browser_executions WHERE user_id=$1 AND project=$2
           AND snapshot->>'source_id'=$4 AND snapshot ? 'chatMessage'
           AND state IN ('queued','running')
       )) AS busy,
       (SELECT id::text FROM messages WHERE ${activeConversation}
         ORDER BY messages.id DESC LIMIT 1) AS latest
     ), archived AS (
       UPDATE messages SET archived_at=now() FROM guard
       WHERE ${activeConversation} AND NOT guard.busy AND guard.latest=$5
       RETURNING id
     )
     SELECT busy, EXISTS(SELECT 1 FROM archived) AS cleared FROM guard`,
    [user, project, input.agent, input.storyId ?? null, input.lastMessageId],
  );
  if (!result.cleared)
    throw Object.assign(
      Error(
        result.busy
          ? "Wait for the active request or test run to finish before clearing context."
          : "This conversation has changed. Refresh and try again.",
      ),
      { statusCode: 409 },
    );
  return { ok: true };
}
