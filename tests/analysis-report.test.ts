import test from "node:test";
import assert from "node:assert/strict";
import { analysisReport } from "../server/analysis-report";
import { acceptanceList } from "../server/analysis-criteria";
import { analysisContext } from "../server/analysis-context";
import {
  analysisContract,
  analysisOrigin,
  parseAnalysis,
} from "../server/test-analysis";
import { allowedRoute } from "../server/team-workspace";
import { criterionReview, reviewSubject } from "../server/analysis-review";
import { functionalHash, runInput } from "../server/domain";
import { randomUUID } from "node:crypto";

const source = {
  id: "FL-901",
  title: "[AP Wiki] Specification links",
  revision: "v7",
  description: "A task links\nto its specification.",
};
const scenario = {
  title: "Open the specification",
  needsClarification: false,
  criterion: "A task links to its specification.",
  steps: [
    {
      action: "Open the task",
      data: "T",
      expected: "A link to the specification is visible.",
    },
  ],
};
const origin = analysisOrigin(source, scenario);
const row = {
  id: randomUUID(),
  source_id: source.id,
  source_title: source.title,
  source_revision: source.revision,
  title: scenario.title,
  revision: 1,
  steps: scenario.steps,
  needs_clarification: false,
  functional_hash: origin.functionalHash,
  analysis_origin: origin,
};

test("Design reviews include only complete scoped steps, redact sensitive data and report omissions", () => {
  const draft = {
    id: row.id,
    title: row.title,
    revision: row.revision,
    needsClarification: false,
  };
  const stored = {
    ...row,
    steps: [
      {
        ...scenario.steps[0],
        data: "password=private-phrase owner@example.test",
      },
    ],
  };
  const input = analysisContext(
    {
      id: source.id,
      title: source.title,
      cases: [
        draft,
        { ...draft, id: "edited", revision: 2 },
        { ...draft, id: "huge" },
      ],
    },
    [
      stored,
      { ...row, id: "edited" },
      {
        ...row,
        id: "other",
        steps: [{ ...scenario.steps[0], data: "unrelated" }],
      },
      {
        ...row,
        id: "huge",
        steps: Array(50).fill({ ...scenario.steps[0], data: "x".repeat(1500) }),
      },
    ],
  );
  assert.doesNotMatch(input, /private-phrase|owner@example|unrelated|xxxx/);
  const context = JSON.parse(input);
  assert.equal(context.omittedCases, 2);
  assert.equal(context.cases.length, 1);
  assert.equal(context.cases[0].criterion, scenario.criterion);
  assert.equal(context.cases[0].steps[0].expected, scenario.steps[0].expected);
});

test("Only unique, verbatim criteria from the current source revision link cases in the requirements table", () => {
  const description =
    "<p>Context</p><p><strong>Критерии приёмки</strong></p><ul><li><p>A task links to its <em>specification</em>.</p></li><li><p>A task links to its owner.</p></li><li>Never expose A &amp; B.</li></ul><p>Example</p><ul><li>Unrelated</li></ul>";
  const first = { ...row, source_body: JSON.stringify({ description }) };
  const cited = {
    ...row,
    id: randomUUID(),
    needs_clarification: true,
    analysis_origin: { ...origin, criterion: "Never expose A & B." },
  };
  const old = {
    ...row,
    id: randomUUID(),
    analysis_origin: { ...origin, criterion: "to its owner.", revision: "v1" },
  };
  const ambiguous = {
    ...row,
    id: randomUUID(),
    analysis_origin: { ...origin, criterion: "A task links" },
  };
  const report = analysisReport([first, cited, old, ambiguous]);
  assert.deepEqual(
    report.requirements.map((r) => r.reference),
    ["AC1", "AC2", "AC3"],
  );
  assert.deepEqual(report.requirements[0].ready, [report.cases[0].label]);
  assert.deepEqual(report.requirements[1].ready, []);
  assert.deepEqual(report.requirements[2].pending, [report.cases[1].label]);
  assert.equal(
    acceptanceList("<p>Example</p><ul><li>Test</li></ul>").length,
    0,
  );
  assert.deepEqual(
    acceptanceList("<p>Готово, когда</p><ol><li>Сохранено</li></ol>"),
    ["Сохранено"],
  );
  assert.deepEqual(
    acceptanceList("<h3>Acceptance criteria</h3><ul><li>A</li></ul>"),
    ["A"],
  );
});

test("Excel analysis asks for independent cases tied to current requirements and isolated Wiki setup", () => {
  const request = runInput.parse({
    agent: "analysis",
    storyId: source.id,
    analysisFormat: "xlsx",
    message: "Generate",
    requestKey: randomUUID(),
  });
  assert.equal(request.analysisFormat, "xlsx");
  const prompt = analysisContract("xlsx", source);
  assert.match(prompt, /The user selected Excel/);
  assert.match(prompt, /exact contiguous quote/);
  assert.match(prompt, /independent cases/);
  assert.match(prompt, /Prepare isolated Wiki fixtures/);
  assert.doesNotMatch(
    analysisContract("csv", { ...source, id: "JM3-123" }),
    /Wiki fixtures/,
  );
  assert.equal(origin.criterion, scenario.criterion);
  const mismatch = analysisOrigin(source, {
    ...scenario,
    criterion: "Users can rename linked tasks.",
  });
  assert.equal(mismatch.criterion, null);
  assert.match(mismatch.clarification!, /does not match/);
  for (const invalid of [
    { ...scenario, title: " " },
    { ...scenario, steps: [{ ...scenario.steps[0], action: "\n" }] },
    { ...scenario, steps: [{ ...scenario.steps[0], expected: " \t" }] },
    { ...scenario, steps: [{ ...scenario.steps[0], verdict: "Passed" }] },
  ])
    assert.throws(
      () =>
        parseAnalysis(JSON.stringify({ message: "Review", cases: [invalid] })),
      /No cases were saved/,
    );
});

