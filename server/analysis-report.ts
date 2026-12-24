import type { FastifyInstance } from "fastify";
import { db, query } from "./db";
import { z } from "zod";
import { storyKey } from "./domain";
import {
  confirmCriterion,
  criterionReview,
  designRows,
  importedCriteria,
  reviewAction,
  reviewSubject,
  type SavedDraft,
} from "./analysis-review";
import { renderWorkbook } from "./execution-report";
type DesignRow = SavedDraft & {
  source_title: string;
  source_body?: string;
  title: string;
};

export function analysisReport(rows: DesignRow[]) {
  if (!rows.length) throw Error("No saved test cases for this story.");
  const source = storyKey.parse(rows[0].source_id);
  const criteria = importedCriteria(rows[0].source_body);
  const labels = new Set<string>();
  const cases = rows.map((row) => {
    if (source !== row.source_id || !row.steps.length)
      throw Error("The analysis contains incomplete or unrelated cases.");
    // Keep the same short label across downloads. Full IDs remain available for execution joins.
    const short = "TC-" + row.id.slice(0, 8).toUpperCase();
    const label = labels.has(short) ? row.id : short;
    labels.add(label);
    const origin = row.analysis_origin;
    const review = criterionReview(row, criteria);
    const edited =
      origin &&
      origin.functionalHash !== row.functional_hash &&
      !review?.confirmed;
    const match = review?.confirmed
      ? "Manually confirmed"
      : edited
        ? "Steps changed since analysis"
        : !origin?.revision
          ? "Revision not captured"
          : origin.revision !== row.source_revision
            ? "Different imported revision"
            : "Same imported revision";
    return {
      label,
      id: row.id,
      title: row.title,
      revision: row.revision,
      hash: row.functional_hash,
      originalHash: origin?.functionalHash ?? null,
      confirmedAt: review?.confirmedAt ?? null,
      steps: row.steps,
      status: row.needs_clarification ? "Needs clarification" : "Ready",
      criterion: edited
        ? "Review changed steps"
        : origin?.criterion || "Not captured",
      decision: row.needs_clarification
        ? (!edited && origin?.clarification) ||
          "Review the expected results with the product owner."
        : null,
      sourceRevision: origin?.revision || "Not captured",
      match,
    };
  });
  const requirements = criteria.map((text, index) => {
    const quoted = cases.filter((c, i) => {
      const excerpt = rows[i].analysis_origin?.criterion;
      return (
        (c.match === "Same imported revision" ||
          c.match === "Manually confirmed") &&
        excerpt &&
        text.includes(excerpt) &&
        criteria.filter((item) => item.includes(excerpt)).length === 1
      );
    });
    return {
      reference: "AC" + (index + 1),
      text,
      ready: quoted.filter((c) => c.status === "Ready").map((c) => c.label),
      pending: quoted.filter((c) => c.status !== "Ready").map((c) => c.label),
    };
  });
  return {
    source,
    title: rows[0].source_title,
    revision: rows[0].source_revision,
    requirements,
    cases,
  };
}

export function analysisRoutes(
  app: FastifyInstance,
  membership: (req: any, project: string) => Promise<unknown>,
) {
  const path = "/api/projects/:project/cases/:id/criterion";
  async function owner(req: any) {
    if (req.actor.id !== "owner")
      throw Object.assign(
        Error("Only the local owner can confirm a criterion."),
        { statusCode: 403 },
      );
    await membership(req, req.params.project);
    return [
      req.actor.id,
      req.params.project,
      z.string().uuid().parse(req.params.id),
    ];
  }
  app.get(path, async (req: any, reply) => {
    const keys = await owner(req);
    const [row] = await query(`${designRows} AND c.id=$3`, keys);
    if (!row) return reply.code(404).send({ error: "Case not found." });
    return { review: criterionReview(row, importedCriteria(row.source_body)) };
  });
  app.post(path, async (req: any, reply) => {
    const keys = await owner(req);
    const { confirm, ...input } = confirmCriterion.parse(req.body);
    const client = await db.connect();
    try {
      await client.query("BEGIN");
      await client.query(
        "SELECT id FROM cases WHERE user_id=$1 AND project=$2 AND id=$3 FOR UPDATE",
        keys,
      );
      // Read the latest receipt after acquiring the case lock, including a parallel confirmation.
      const [fresh] = (
        await client.query(`${designRows} AND c.id=$3 FOR SHARE OF s`, keys)
      ).rows;
      const review =
        fresh && criterionReview(fresh, importedCriteria(fresh.source_body));
      if (
        !review ||
        !Object.entries(input).every(
          ([key, value]) => review[key as keyof typeof input] === value,
        )
      ) {
        await client.query("ROLLBACK");
        return reply.code(409).send({
          error:
            "This case or source has changed or cannot be confirmed. Reopen the latest case and review the criterion.",
        });
      }
      if (!review.confirmed) {
        const [receipt] = (
          await client.query(
            "INSERT INTO audit(user_id,action,subject) VALUES($1,$2,$3) RETURNING created_at",
            [req.actor.id, reviewAction, reviewSubject(review)],
          )
        ).rows;
        review.confirmedAt = receipt.created_at;
        review.confirmed = true;
      }
      await client.query("COMMIT");
      return { review };
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  });
  app.get(
    "/api/projects/:project/stories/:story/analysis.xlsx",
    async (req: any, reply) => {
      const { project } = req.params;
      await membership(req, project);
      const story = storyKey.parse(req.params.story);
      const rows = await query(
        `${designRows} AND s.id=$3 ORDER BY c.created_at,c.id`,
        [req.actor.id, project, story],
      );
      if (!rows.length)
        return reply
          .code(404)
          .send({ error: "No saved test cases for this story." });
      const report = analysisReport(rows);
      let data: Buffer;
      try {
        data = await renderWorkbook("analysis", report);
      } catch {
        return reply.code(503).send({
          error:
            "Excel export is unavailable. Check the local spreadsheet runtime or download CSV.",
        });
      }
      return reply
        .type(
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        )
        .header(
          "Content-Disposition",
          `attachment; filename="${story}_test_analysis.xlsx"`,
        )
        .header("Cache-Control", "no-store")
        .send(data);
    },
  );
}
