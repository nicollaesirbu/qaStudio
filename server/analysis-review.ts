import { z } from "zod";
import { acceptanceList } from "./analysis-criteria";
import { caseInput, functionalHash, storyKey } from "./domain";
import type { analysisOrigin, AnalysisResult } from "./test-analysis";

export type SavedDraft = {
  id: string;
  revision: number;
  source_id: string;
  source_revision: string;
  needs_clarification: boolean;
  functional_hash: string;
  steps: AnalysisResult["cases"][number]["steps"];
  analysis_origin: ReturnType<typeof analysisOrigin> | null;
  review_subject?: string | null;
  reviewed_at?: Date | null;
};

// Keep approvals append-only. The prefix allows a single-snapshot join without
// recording the requirement, editor data, steps or source body in audit.
export const reviewAction = "analysis.criterion.confirm";
export const designRows = `
  SELECT c.id,c.source_id,c.title,c.revision,c.steps,c.needs_clarification,
         c.functional_hash,c.analysis_origin,s.title AS source_title,
         s.revision AS source_revision,s.body AS source_body,
         review.subject AS review_subject,review.created_at AS reviewed_at
  FROM sources s JOIN cases c ON (c.user_id,c.project,c.source_id)=(s.user_id,s.project,s.id)
  LEFT JOIN LATERAL (
    SELECT subject,created_at FROM audit
    WHERE user_id=c.user_id AND action='${reviewAction}'
      AND subject LIKE c.id::text || ':' || c.revision::text || ':%'
    ORDER BY id DESC LIMIT 1
  ) review ON true
  WHERE s.user_id=$1 AND s.project=$2`;

export function importedCriteria(body = "") {
  let description = body;
  try {
    const parsed = JSON.parse(body);
    if (typeof parsed?.description === "string")
      description = parsed.description;
  } catch {
    // Older imports can contain the description alone.
  }
  return acceptanceList(description);
}

const hash = z.string().regex(/^[a-f0-9]{64}$/);
export const confirmCriterion = z.strictObject({
  caseId: z.string().uuid(),
  revision: z.number().int().positive(),
  functionalHash: hash,
  sourceId: storyKey,
  sourceRevision: z.string().min(1),
  criterion: z.string().min(1).max(2000),
  confirm: z.literal(true),
});

export function reviewSubject(review: {
  caseId: string;
  revision: number;
  functionalHash: string;
  originalHash: string;
  sourceId: string;
  sourceRevision: string;
  criterion: string;
  requirement: string;
}) {
  return [
    review.caseId,
    review.revision,
    review.originalHash,
    review.functionalHash,
    functionalHash([
      review.sourceId,
      review.sourceRevision,
      review.criterion,
      review.requirement,
    ]),
  ].join(":");
}

export function criterionReview(row: SavedDraft, criteria: string[]) {
  const origin = row.analysis_origin;
  const excerpt = origin?.criterion;
  if (
    row.revision < 2 ||
    row.needs_clarification ||
    !excerpt ||
    !origin?.revision ||
    origin.revision !== row.source_revision ||
    !hash.safeParse(origin.functionalHash).success ||
    origin.functionalHash === row.functional_hash
  )
    return null;
  const matches = criteria.filter((text) => text.includes(excerpt));
  const requirement = matches[0];
  if (
    matches.length !== 1 ||
    requirement.indexOf(excerpt) !== requirement.lastIndexOf(excerpt)
  )
    return null;
  // PostgreSQL jsonb changes key order. Recover the order used by the case edit endpoint.
  const steps = caseInput.shape.steps.safeParse(row.steps);
  if (!steps.success || functionalHash(steps.data) !== row.functional_hash)
    return null;
  const review = {
    caseId: row.id,
    revision: row.revision,
    functionalHash: row.functional_hash,
    originalHash: origin.functionalHash,
    sourceId: row.source_id,
    sourceRevision: origin.revision,
    criterion: excerpt,
    requirement,
  };
  const confirmedAt =
    row.review_subject === reviewSubject(review)
      ? (row.reviewed_at ?? null)
      : null;
  return { ...review, confirmed: !!confirmedAt, confirmedAt };
}
