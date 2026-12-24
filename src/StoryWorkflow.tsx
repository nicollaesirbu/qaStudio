import { useState, useRef, useEffect } from "react";
import type { Stage, Story, Props } from "./StoryBoard";
import { api, useAccess } from "./workspace";
import {
  designRequest,
  retryDelay,
  parseScope,
  stageOptions,
  scopeSummary,
} from "./story-workflow";
import "./story-workflow.css";

type WorkflowProps = {
  user: string;
  stories: Story[];
  project: string;
  refresh: () => Promise<void>;
  openAgent: Props["openAgent"];
  inspect: (key: string, stage: Stage) => void;
  close: () => void;
};
export function StoryWorkflow({
  user,
  stories,
  project,
  refresh,
  openAgent,
  inspect,
  close,
}: WorkflowProps) {
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const storageKey = "workflow:" + JSON.stringify([user, project]);
  const [scope, setScope] = useState(() => {
      try {
        return parseScope(
          sessionStorage.getItem(storageKey) || "",
          project,
        ).join(", ");
      } catch {
        return "";
      }
    }),
    [category, setCategory] = useState("wiki"),
    [submitting, setSubmitting] = useState(false),
    [summary, setSummary] = useState(""),
    [errors, setErrors] = useState<string[]>([]),
    [review, setReview] = useState("");
  const { can } = useAccess();
  let keys: string[] = [],
    invalid = "";
  try {
    keys = parseScope(scope, project);
  } catch (e: any) {
    invalid = e.message;
  }
  const url = "/projects/" + project;
  const items = keys.map((key) => {
    const story = stories.find((s) => s.id === key);
    return { key, story, next: story && stageOptions(story) };
  });
  const all = items.flatMap((i) => i.story?.cases ?? []);
  const counts = scopeSummary(all);
  const imports = items.filter((i) => !i.story);
  const analysis = items.filter((i) => i.next?.analyze);
  const runs = items.filter((i) => i.next?.execute.length);
  const ready = runs.flatMap((i) => i.next!.execute);
  const passed = items.flatMap((i) => i.next?.generate ?? []);
  const signature = JSON.stringify(ready.map((c) => [c.id, c.revision]));
  const isReviewed = ready.length > 0 && signature === review;
  const active = submitting || !!invalid;
  type Job = { label: string; path: string; body: object };
  async function submit(jobs: Job[], verb: string) {
    setSubmitting(true);
    setErrors([]);
    setReview("");
    setSummary("");
    const issues: string[] = [];
    let count = 0;
    try {
      for (const job of jobs) {
        if (!mounted.current) break;
        try {
          try {
            await api(url + job.path, job.body);
          } catch (error) {
            const delay = retryDelay(error);
            if (!delay) throw error;
            setSummary(
              "Request limit reached. Resuming in " +
                delay / 1000 +
                " seconds.",
            );
            await new Promise((resolve) => setTimeout(resolve, delay));
            if (!mounted.current) break;
            await api(url + job.path, job.body);
          }
          count++;
        } catch (e: any) {
          issues.push(job.label + " — " + e.message);
        }
        setSummary(verb + " " + count + " of " + jobs.length);
      }
    } finally {
      if (!mounted.current) return;
      setErrors(issues);
      try {
        await refresh();
      } finally {
        setSubmitting(false);
      }
    }
  }
  return (
    <section className="flowStage" aria-label="Test workflow">
      <div className="between">
        <strong>Test workflow</strong>
        <button className="link" onClick={close} disabled={submitting}>
          Close workflow
        </button>
      </div>
      <p>
        Review each stage before starting the next. Earlier results and local
        drafts stay in their stories.
      </p>
      <div className="scopeEntry">
        <label>
          Flow issue keys
          <textarea
            rows={2}
            value={scope}
            disabled={submitting}
            onChange={(e) => {
              setScope(e.target.value);
              // Keep valid keys in the current tab only. Approval is never restored.
              try {
                sessionStorage.removeItem(storageKey);
                const parsed = parseScope(e.target.value, project);
                if (parsed.length)
                  sessionStorage.setItem(storageKey, parsed.join(", "));
              } catch {
                /* private browsing or unfinished input */
              }
              setReview("");
              setSummary("");
              setErrors([]);
            }}
            placeholder="FL-101, FL-102"
          />
        </label>
        <button
          className="btn"
          disabled={!imports.length || active}
          onClick={() =>
            submit(
              imports.map(({ key }) => ({
                label: key,
                path: "/sources",
                body: { key },
              })),
              "Imported",
            )
          }
        >
          Import missing ({imports.length})
        </button>
      </div>
      {invalid && <p role="alert">{invalid}</p>}
      {!!items.length && (
        <>
          <div className="scopeSummary" aria-label="Scope summary" role="group">
            <strong>
              {items.length} {items.length === 1 ? "item" : "items"} ·{" "}
              {all.length} {all.length === 1 ? "case" : "cases"}
            </strong>
            <span title="Latest verdicts with a captured build and browser screenshot reference. Includes setup checks.">
              {counts.evidence} with browser evidence
            </span>
            <span>{counts.passed} passed</span>
            <span>{counts.failed} failed</span>
            <span>{counts.blocked} blocked</span>
            <span>{counts.clarification} need clarification</span>
            {counts.changed > 0 && <span>{counts.changed} changed</span>}
            {counts.active > 0 && <span>{counts.active} in progress</span>}
            {counts.untested > 0 && <span>{counts.untested} untested</span>}
            <span>{counts.automated} automated</span>
          </div>
          <div className="scopeList">
            {items.map(({ key, story, next }) => (
              <div className="scopeLine" key={key}>
                <b>{key}</b>
                {story && next ? (
                  <>
                    <button
                      className="link"
                      disabled={submitting}
                      onClick={() => inspect(key, "analysis")}
                    >
                      {story.cases.length} cases
                    </button>
                    <button
                      className="link"
                      disabled={submitting}
                      onClick={() => inspect(key, "executor")}
                    >
                      {next.busy
                        ? "In progress"
                        : scopeSummary(story.cases).passed + " passed"}
                      {!next.busy &&
                        story.cases.some(
                          (c) =>
                            c.verdict === "Failed" || c.verdict === "Blocked",
                        ) && (
                          <small className="scopeDetails">
                            {" "}
                            {scopeSummary(story.cases).failed} failed ·{" "}
                            {scopeSummary(story.cases).blocked} blocked
                          </small>
                        )}
                    </button>
                    <button
                      className="link"
                      disabled={submitting}
                      onClick={() => inspect(key, "automation")}
                    >
                      {scopeSummary(story.cases).automated} automated
                    </button>
                    {story.cases.length > 0 && (
                      <a
                        href={
                          "/api" + url + "/stories/" + key + "/analysis.xlsx"
                        }
                      >
                        Excel
                      </a>
                    )}
                  </>
                ) : (
                  <span>Import required</span>
                )}
              </div>
            ))}
          </div>
          <div className="scopeStages">
            <div>
              <h3>1 · Test Analysis</h3>
              <p>
                Generate Excel drafts for imported items without cases. Existing
                cases are preserved.
              </p>
              <button
                className="btn"
                disabled={active || !analysis.length}
                onClick={() =>
                  submit(
                    analysis.map(({ key }) => ({
                      label: key,
                      path: "/runs",
                      body: {
                        agent: "analysis",
                        storyId: key,
                        analysisFormat: "xlsx",
                        message: designRequest,
                        requestKey: crypto.randomUUID(),
                      },
                    })),
                    "Analysis requests queued",
                  )
                }
              >
                Analyze ({analysis.length})
              </button>
            </div>
            <div>
              <h3>2 · Test Executor</h3>
              <p>
                Run untested cases in Flow Dev. Missing isolated setup blocks
                execution. Changed sources and open questions stay out.
              </p>
              <details>
                <summary>Review selection ({ready.length})</summary>
                {runs.map((i) => (
                  <div key={i.key}>
                    <b>{i.key}</b>
                    {i.next!.execute.map((c) => (
                      <p key={c.id}>
                        {c.title} · v{c.revision}
                      </p>
                    ))}
                  </div>
                ))}
              </details>
              <label className="flex">
                <input
                  type="checkbox"
                  checked={isReviewed}
                  disabled={active || !ready.length || !can("execute")}
                  onChange={(e) => setReview(e.target.checked ? signature : "")}
                />
                I reviewed these cases
              </label>
              <button
                className="btn"
                disabled={!isReviewed || active || !can("execute")}
                onClick={() =>
                  submit(
                    runs.map((i) => ({
                      label: i.key,
                      path: "/stories/" + i.key + "/browser-runs",
                      body: {
                        message: "/run",
                        ownedOnly: true,
                        requestKey: crypto.randomUUID(),
                        selection: i.next!.execute.map(({ id, revision }) => ({
                          id,
                          revision,
                        })),
                      },
                    })),
                    "Story runs queued",
                  )
                }
              >
                Run isolated ({ready.length})
              </button>
            </div>
            <div>
              <h3>3 · Test Automation</h3>
              <p>
                Generate from current Passed results. QA Studio verifies
                evidence before generation. Review and validate files in Test
                Automation.
              </p>
              <label>
                Functional category
                <input
                  value={category}
                  disabled={active}
                  onChange={(e) => setCategory(e.target.value)}
                />
              </label>
              <button
                className="btn"
                disabled={
                  active ||
                  !passed.length ||
                  !can("automate") ||
                  !/^[a-z][a-z0-9-]{0,39}$/.test(category)
                }
                onClick={() =>
                  submit(
                    passed.map((c) => ({
                      label: c.title,
                      path: "/automations",
                      body: {
                        category,
                        executionId: c.executionId,
                        requestKey: crypto.randomUUID(),
                      },
                    })),
                    "Generation requests queued",
                  )
                }
              >
                Generate tests ({passed.length})
              </button>
              {can("automate") && (
                <button
                  className="link"
                  disabled={submitting}
                  onClick={() => openAgent("automation")}
                >
                  Open Test Automation
                </button>
              )}
            </div>
          </div>
        </>
      )}
      {summary && <p role="status">{summary}</p>}
      {!!errors.length && (
        <div role="alert">
          {errors.map((v, i) => (
            <p key={i}>{v}</p>
          ))}
        </div>
      )}
    </section>
  );
}
