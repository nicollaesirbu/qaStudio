import { casesCsv } from "./test-analysis";
import { z } from "zod";
import { query } from "./db";

// Choose the latest result before checking its source. Do not resurrect an
// older pass or its mirrored attempt when a manual case needs to be rerun.
// Attempts without a recorded browser execution retain their legacy fallback.
const currentOutcomes = `
    LEFT JOIN LATERAL (
      SELECT id,state,verdict,environment,build,updated_at,created_at,
          snapshot->>'source_revision' AS run_revision,
          build IS NOT NULL AND build NOT IN ('','Not captured') AND
          results @? '$[*].evidence[*] ? (@ like_regex "^step-[0-9]+[.]png$")' AS browser_evidence
      FROM browser_executions
      WHERE case_id=c.id AND user_id=s.user_id AND project=s.project
        AND snapshot->>'functional_hash'=c.functional_hash
        AND (state='completed' OR jsonb_array_length(results)>0)
        AND verdict IN ('Passed','Failed','Blocked')
      ORDER BY created_at DESC,id DESC LIMIT 1
    ) latest ON true
    LEFT JOIN LATERAL (SELECT latest.*) e
      ON latest.run_revision IS NULL OR latest.run_revision=s.revision
    LEFT JOIN LATERAL (
      SELECT verdict,build,environment,created_at FROM attempts
      WHERE case_id=c.id AND functional_hash=c.functional_hash
      ORDER BY created_at DESC,id DESC LIMIT 1
    ) a ON latest.id IS NULL`;

// Keep the dashboard and agent context on the same definition of current coverage.
// A retry, a second automation job or an older functional revision cannot inflate counts.
export async function storyRows(user: string, project: string, story?: string) {
  const rows = await query(
    `
    SELECT s.id, s.title, s.updated_at,
      c.id AS case_id, c.title AS case_title, c.revision, c.needs_clarification,
      greatest(c.created_at, e.updated_at, a.created_at, j.updated_at) AS activity,
      coalesce(e.verdict,a.verdict) AS verdict, coalesce(e.build,a.build) AS build,
      coalesce(e.environment,a.environment) AS environment, e.state AS execution_state, e.id AS execution_id, e.browser_evidence,
      pending.state AS pending_state, c.analysis_origin->>'revision' IS NOT NULL AND c.analysis_origin->>'revision' <> s.revision AS source_changed,
      j.automated, j.latest AS automation_state
    FROM sources s
    LEFT JOIN cases c ON (c.user_id,c.project,c.source_id)=(s.user_id,s.project,s.id)
    ${currentOutcomes}
    LEFT JOIN LATERAL (
      SELECT state FROM browser_executions
      WHERE case_id=c.id AND user_id=s.user_id AND project=s.project
        AND state IN ('queued','running','planning','queued_plan')
      ORDER BY created_at DESC,id DESC LIMIT 1
    ) pending ON true
    LEFT JOIN LATERAL (
      SELECT bool_or(validation->>'status'='Passed' AND nullif(commit_sha,'') IS NOT NULL) AS automated,
        (array_agg(state ORDER BY created_at DESC,id DESC))[1] AS latest, max(updated_at) AS updated_at
      FROM automation_jobs WHERE case_id=c.id AND user_id=s.user_id AND project=s.project
        AND snapshot #>> '{execution,snapshot,functional_hash}'=c.functional_hash
        AND (snapshot #>> '{execution,snapshot,source_revision}' IS NULL
             OR snapshot #>> '{execution,snapshot,source_revision}'=s.revision)
    ) j ON true
    WHERE s.user_id=$1 AND s.project=$2 AND ($3::text IS NULL OR s.id=$3)
    ORDER BY s.id,c.created_at DESC,c.id
  `,
    [user, project, story ?? null],
  );
  const grouped = new Map<
    string,
    { id: string; title: string; updatedAt: Date; cases: any[] }
  >();
  for (const r of rows) {
    if (!grouped.has(r.id))
      grouped.set(r.id, {
        id: r.id,
        title: r.title,
        updatedAt: r.updated_at,
        cases: [],
      });
    const s = grouped.get(r.id)!;
    if (!r.case_id) continue;
    if (r.activity > s.updatedAt) s.updatedAt = r.activity;
    s.cases.push({
      id: r.case_id,
      title: r.case_title,
      revision: r.revision,
      needsClarification: r.needs_clarification,
      verdict: r.verdict,
      build: r.build,
      environment: r.environment,
      executionState: r.pending_state || r.execution_state,
      executionId: r.execution_id,
      browserEvidence: !!r.browser_evidence,
      sourceChanged: r.source_changed,
      automated: !!r.automated,
      automationState: r.automation_state,
    });
  }
  return [...grouped.values()].sort(
    (a, b) => b.updatedAt.getTime() - a.updatedAt.getTime(),
  );
}