test("Analysis maps source excerpts to unchanged steps and labels missing or outdated provenance", () => {
  const report = analysisReport([
    row,
    {
      ...row,
      id: randomUUID(),
      needs_clarification: true,
      analysis_origin: {
        ...origin,
        revision: "v5",
        clarification: "Which role can open the page?",
      },
    },
    { ...row, id: randomUUID(), analysis_origin: null },
    { ...row, id: randomUUID(), revision: 2, functional_hash: "changed" },
  ]);
  assert.equal(report.cases[0].criterion, scenario.criterion);
  assert.equal(report.cases[0].sourceRevision, "v7");
  assert.equal(report.cases[0].status, "Ready");
  assert.equal(report.cases[1].status, "Needs clarification");
  assert.equal(report.cases[1].decision, "Which role can open the page?");
  assert.equal(report.cases[1].match, "Different imported revision");
  assert.equal(report.cases[2].sourceRevision, "Not captured");
  assert.equal(report.cases[3].match, "Steps changed since analysis");
  assert.notEqual(report.cases[3].criterion, scenario.criterion);
  assert.throws(() => analysisReport([]), /No saved/);
  assert.throws(
    () => analysisReport([row, { ...row, source_id: "FL-902" }]),
    /unrelated/,
  );
  assert.throws(() => analysisReport([{ ...row, steps: [] }]), /incomplete/);
  const url = "/projects/FL/stories/FL-901/analysis.xlsx";
  assert.equal(allowedRoute(url, "GET"), true);
  assert.equal(allowedRoute(url, "POST"), false);
  assert.equal(
    allowedRoute("/projects/FL/stories/../analysis.xlsx", "GET"),
    false,
  );
});

test("Confirmation applies only to the reviewed revision and exact unique acceptance criterion", () => {
  const description =
    "<h2>Acceptance criteria</h2><ul><li>A task links to its specification. Only readers can see the link.</li></ul>";
  const criteria = acceptanceList(description);
  const steps = [{ ...scenario.steps[0], data: "Synthetic reader" }];
  const edited = {
    ...row,
    source_body: description,
    steps,
    revision: 2,
    functional_hash: functionalHash(steps),
  };
  const review = criterionReview(edited, criteria)!;
  assert.equal(review.confirmed, false);
  assert.equal(review.criterion, scenario.criterion);
  assert.equal(analysisReport([edited]).requirements[0].ready.length, 0);
  const reviewed = {
    ...edited,
    review_subject: reviewSubject(review),
    reviewed_at: new Date(),
  };
  assert.ok(!reviewed.review_subject.includes("specification"));
  const report = analysisReport([reviewed]);
  assert.equal(report.cases[0].match, "Manually confirmed");
  assert.equal(report.cases[0].originalHash, origin.functionalHash);
  assert.equal(report.cases[0].hash, edited.functional_hash);
  assert.equal(report.cases[0].criterion, scenario.criterion);
  assert.deepEqual(report.requirements[0].ready, [report.cases[0].label]);
  const fresh = { ...source, description };
  function context(
    stored: Parameters<typeof analysisReport>[0][number],
    verified = fresh,
  ) {
    return JSON.parse(
      analysisContext(
        {
          ...source,
          cases: [
            { ...stored, needsClarification: stored.needs_clarification },
          ],
        },
        [stored],
        verified,
      ),
    ).cases[0];
  }
  assert.equal(context(edited).criterion, undefined);
  assert.equal(context(reviewed).criterion, scenario.criterion);
  assert.equal(context(reviewed).criterionReview, "Manually confirmed");
  assert.equal(
    context(reviewed, { ...fresh, revision: "v8" }).criterion,
    undefined,
  );
  assert.equal(
    context(reviewed, { ...fresh, description: "No list" }).criterion,
    undefined,
  );
  for (const invalid of [
    { ...reviewed, id: randomUUID() },
    { ...reviewed, revision: 3 },
    { ...reviewed, steps: scenario.steps },
    { ...reviewed, functional_hash: "x".repeat(64) },
    { ...reviewed, needs_clarification: true },
    { ...reviewed, source_revision: "v8" },
    { ...reviewed, analysis_origin: null },
    {
      ...reviewed,
      analysis_origin: { ...origin, functionalHash: "0".repeat(64) },
    },
    { ...reviewed, analysis_origin: { ...origin, criterion: "Only readers" } },
  ]) {
    assert.equal(analysisReport([invalid]).requirements[0].ready.length, 0);
    assert.equal(context(invalid).criterion, undefined);
  }
  for (const absentOrRepeated of [
    [],
    ["Different"],
    [...criteria, ...criteria],
    [criteria[0].repeat(2)],
  ])
    assert.equal(criterionReview(edited, absentOrRepeated), null);
  assert.equal(
    criterionReview(reviewed, [criteria[0] + " Extra qualifications."])
      ?.confirmed,
    false,
  );
  assert.equal(criterionReview(row, criteria), null);
  const path = "/projects/FL/cases/" + row.id + "/criterion";
  assert.equal(allowedRoute(path, "GET"), false);
  assert.equal(allowedRoute(path, "POST"), false);
});
