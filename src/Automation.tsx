import { AIConfigurationBadge } from "./AIConfigurationBadge";
import { useState, useEffect } from "react";
import { api as api, useAccess } from "./workspace";
export function Automation({ project }: { project: string }) {
  const access = useAccess();
  const [jobs, setJobs] = useState<any[]>([]),
    [executions, setExecutions] = useState<any[]>([]),
    [repo, setRepo] = useState<any>(),
    [repoReady, setRepoReady] = useState(false),
    [selected, setSelected] = useState(""),
    [executionId, setExecution] = useState(""),
    [category, setCategory] = useState("functional"),
    [path, setPath] = useState(""),
    [base, setBase] = useState("main"),
    [remote, setRemote] = useState(""),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [reviewed, setReviewed] = useState(false),
    [isolated, setIsolated] = useState(false),
    [publication, setPublication] = useState(false);
  const current = jobs.find((r) => r.id === selected);
  const flowReplay =
    current?.manifest?.provenance?.adapter === "flow-atlas-host-v1";
  const refresh = async () => {
    const [j, e] = await Promise.all([
      api("/projects/" + project + "/automations"),
      api("/projects/" + project + "/executions"),
    ]);
    setJobs(j);
    setExecutions(
      e.filter((r: any) => r.state === "completed" && r.verdict === "Passed"),
    );
  };
  useEffect(() => {
    let active = true;
    api("/projects/" + project + "/automation-repository")
      .then((r) => {
        if (active) {
          setRepo(r);
          setRepoReady(true);
          setPath(r?.local_path || "");
          setBase(r?.base_branch || "main");
          setRemote(r?.remote_url || "");
        }
      })
      .catch((e) => setError(e.message));
    const load = () =>
      refresh().catch((e) => {
        if (active) setError(e.message);
      });
    load();
    const t = setInterval(load, 3500);
    return () => {
      active = false;
      clearInterval(t);
    };
  }, [project]);
  useEffect(() => {
    setReviewed(false);
    setIsolated(false);
    setPublication(false);
  }, [selected, current?.state]);
  async function act(fn: () => Promise<void>) {
    setError("");
    setBusy(true);
    try {
      await fn();
      await refresh();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="panel automation">
      <h2>Automate a Passed browser case</h2>
      <p>
        Generate Playwright tests from verified executor actions and assertions.
        Review, validate, then commit on a separate branch. No Pull Requests or
        automatic merges.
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
            Use an isolated repository for your project on this host. Remote
            push is disabled.
          </p>
          {!repo && (
            <button
              disabled={!repoReady || busy}
              onClick={() =>
                act(async () =>
                  setRepo(
                    await api(
                      "/projects/" + project + "/automation-repository",
                      { localPath: "managed" },
                    ),
                  ),
                )
              }
            >
              Create personal repository
            </button>
          )}
        </div>
      ) : (
        <details open={!repo}>
          <summary>Repository configuration</summary>
          <p>
            Choose an empty directory or a compatible QA Studio automation
            repository. Existing frameworks such as IntraHubAutomation need
            their native adapter; they are not modified by this adapter.
          </p>
          <form
            className="case-form"
            onSubmit={(e) => {
              e.preventDefault();
              act(async () => {
                setRepo(
                  await api("/projects/" + project + "/automation-repository", {
                    localPath: path,
                    baseBranch: base,
                    remoteUrl: remote,
                  }),
                );
              });
            }}
          >
            <label>
              Local automation repository
              <input
                required
                disabled={!repoReady}
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder="/absolute/path/to/generated-tests"
              />
            </label>
            <div className="controls">
              <label>
                Base branch
                <input
                  required
                  value={base}
                  onChange={(e) => setBase(e.target.value)}
                />
              </label>
              <label>
                GitHub remote (optional)
                <input
                  value={remote}
                  onChange={(e) => setRemote(e.target.value)}
                  placeholder="https://github.com/owner/repository"
                />
              </label>
            </div>
            <button disabled={busy || !repoReady}>
              Save repository configuration
            </button>
          </form>
        </details>
      )}
      {repo && (
        <p className="muted">
          Destination: {repo.local_path} / Base: {repo.base_branch}
        </p>
      )}
      <form
        className="case-form"
        onSubmit={(e) => {
          e.preventDefault();
          act(async () => {
            const r = await api("/projects/" + project + "/automations", {
              executionId,
              category,
              requestKey: crypto.randomUUID(),
            });
            setSelected(r.id);
          });
        }}
      >
        <label>
          Passed execution
          <select
            required
            value={executionId}
            onChange={(e) => setExecution(e.target.value)}
          >
            <option value="">Select a Passed case</option>
            {executions.map((e) => (
              <option value={e.id} key={e.id}>
                {e.snapshot.title} / v{e.snapshot.revision} / {e.id.slice(0, 8)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Functional category
          <input
            pattern="[a-z][a-z0-9-]{0,39}"
            required
            value={category}
            onChange={(e) => setCategory(e.target.value)}
            placeholder="account-settings"
          />
        </label>
        <button disabled={busy || !repo || !executionId}>
          Generate automation
        </button>
      </form>
      <p className="muted">
        The server rechecks the current case version, latest Passed attempt and
        all evidence files. Generated code preserves the reviewed assertions.
        Screenshots, credentials and browser sessions are not copied into Git.
      </p>
      <h3>Automation history</h3>
      {jobs.map((j) => (
        <button
          className="run-row"
          key={j.id}
          onClick={() => setSelected(j.id)}
        >
          <div>
            <b>{j.snapshot.execution.snapshot.title}</b>
            <small>
              {j.id} / {j.category}
            </small>
          </div>
          <span
            className={
              "badge " +
              (["validated", "committed", "pushed"].includes(j.state)
                ? "good"
                : "warn")
            }
          >
            {j.state}
          </span>
        </button>
      ))}
      {current && (
        <div className="execution-detail" aria-live="polite">
          <AIConfigurationBadge value={current.ai_configuration} />
          <h3>Automation {current.id.slice(0, 8)}</h3>
          <p>
            {current.state} / {current.branch || "Branch not created yet"}
          </p>
          {current.reason && <p className="error">{current.reason}</p>}
          {current.recommendation && (
            <div>
              <h4>{access.ai} recommendation</h4>
              <p>{current.recommendation.summary}</p>
              <p>Suggested category: {current.recommendation.category}</p>
              <ul>
                {current.recommendation.risks.map((risk: string, i: number) => (
                  <li key={i}>{risk}</li>
                ))}
              </ul>
            </div>
          )}
          {current.files && (
            <>
              <h4>Generated files and business coverage</h4>
              <p>
                Review test data and assertions against the executor case before
                validating.{" "}
                {flowReplay
                  ? "The Flow/Atlas adapter replays ordered role operations with fresh owned resources and verifies cleanup for every attempt. It requires this QA Studio host and the original tested build."
                  : "The fixture creates fresh browser contexts; shared server-side writes need an additional isolation/cleanup adapter."}
              </p>
              {Object.entries(current.files).map(([name, content]) => (
                <details key={name}>
                  <summary>{name}</summary>
                  <pre className="code-preview">{String(content)}</pre>
                </details>
              ))}
            </>
          )}
          {(["ready", "validated"].includes(current.state) ||
            (["committed", "blocked"].includes(current.state) &&
              current.commit_sha &&
              !current.branch_url)) && (
            <div className="case-form">
              <label className="approval">
                <input
                  type="checkbox"
                  checked={reviewed}
                  onChange={(e) => setReviewed(e.target.checked)}
                />{" "}
                I reviewed the generated steps, data, locators and every
                expected result.
              </label>
              <label className="approval">
                <input
                  type="checkbox"
                  checked={isolated}
                  onChange={(e) => setIsolated(e.target.checked)}
                />{" "}
                {flowReplay
                  ? "I authorize fresh isolated Flow/Atlas fixtures and verified cleanup for repeated validation."
                  : "The selected environment and data permit isolated repeated tests without shared writes requiring cleanup."}
              </label>
              <button
                disabled={busy || !reviewed || !isolated}
                onClick={() =>
                  act(async () => {
                    await api("/automations/" + current.id + "/validate", {
                      reviewed: true,
                      isolatedData: true,
                    });
                  })
                }
              >
                {current.validation
                  ? "Revalidate generated tests"
                  : "Validate generated tests"}
              </button>
            </div>
          )}
          {current.validation && (
            <div>
              <h4>Validation · {current.validation.status}</h4>
              {current.validation.checks.map((c: any) => (
                <p key={c.name}>
                  {c.name}: {c.passed} Passed / {c.failed} Failed / {c.skipped}{" "}
                  Skipped
                  {c.ownership &&
                    ` · ${c.ownership.attempts} isolated attempts · Cleanup: ${c.ownership.cleanup}`}
                </p>
              ))}
            </div>
          )}
          {!!current.validation?.history?.length && (
            <details>
              <summary>
                Previous validation results ({current.validation.history.length}
                )
              </summary>
              {current.validation.history.map((run: any, i: number) => (
                <div key={run.runId || "legacy-" + i}>
                  <p>
                    {run.status} ·{" "}
                    {run.validatedAt || run.reviewedAt || "Earlier validation"}
                    {run.commitSha ? " · Commit " + run.commitSha : ""}
                  </p>
                  {(run.checks ?? []).map((check: any) => (
                    <p key={check.name}>
                      {check.name}: {check.passed} Passed / {check.failed}{" "}
                      Failed
                      {check.ownership
                        ? " · Cleanup: " + check.ownership.cleanup
                        : ""}
                    </p>
                  ))}
                  {["independent", "repeat-parallel"].map((phase) => (
                    <a
                      key={phase}
                      href={
                        "/api/automations/" +
                        current.id +
                        "/validation/" +
                        phase +
                        (run.runId
                          ? "?run=" + encodeURIComponent(run.runId)
                          : "?legacy=true")
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      {phase} historical report{" "}
                    </a>
                  ))}
                </div>
              ))}
            </details>
          )}
          {["validated", "committed", "pushed", "blocked"].includes(
            current.state,
          ) && (
            <p>
              <a
                href={
                  "/api/automations/" + current.id + "/validation/independent"
                }
                target="_blank"
                rel="noreferrer"
              >
                Independent run report
              </a>{" "}
              ·{" "}
              <a
                href={
                  "/api/automations/" +
                  current.id +
                  "/validation/repeat-parallel"
                }
                target="_blank"
                rel="noreferrer"
              >
                Repeated parallel run report
              </a>
            </p>
          )}
          {current.state === "validated" && (
            <button
              disabled={busy}
              onClick={() =>
                act(async () => {
                  await api("/automations/" + current.id + "/commit", {
                    reviewed: true,
                  });
                })
              }
            >
              Commit on separate branch
            </button>
          )}
          {current.commit_sha && (
            <p>
              Commit: <code>{current.commit_sha}</code>
            </p>
          )}
          {current.state === "committed" && current.repository.remote_url && (
            <div className="case-form">
              <p>
                Push destination: {current.repository.remote_url}. Only this
                automation branch will be pushed. No PR will be created.
              </p>
              <label className="approval">
                <input
                  type="checkbox"
                  checked={publication}
                  onChange={(e) => setPublication(e.target.checked)}
                />{" "}
                I reviewed all generated source, test data and provenance for
                publication to this repository.
              </label>
              <button
                disabled={busy || !publication}
                onClick={() =>
                  act(async () => {
                    await api("/automations/" + current.id + "/push", {
                      publicationReviewed: true,
                    });
                  })
                }
              >
                Push automation branch
              </button>
            </div>
          )}
          {current.branch_url && (
            <p>
              <a href={current.branch_url} target="_blank" rel="noreferrer">
                View published branch
              </a>
            </p>
          )}
          {[
            "queued",
            "generating",
            "ready",
            "queued_validate",
            "validating",
            "validated",
            "queued_commit",
            "queued_push",
          ].includes(current.state) && (
            <button
              className="secondary"
              onClick={() =>
                act(async () => {
                  await api("/automations/" + current.id + "/cancel", {});
                })
              }
            >
              Cancel automation
            </button>
          )}
        </div>
      )}
    </section>
  );
}