export function storyRoutes(
  app: any,
  membership: (req: any, project: string) => Promise<unknown>,
) {
  app.get(
    "/api/projects/:project/stories/:story/cases.csv",
    async (req: any, reply: any) => {
      await membership(req, req.params.project);
      const story = z
        .string()
        .regex(/^[A-Z][A-Z0-9]*-\d+$/)
        .parse(req.params.story);
      const rows = await query(
        `SELECT c.*, coalesce(e.verdict,a.verdict) AS verdict, coalesce(e.build,a.build) AS build
         FROM cases c JOIN sources s ON (c.user_id,c.project,c.source_id)=(s.user_id,s.project,s.id)
         ${currentOutcomes}
         WHERE c.user_id=$1 AND c.project=$2 AND c.source_id=$3 ORDER BY c.created_at,c.id`,
        [req.actor.id, req.params.project, story],
      );
      if (!rows.length)
        return reply
          .code(404)
          .send({ error: "No saved test cases for this story." });
      return reply
        .header("Content-Type", "text/csv; charset=utf-8")
        .header(
          "Content-Disposition",
          `attachment; filename="${story}_test_cases.csv"`,
        )
        .header("Cache-Control", "no-store")
        .send(casesCsv(rows));
    },
  );
  app.get("/api/projects/:project/stories", async (req: any) => {
    await membership(req, req.params.project);
    const [stories, active] = await Promise.all([
      storyRows(req.actor.id, req.params.project),
      query(
        `SELECT request->>'storyId' AS story_id, agent, state
             FROM runs WHERE user_id=$1 AND project=$2 AND request ? 'storyId'
             AND agent IN ('analysis','executor','automation') AND state IN ('queued','running')
             ORDER BY state DESC, created_at`,
        [req.actor.id, req.params.project],
      ),
    ]);
    return stories.map((story) => ({
      ...story,
      active: active.filter((run) => run.story_id === story.id),
    }));
  });
  app.get(
    "/api/projects/:project/cases/:id/steps",
    async (req: any, reply: any) => {
      await membership(req, req.params.project);
      const [row] = await query(
        "SELECT revision,steps FROM cases WHERE user_id=$1 AND project=$2 AND id=$3",
        [
          req.actor.id,
          req.params.project,
          z.string().uuid().parse(req.params.id),
        ],
      );
      if (!row) return reply.code(404).send({ error: "Case not found." });
      return row;
    },
  );
  app.patch(
    "/api/projects/:project/cases/:id/clarification",
    async (req: any, reply: any) => {
      await membership(req, req.params.project);
      const id = z.string().uuid().parse(req.params.id);
      const { revision, needsClarification } = z
        .object({
          revision: z.number().int().positive(),
          needsClarification: z.boolean(),
        })
        .strict()
        .parse(req.body);
      const [updated] = await query(
        "UPDATE cases SET needs_clarification=$5 WHERE user_id=$1 AND project=$2 AND id=$3 AND revision=$4 RETURNING id,needs_clarification",
        [req.actor.id, req.params.project, id, revision, needsClarification],
      );
      if (!updated)
        return reply.code(409).send({
          error: "Case unavailable or changed. Refresh before updating.",
        });
      return updated;
    },
  );
}
