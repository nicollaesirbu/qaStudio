import type { Story, CaseInfo } from "./StoryBoard";

export function parseScope(text: string, project: string) {
  const keys = [
    ...new Set(
      text
        .trim()
        .toUpperCase()
        .split(/[\s,;]+/)
        .filter(Boolean),
    ),
  ];
  if (keys.length > 50) throw Error("Choose up to 50 items at a time.");
  if (
    keys.some(
      (k) => !k.startsWith(project + "-") || !/^[A-Z][A-Z0-9]*-\d+$/.test(k),
    )
  )
    throw Error("Use issue keys from the selected project only.");
  return keys;
}

export function stageOptions(story: Story) {
  const busy =
    story.active.length > 0 ||
    story.cases.some((c) =>
      ["queued", "running", "planning", "queued_plan"].includes(
        c.executionState || "",
      ),
    );
  const available = (c: CaseInfo) =>
    !busy && !c.needsClarification && !c.sourceChanged;
  return {
    busy,
    analyze: !busy && story.cases.length === 0,
    execute: story.cases.filter((c) => available(c) && !c.verdict),
    generate: story.cases.filter(
      (c) =>
        available(c) &&
        c.verdict === "Passed" &&
        c.executionState === "completed" &&
        c.executionId &&
        !c.automated &&
        !c.automationState,
    ),
  };
}

export const designRequest =
  "Analyze the verified Flow requirements. Generate independent English cases for each acceptance criterion and Definition of Done. Include concrete synthetic data and measurable expected results, one observable action per step. Cite each requirement in its original language. Separate unresolved product decisions from environmental prerequisites. For browser cases use only isolated test fixtures and test accounts. For operational acceptance require review of supplied records. Never contact real users or modify a shared workspace. Do not execute tests.";

// Report the most recent state once per case. A prior verdict is historical
// while execution is queued or a new source revision requires review.
export function scopeSummary(cases: CaseInfo[]) {
  const counts = {
    evidence: 0,
    passed: 0,
    failed: 0,
    blocked: 0,
    automated: 0,
    active: 0,
    clarification: 0,
    changed: 0,
    untested: 0,
  };
  for (const c of cases) {
    if (c.sourceChanged) counts.changed++;
    else if (c.needsClarification) counts.clarification++;
    else if (
      ["queued", "running", "planning", "queued_plan"].includes(
        c.executionState ?? "",
      )
    )
      counts.active++;
    else if (!c.verdict) counts.untested++;
    else {
      if (c.browserEvidence) counts.evidence++;
      if (c.verdict === "Passed") {
        counts.passed++;
        if (c.automated) counts.automated++;
      } else if (c.verdict === "Failed") counts.failed++;
      else if (c.verdict === "Blocked") counts.blocked++;
    }
  }
  return counts;
}

// Only a refusal from the local request limiter is safe to resubmit. Keep the
// original request key. A lost response or provider error is ambiguous.
export function retryDelay(e: unknown) {
  if (!e || typeof e !== "object" || !("studioRetryAfter" in e)) return;
  const seconds = e.studioRetryAfter;
  if (typeof seconds !== "string" || !/^([1-9]|[1-5][0-9]|60)$/.test(seconds))
    return;
  return Number(seconds) * 1000;
}
