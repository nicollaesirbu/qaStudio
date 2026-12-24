import { AIConfigurationBadge } from "./AIConfigurationBadge";
import { useEffect, useState } from "react";
async function call(path: string, body?: unknown) {
  const r = await fetch("/api" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const v = await r.json();
  if (!r.ok) throw Error(v.error);
  return v;
}
export function Executor({
  project,
  cases,
  onComplete,
}: {
  project: string;
  cases: any[];
  onComplete: () => void;
}) {
  const [rows, setRows] = useState<any[]>([]),
    [selected, setSelected] = useState(""),
    [caseId, setCase] = useState(""),
    [target, setTarget] = useState(""),
    [build, setBuild] = useState(""),
    [environment, setEnvironment] = useState("Dev"),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [plan, setPlan] = useState(""),
    [reviewed, setReviewed] = useState(false),
    [sessionNote, setSessionNote] = useState("");
  const current = rows.find((r) => r.id === selected);
  const refresh = () =>
    call("/projects/" + project + "/executions").then(setRows);
  useEffect(() => {
    let active = true;
    const load = () =>
      call("/projects/" + project + "/executions")
        .then((r) => {
          if (active) setRows(r);
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    load();
    const t = setInterval(load, 2000);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [project]);
  useEffect(() => {
    setSelected("");
    setCase("");
    setPlan("");
    setReviewed(false);
  }, [project]);
  useEffect(() => {
    if (current?.state === "ready") {
      setPlan(JSON.stringify(current.plan, null, 2));
      setReviewed(false);
    }
  }, [selected, current?.state]);
  async function act(f: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await f();
      await refresh();
      onComplete();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel executor">
      <h2>Browser test execution</h2>
      <p>
        Prepare a plan with Codex, review its actions and assertions, then
        execute the saved case step by step. A fresh Chrome session is used for
        every execution.
      </p>
      <p className="muted">
        Use a dedicated test environment and non-sensitive test data. Sign in
        through the browser-session controls when needed. Popups during
        execution, file uploads and mobile testing are not supported in this
        version. Story chat uses Codex to analyze page observations and masked
        screenshots. Review saved evidence before sharing.
      </p>
      {error && (
        <div role="alert" className="error">
          {error}
        </div>
      )}
      <form
        className="case-form"
        onSubmit={(e) => {
          e.preventDefault();
          act(async () => {
            const c = cases.find((c) => c.id === caseId);
            const r = await call("/projects/" + project + "/executions", {
              caseId,
              revision: c.revision,
              target,
              build,
              environment,
              requestKey: crypto.randomUUID(),
            });
            setSelected(r.id);
          });
        }}
      >
        <div className="controls">
          <label>
            Test case
            <select
              required
              value={caseId}
              onChange={(e) => setCase(e.target.value)}
            >
              <option value="">Select a saved case</option>
              {cases.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.title} / v{c.revision}
                </option>
              ))}
            </select>
          </label>
          <label>
            Target URL
            <input
              type="url"
              required
              value={target}
              placeholder="https://your-test-app.example/"
              onChange={(e) => setTarget(e.target.value)}
            />
          </label>
          <label>
            Environment
            <select
              value={environment}
              onChange={(e) => setEnvironment(e.target.value)}
            >
              {["Dev", "QA", "Staging"].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            Tested build
            <input
              required
              value={build}
              onChange={(e) => setBuild(e.target.value)}
              placeholder="Build or commit identifier"
            />
          </label>
        </div>
        <div className="inline">
          {(["open", "save", "clear"] as const).map((mode) => (
            <button
              key={mode}
              type="button"
              className="secondary"
              disabled={busy || !target}
              onClick={() =>
                act(async () => {
                  await call(
                    "/projects/" + project + "/browser-session/" + mode,
                    { target },
                  );
                  setSessionNote(
                    mode === "open"
                      ? "Sign in in the Chrome window on this Mac, return to the target app, then save the session."
                      : mode === "save"
                        ? "Session saved locally for this project and target (12 hours)."
                        : "Saved session cleared.",
                  );
                })
              }
            >
              {mode === "open"
                ? "Open sign-in browser"
                : mode === "save"
                  ? "Save browser session"
                  : "Clear browser session"}
            </button>
          ))}
        </div>
        {sessionNote && <p role="status">{sessionNote}</p>}
        <button disabled={busy || !caseId}>Prepare with Codex</button>
      </form>
      {!cases.length && <p>Create a test case in Sources &amp; cases first.</p>}
      <AIConfigurationBadge value={current.ai_configuration} />
      <h3>Execution history</h3>
      {rows.length === 0 && <p>No browser executions yet.</p>}
      {rows.map((r) => (
        <button
          key={r.id}
          className="run-row"
          onClick={() => setSelected(r.id)}
        >
          <div>
            <b>{r.snapshot.title}</b>
            <small>
              {r.id} / {r.build}
            </small>
          </div>
          <span
            className={"badge " + (r.verdict === "Passed" ? "good" : "warn")}
          >
            {r.verdict || r.state}
          </span>
        </button>
      ))}
      {current && (
        <div className="execution-detail" aria-live="polite">
          <AIConfigurationBadge value={current.ai_configuration} />
          <h3>Execution {current.id.slice(0, 8)}</h3>
          <p>
            {current.state} / {current.verdict || "No verdict yet"} /{" "}
            {current.environment} / {current.build}
          </p>
          <p>
            Case revision {current.snapshot.revision} / Source{" "}
            {current.snapshot.source_id} / Source revision{" "}
            {current.snapshot.source_revision}
          </p>
          {current.reason && <p className="error">{current.reason}</p>}
          {["queued_plan", "planning", "ready", "queued", "running"].includes(
            current.state,
          ) && (
            <button
              className="secondary"
              onClick={() =>
                act(async () => {
                  await call("/executions/" + current.id + "/cancel", {});
                })
              }
            >
              Cancel execution
            </button>
          )}
          {current.state === "ready" && (
            <div className="case-form">
              <h3>Review the execution plan</h3>
              <p>
                Compare every action and assertion against the saved business
                steps. Unsupported steps remain Blocked. Adjust locators here if
                needed; changing expected results requires a new case revision.
              </p>
              <ol>
                {current.snapshot.steps.map((s: any, i: number) => (
                  <li key={i}>
                    <b>{s.action}</b>
                    <p>Data: {s.data || "None"}</p>
                    <p>Expected: {s.expected}</p>
                  </li>
                ))}
              </ol>
              <label>
                Execution plan JSON
                <textarea
                  className="plan-editor"
                  value={plan}
                  onChange={(e) => {
                    setPlan(e.target.value);
                    setReviewed(false);
                  }}
                  spellCheck={false}
                />
              </label>
              <label className="approval">
                <input
                  type="checkbox"
                  checked={reviewed}
                  onChange={(e) => setReviewed(e.target.checked)}
                />{" "}
                I reviewed the business coverage, test data and permitted
                actions on this target.
              </label>
              <button
                disabled={busy || !reviewed}
                onClick={() =>
                  act(async () => {
                    await call("/executions/" + current.id + "/start", {
                      plan: JSON.parse(plan),
                      reviewed: true,
                    });
                  })
                }
              >
                Execute reviewed plan
              </button>
            </div>
          )}
          {current.results.map((s: any) => (
            <article className="step-result" key={s.step}>
              <div className="row">
                <h4>
                  Step {s.step}: {current.snapshot.steps[s.step - 1].action}
                </h4>
                <span
                  className={
                    "badge " + (s.status === "Passed" ? "good" : "warn")
                  }
                >
                  {s.status}
                </span>
              </div>
              <p>
                <b>Expected:</b> {s.expected}
              </p>
              <p>
                <b>Observed:</b> {s.actual}
              </p>
              <p className="muted">
                {s.startedAt} — {s.finishedAt}
              </p>
              {s.cleanup && <p>Cleanup · {s.cleanup}</p>}
              {!!s.diagnostics?.length && (
                <ul>
                  {s.diagnostics.map((note: string, i: number) => (
                    <li key={i}>{note}</li>
                  ))}
                </ul>
              )}
              {s.assertions?.map((a: any, i: number) => (
                <p key={i}>
                  {a.type} {a.locator ? JSON.stringify(a.locator) : a.path}:{" "}
                  {a.status} {a.observed ? JSON.stringify(a.observed) : ""}
                </p>
              ))}
              <div className="inline">
                {s.evidence?.map((file: string) => (
                  <a
                    key={file}
                    href={"/api/executions/" + current.id + "/evidence/" + file}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {file.endsWith(".png") ? "Screenshot" : "DOM & assertions"}
                  </a>
                ))}
              </div>
            </article>
          ))}
          <p>
            <a href={"/api/executions/" + current.id + "/report"}>
              Download execution report (JSON)
            </a>
          </p>
          {current.verdict === "Passed" && (
            <p>
              Verified locators are included in the report for this case
              version.
            </p>
          )}
        </div>
      )}
    </section>
  );
}
