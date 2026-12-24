// Independent stories may be analyzed together. Keep ordered conversation
// history within a story and a single lane for general chats.
export const analysisSlots = 3;
export const claimConversation = `
 SELECT q.* FROM runs q
 WHERE q.state='queued'
 AND (SELECT count(*) FROM runs WHERE state='running') < $1
 AND NOT EXISTS (
    SELECT 1 FROM runs r WHERE r.state='running'
    AND (
      (q.user_id=r.user_id AND q.project=r.project
        AND (q.request->>'storyId') IS NOT DISTINCT FROM (r.request->>'storyId'))
      OR ((q.agent<>'analysis' OR NOT q.request ? 'storyId')
          AND (r.agent<>'analysis' OR NOT r.request ? 'storyId'))
    )
 )
 ORDER BY q.created_at,q.id FOR UPDATE OF q SKIP LOCKED LIMIT 1`;

// Keep a lane busy through all cleanup, even if a request is cancelled in the UI.
export function workerLanes(jobs: Record<string, () => Promise<unknown>>) {
  const active = new Map<string, Promise<void>>();
  let closing = false;
  return {
    poll() {
      if (closing) return;
      for (const [name, job] of Object.entries(jobs)) {
        if (active.has(name)) continue;
        active.set(
          name,
          Promise.resolve()
            .then(job)
            .then(
              () => {},
              () => {
                console.error("Worker failed to process", name);
              },
            )
            .finally(() => active.delete(name)),
        );
      }
    },
    async drain() {
      closing = true;
      await Promise.all(active.values());
    },
  };
}

// Only explicitly isolated browser runs may share the browser queue. Ordinary
// reviewed plans and single-session runs still have exclusive access.
export const browserSlots = 3;
export const claimBrowser = `
 WITH active AS (
   SELECT case_id, snapshot @> '{"ownedOnly":true}'::jsonb AS isolated
   FROM browser_executions WHERE state IN ('running','planning')
 )
 SELECT q.* FROM browser_executions q
 WHERE q.state IN ('queued_plan','queued')
 AND (SELECT count(*) FROM active) < $1
 AND NOT EXISTS (SELECT 1 FROM active a
     WHERE NOT a.isolated OR a.case_id=q.case_id
     OR NOT q.snapshot @> '{"ownedOnly":true}'::jsonb)
 ORDER BY q.created_at, q.id FOR UPDATE OF q SKIP LOCKED LIMIT 1`;
