type Step = {
  step: number;
  expected: string;
  actual: string;
  status: string;
  evidence: string[];
  diagnostics?: string[];
  cleanup?: string;
  visualTurns?: number;
  scripts?: number;
};
type Execution = {
  id: string;
  title: string;
  revision: string;
  total: number;
  state: string;
  verdict: string | null;
  reason: string | null;
  steps: Step[] | null;
  created_at: string;
  target: string;
  environment: string;
  build: string;
  excluded?: number;
};
export function BrowserResults({
  rows,
  cancel,
  rerun,
}: {
  rows: Execution[];
  cancel: (id: string) => void;
  rerun?: (id: string) => void;
}) {
  const first = rows[0];
  const finished = rows.filter((r) => r.verdict);
  const count = (verdict: string) =>
    finished.filter((r) => r.verdict === verdict).length;
  const active = finished.length !== rows.length;
  const builds = [...new Set(finished.map((r) => r.build))];
  return (
    <div className="bubble browserResults">
      <strong>
        {active
          ? `Running tests · ${finished.length}/${rows.length}`
          : `${count("Passed")} Passed · ${count("Failed")} Failed · ${count("Blocked")} Blocked`}
      </strong>
      {!!first.excluded && (
        <div>{first.excluded} not run · Needs clarification</div>
      )}
      <details>
        <summary>
          {active ? "Progress and cancellation" : "Results and evidence"}
        </summary>
        <small>
          {first.environment} · {builds.join(", ")} ·{" "}
          {new Date(first.created_at).toLocaleString()}
          <br />
          {first.target}
        </small>
        {!active && (
          <div>
            <a href={"/api/executions/" + first.id + "/run-report/xlsx"}>
              Download Excel
            </a>{" "}
            <a href={"/api/executions/" + first.id + "/run-report/json"}>
              Run data (JSON)
            </a>
          </div>
        )}
        {rows.map((r) => (
          <div key={r.id}>
            <b>
              {r.title} · v{r.revision}
            </b>
            <div>
              {r.verdict || r.state} · {r.steps?.length || 0}/{r.total} steps
              {["queued", "running"].includes(r.state) && (
                <button className="link" onClick={() => cancel(r.id)}>
                  Cancel test
                </button>
              )}
            </div>
            {r.steps?.[0]?.cleanup && (
              <small>Cleanup · {r.steps[0].cleanup}</small>
            )}
            {r.reason && <p>{r.reason}</p>}

            {r.steps?.map((s) => (
              <details key={s.step}>
                <summary>
                  Step {s.step} ·{" "}
                  {s.actual === "A required earlier step did not pass."
                    ? "Not run"
                    : s.status}
                </summary>
                <p>
                  Expected — {s.expected}
                  <br />
                  Observed — {s.actual}
                </p>
                {!!s.visualTurns && (
                  <small>
                    {s.visualTurns} masked viewport observations ·{" "}
                    {s.scripts || 0} temporary scripts
                  </small>
                )}
                {!!s.diagnostics?.length && (
                  <ul>
                    {s.diagnostics.map((note, i) => (
                      <li key={i}>{note}</li>
                    ))}
                  </ul>
                )}
                {s.evidence.map((file) => (
                  <a
                    key={file}
                    target="_blank"
                    rel="noopener noreferrer"
                    href={"/api/executions/" + r.id + "/evidence/" + file}
                  >
                    {file.endsWith(".png") ? "Screenshot" : "DOM and checks"}
                  </a>
                ))}
              </details>
            ))}
            {r.verdict && rerun && !active && (
              <button
                className="link"
                title="Start a new browser run for this case with fresh data"
                onClick={() => rerun(r.id)}
              >
                Run this case again
              </button>
            )}
            {r.verdict && (
              <a href={"/api/executions/" + r.id + "/report"}>
                Download report
              </a>
            )}
          </div>
        ))}
      </details>
    </div>
  );
}
