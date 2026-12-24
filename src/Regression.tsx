import { AIConfigurationBadge } from "./AIConfigurationBadge";
import { useState, useEffect } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { api as api, useAccess } from "./workspace";
export function Regression({ project }: { project: string }) {
  const access = useAccess();
  const [config, setConfig] = useState<any>(),
    [loaded, setLoaded] = useState(false),
    [path, setPath] = useState(""),
    [base, setBase] = useState(access.team ? "main" : "qaAutomation"),
    [merge, setMerge] = useState("pre-release"),
    [target, setTarget] = useState(access.target ?? ""),
    [environment, setEnvironment] = useState("QA"),
    [build, setBuild] = useState(""),
    [reruns, setReruns] = useState(1),
    [workers, setWorkers] = useState(1),
    [timeout, setTimeoutMinutes] = useState(60),
    [reviewed, setReviewed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [runs, setRuns] = useState<any[]>([]),
    [selected, setSelected] = useState(""),
    [detail, setDetail] = useState<any>();
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      setRuns(await api("/projects/" + project + "/regressions"));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    api("/projects/" + project + "/regression-config")
      .then((c) => {
        if (active) {
          setConfig(c);
          if (c) {
            setPath(c.localPath);
            setBase(c.baseBranch);
            setMerge(c.mergeBranch);
          }
          setLoaded(true);
        }
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [project]);
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const list = await api("/projects/" + project + "/regressions");
        const d = selected ? await api("/regressions/" + selected) : undefined;
        if (active) {
          setRuns(list);
          setDetail(d);
        }
      } catch (e: any) {
        if (active) setError(e.message);
      }
    };
    void load();
    const timer = setInterval(load, 2500);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [project, selected]);
  const running =
    detail &&
    [
      "queued",
      "preparing",
      "running",
      "rerunning",
      "analyzing",
      "queued_rerun",
      "queued_analysis",
    ].includes(detail.state);
  return (
    <section className="panel regression">
      <h2>Regression dashboard</h2>
      <p>
        QA lead workspace · Web / Playwright · Durable monitoring every 5
        minutes · No Pull Requests
      </p>
      {error && (
        <div className="error" role="alert">
          {error}
          <button onClick={() => setError("")}>Dismiss</button>
        </div>
      )}
      {access.team ? (
        <div className="inline">
          <p>
            Choose a committed branch from your personal automation repository.
          </p>
          <label>
            Regression base branch
            <input value={base} onChange={(e) => setBase(e.target.value)} />
          </label>
          <button
            disabled={busy || !loaded}
            onClick={() =>
              act(async () =>
                setConfig(
                  await api("/projects/" + project + "/regression-config", {
                    localPath: "managed",
                    baseBranch: base,
                    mergeBranch: "",
                  }),
                ),
              )
            }
          >
            Save regression configuration
          </button>
        </div>
      ) : (
        <details open={!config}>
          <summary>Repository and branch preparation</summary>
          <p>
            The runner creates regression/&lt;run-id&gt; from the selected base
            and merges the optional source branch into that isolated worktree.
            Local source branches remain unchanged. Use a compatible QA Studio
            automation repository. Use the Mobile / Unity panel for JM3
            preparations.
          </p>
          <form
            className="case-form"
            onSubmit={(e) => {
              e.preventDefault();
              act(async () => {
                setConfig(
                  await api("/projects/" + project + "/regression-config", {
                    localPath: path,
                    baseBranch: base,
                    mergeBranch: merge,
                    platform: "web",
                  }),
                );
              });
            }}
          >
            <label>
              Regression repository
              <input
                required
                disabled={!loaded}
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder="/absolute/path/to/automation-repository"
              />
            </label>
            <div className="controls">
              <label>
                Regression base branch
                <input
                  required
                  value={base}
                  onChange={(e) => setBase(e.target.value)}
                />
              </label>
              <label>
                Merge source branch (optional)
                <input
                  value={merge}
                  onChange={(e) => setMerge(e.target.value)}
                  placeholder="pre-release"
                />
              </label>
            </div>
            <button disabled={busy || !loaded}>
              Save regression configuration
            </button>
          </form>
        </details>
      )}
      {config && (
        <p className="muted">
          Repository: {config.localPath} / Base: {config.baseBranch} / Merge:{" "}
          {config.mergeBranch || "None"}
        </p>
      )}
      <form
        className="case-form"
        onSubmit={(e) => {
          e.preventDefault();
          act(async () => {
            const r = await api("/projects/" + project + "/regressions", {
              target,
              environment,
              build,
              reruns,
              workers,
              timeoutMinutes: timeout,
              reviewed: true,
              isolatedData: true,
              requestKey: crypto.randomUUID(),
            });
            setSelected(r.id);
            setReviewed(false);
          });
        }}
      >
        <div className="controls">
          <label>
            Regression target URL
            <input
              type="url"
              required
              readOnly={access.team}
              value={target}
              onChange={(e) => setTarget(e.target.value)}
              placeholder="https://test-environment.example/"
            />
          </label>
          <label>
            Regression environment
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
            Regression build
            <input
              required
              value={build}
              onChange={(e) => setBuild(e.target.value)}
              placeholder="Build or commit identifier"
            />
          </label>
        </div>
        <div className="controls">
          <label>
            Automatic rerun limit
            <input
              type="number"
              min={0}
              max={5}
              value={reruns}
              onChange={(e) => setReruns(Number(e.target.value))}
            />
          </label>
          <label>
            Browser workers
            <input
              type="number"
              min={1}
              max={4}
              value={workers}
              onChange={(e) => setWorkers(Number(e.target.value))}
            />
          </label>
          <label>
            Attempt timeout (minutes)
            <input
              type="number"
              min={1}
              max={240}
              value={timeout}
              onChange={(e) => setTimeoutMinutes(Number(e.target.value))}
            />
          </label>
        </div>
        <label className="approval">
          <input
            type="checkbox"
            checked={reviewed}
            onChange={(e) => setReviewed(e.target.checked)}
          />{" "}
          I reviewed this suite and target for repeated execution with isolated
          test data and required cleanup.
        </label>
        <button disabled={busy || !config || !reviewed}>
          Start regression
        </button>
      </form>
      <h3>Recent regressions</h3>
      {!runs.length && <p>No regression runs yet.</p>}
      {runs.map((r) => (
        <button
          className="run-row"
          key={r.id}
          onClick={() => setSelected(r.id)}
        >
          <div>
            <b>
              {r.request.build} / {r.request.environment}
            </b>
            <small>{r.id}</small>
            <small>
              {r.summary?.executed || 0} executed · {r.summary?.passed || 0}{" "}
              Passed · {r.summary?.failed || 0} Failed ·{" "}
              {r.summary?.blocked || 0} Blocked
            </small>
          </div>
          <span
            className={
              "badge " +
              (r.verdict === "Passed" && r.state === "completed"
                ? "good"
                : "warn")
            }
          >
            {r.state}
            {r.state === "completed" ? " / " + r.verdict : ""}
          </span>
        </button>
      ))}
      {detail && (
        <div className="execution-detail" aria-live="polite">
          <h3>Regression {detail.id}</h3>
          <p>
            {detail.state} / {detail.verdict} / Build {detail.request.build}
          </p>
          <p>Branch: {detail.branch || "Awaiting preparation"}</p>
          <p className="muted">
            Base: {detail.base_sha || "—"} / Merge: {detail.merge_sha || "—"} /
            Tested commit: {detail.head_sha || "—"}
          </p>
          {detail.reason && <p className="error">{detail.reason}</p>}
          <div className="metrics">
            {(
              [
                "total",
                "executed",
                "passed",
                "failed",
                "blocked",
                "recovered",
              ] as const
            ).map((k) => (
              <div key={k}>
                <span>{k === "recovered" ? "Passed after rerun" : k}</span>
                <strong>{detail.summary[k] || 0}</strong>
              </div>
            ))}
          </div>
          <p>
            Last 5-minute check:{" "}
            {detail.last_monitor_at
              ? new Date(detail.last_monitor_at).toLocaleString()
              : "Not due yet"}{" "}
            / Next:{" "}
            {detail.next_monitor_at
              ? new Date(detail.next_monitor_at).toLocaleString()
              : "No active schedule"}
          </p>
          <div className="inline">
            <button
              disabled={
                busy || detail.state !== "completed" || !detail.summary.failed
              }
              onClick={() =>
                act(async () => {
                  await api("/regressions/" + detail.id + "/rerun", {
                    reviewed: true,
                  });
                })
              }
            >
              Re-run failed tests
            </button>
            <button
              disabled={busy || detail.state !== "completed"}
              onClick={() =>
                act(async () => {
                  await api("/regressions/" + detail.id + "/analyze", {});
                })
              }
            >
              Analyze failed tests
            </button>
            {running && (
              <button
                className="secondary"
                disabled={busy}
                onClick={() =>
                  act(async () => {
                    await api("/regressions/" + detail.id + "/cancel", {});
                  })
                }
              >
                Cancel regression
              </button>
            )}
          </div>
          <h4>Cases and attempt history</h4>
          {detail.rows.map((r: any) => (
            <details key={r.id}>
              <summary>
                {r.title}{" "}
                <span
                  className={
                    "badge " +
                    (r.status === "Passed" && !r.recovered ? "good" : "warn")
                  }
                >
                  {r.status}
                  {r.recovered ? " after rerun" : ""}
                </span>
              </summary>
              <p>
                {r.file}:{r.line}
              </p>
              {r.history.map((h: any) => (
                <article key={h.attempt}>
                  <p>
                    Attempt {h.attempt}: {h.status} / {h.duration} ms
                  </p>
                  {h.error && <pre className="code-preview">{h.error}</pre>}
                </article>
              ))}
            </details>
          ))}
          <h4>Attempt reports</h4>
          {detail.attempts.map((a: any) => (
            <p key={a.id}>
              Attempt {a.ordinal} / {a.kind} / {a.state} / {a.results.length}{" "}
              results ·{" "}
              <a
                href={
                  "/api/regressions/" + detail.id + "/attempts/" + a.ordinal
                }
                target="_blank"
                rel="noreferrer"
              >
                JSON report
              </a>
            </p>
          ))}
          <h4>AI failure analysis</h4>
          <p>
            Status: {detail.analysis_state}. Analysis runs after automatic
            reruns finish and does not change test verdicts.
          </p>
          <AIConfigurationBadge value={detail.ai_configuration} />
          {detail.analysis && (
            <div className="message assistant">
              <div className="markdown">
                <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    img: ({ alt }) => <span>{alt || "Image omitted"}</span>,
                    a: ({ children, href }) => (
                      <a href={href} target="_blank" rel="noopener noreferrer">
                        {children}
                      </a>
                    ),
                  }}
                >
                  {detail.analysis}
                </ReactMarkdown>
              </div>
            </div>
          )}
          <details>
            <summary>Run events and monitoring</summary>
            {detail.events.map((e: any) => (
              <p key={e.id}>
                {new Date(e.created_at).toLocaleString()} / {e.kind} /{" "}
                {JSON.stringify(e.body)}
              </p>
            ))}
          </details>
          <p>
            <a href={"/api/regressions/" + detail.id + "/report"}>
              Download regression report
            </a>
          </p>
        </div>
      )}
    </section>
  );
}
