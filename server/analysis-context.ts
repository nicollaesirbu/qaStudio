import { redactAnalysis } from "./native-analysis-input";
import type { AnalysisSource } from "./test-analysis";
import { acceptanceList } from "./analysis-criteria";
import { criterionReview, type SavedDraft } from "./analysis-review";

type Story = {
  id: string;
  title: string;
  cases: {
    id: string;
    title: string;
    revision: number;
    needsClarification: boolean;
    verdict?: string;
  }[];
};
const redact = (s: string) =>
  redactAnalysis(s).replace(
    /\b[\w.+-]+@[\w.-]+\.[a-z]{2,}\b/gi,
    "[redacted email]",
  );

// Include whole cases only. An incomplete list must not look like a full coverage audit.
export function analysisContext(
  story: Story,
  rows: SavedDraft[],
  source?: AnalysisSource,
) {
  const criteria = source ? acceptanceList(source.description) : [];
  const byId = new Map(rows.map((row) => [row.id, row]));
  const saved = [];
  let remaining = 48000;
  for (const c of story.cases) {
    const draft = byId.get(c.id);
    if (!draft || draft.revision !== c.revision) continue;
    const origin = draft.analysis_origin;
    const sameSource =
      !source ||
      (source.id === draft.source_id &&
        origin?.revision &&
        origin.revision === String(source.revision) &&
        origin.revision === draft.source_revision);
    const manual =
      sameSource &&
      !c.needsClarification &&
      criterionReview(draft, criteria)?.confirmed;
    const current =
      sameSource &&
      (manual || origin?.functionalHash === draft.functional_hash);
    const item = {
      id: c.id,
      title: redact(c.title),
      revision: c.revision,
      needsClarification: c.needsClarification,
      verdict: c.verdict,
      criterionReview: manual ? "Manually confirmed" : undefined,
      criterion:
        current && origin?.criterion ? redact(origin.criterion) : undefined,
      clarification:
        current && c.needsClarification && origin?.clarification
          ? redact(origin.clarification)
          : undefined,
      steps: draft.steps.map(({ action, data, expected }) => ({
        action: redact(action),
        data: redact(data),
        expected: redact(expected),
      })),
    };
    const size = JSON.stringify(item).length + 1;
    if (size > remaining) continue;
    saved.push(item);
    remaining -= size;
  }
  return JSON.stringify({
    id: story.id,
    title: redact(story.title).slice(0, 400),
    cases: saved,
    omittedCases: story.cases.length - saved.length,
  });
}
