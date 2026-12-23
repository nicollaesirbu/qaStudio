import { NativeAnalysis } from "./NativeAnalysis";
import { useEffect, useState } from "react";
async function api(path: string, body?: unknown) {
  const r = await fetch("/api" + path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const value = await r.json();
  if (!r.ok) throw Error(value.error || "Request failed.");
  return value;
}
export function NativeRuns({
  project,
  preparations,
}: {
  project: string;
  preparations: any[];
}) {
  const [platform, setPlatform] = useState("Android"),
    [preparation, setPreparation] = useState(""),
    [device, setDevice] = useState(""),
    [reruns, setReruns] = useState(0),
    [reviewed, setReviewed] = useState(false),
    [retryReview, setRetryReview] = useState(false),
    [runs, setRuns] = useState<any[]>([]),
    [selected, setSelected] = useState(""),
    [detail, setDetail] = useState<any>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const ready = preparations.filter(
    (p) =>
      p.preparation_id &&
      p.report?.platforms?.[platform.toLowerCase()]?.state === "ready" &&
      (p.report?.runtimeSettings?.platforms?.[platform.toLowerCase()]?.ok ??
        p.report?.runtimeSettings?.ok),
  );
  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const list = await api(`/projects/${project}/native-runs`),
          d = selected ? await api(`/native-runs/${selected}`) : undefined;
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
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
      setRuns(await api(`/projects/${project}/native-runs`));
      if (selected) setDetail(await api(`/native-runs/${selected}`));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  const selectedPrep = ready.find((p) => p.id === preparation);
  return (
    <section className="panel regression native-regression">
      <h2>Mobile / Unity regression</h2>
      <p>
        Launch each ready platform independently. Execution is monitored every 5
        minutes; this view refreshes every 2.5 seconds.
      </p>
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
      <form
        className="case-form"
        onSubmit={(e) => {
          e.preventDefault();
          void act(async () => {
            const run = await api(`/projects/${project}/native-runs`, {
              preparationJobId: preparation,
              platform,
              deviceId: device.trim(),
              reruns,
              reviewed,
              acceptReset: reviewed,
              requestKey: crypto.randomUUID(),
            });
            setSelected(run.id);
            setReviewed(false);
            setRetryReview(false);
          });
        }}
      >
        <label>
          Execution platform
          <select
            aria-label="Execution platform"
            value={platform}
            onChange={(e) => {
              setPlatform(e.target.value);
              setPreparation("");
              setReviewed(false);
            }}
          >
            <option value="Android">Android</option>
            <option value="IOS">iOS</option>
          </select>
        </label>
        <label>
          Prepared build
          <select
            aria-label="Prepared build"
            value={preparation}
            onChange={(e) => {
              setPreparation(e.target.value);
              setReviewed(false);
            }}
          >
            <option value="">Select verified preparation</option>
            {ready.map((p) => (
              <option key={p.id} value={p.id}>
                {p.preparation_id} ·{" "}
                {p.report.platforms[platform.toLowerCase()].artifact.version} /{" "}
                {
                  p.report.platforms[platform.toLowerCase()].artifact
                    .versionCode
                }
              </option>
            ))}
          </select>
        </label>
        {!ready.length && (
          <p>
            No verified build is ready for this platform. Complete a preparation
            below first.
          </p>
        )}
        {selectedPrep && (
          <p>
            Candidate: {selectedPrep.report.candidateSha} · Build token:{" "}
            {
              selectedPrep.report.platforms[platform.toLowerCase()].artifact
                .buildToken
            }
          </p>
        )}
        <label>
          Device serial / UDID
          <input
            required
            value={device}
            pattern="[A-Za-z0-9_.:-]+"
            onChange={(e) => {
              setDevice(e.target.value);
              setReviewed(false);
            }}
            placeholder="Exact device from Check devices"
          />
        </label>
        <label>
          Automatic Failed-group reruns
          <input
            type="number"
            min="0"
            max="5"
            value={reruns}
            onChange={(e) => {
              setReruns(Number(e.target.value));
              setReviewed(false);
            }}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={reviewed}
            onChange={(e) => setReviewed(e.target.checked)}
          />
          I reviewed this build and device. Each FreshRun reinstalls the game,
          resets local game data and executes the test account's business flows.
          Reruns repeat entire fixture groups containing Failed tests, including
          their Passed prerequisites.
        </label>
        <button disabled={busy || !reviewed || !selectedPrep || !device.trim()}>
          Start mobile regression
        </button>
      </form>
      <h3>Recent native runs</h3>
      {!runs.length && <p>No native runs yet.</p>}
      <div className="run-list">
        {runs.map((r) => (
          <button
            key={r.id}
            onClick={() => {
              setSelected(r.id);
              setRetryReview(false);
            }}
          >
            {r.platform} · {r.id} · {r.state} · {r.verdict || "Pending"} ·{" "}
            {r.summary.passed || 0} passed / {r.summary.failed || 0} failed
          </button>
        ))}
      </div>
      {detail && (
        <article>
          <h3>Run {detail.id}</h3>
          <p>
            {detail.platform} · {detail.state} · {detail.verdict || "Pending"} ·
            Device: {detail.request.deviceId}
          </p>
          <p>
            Build {detail.build.version} / {detail.build.versionCode} ·{" "}
            {detail.build.buildToken}
          </p>
          <p>
            {detail.summary.total} tests · {detail.summary.executed} executed ·{" "}
            {detail.summary.passed} passed · {detail.summary.failed} failed ·{" "}
            {detail.summary.blocked} blocked · {detail.summary.skipped} skipped
            · {detail.summary.recovered} recovered
          </p>
          {detail.reason && <p className="error">{detail.reason}</p>}
          {["queued", "running"].includes(detail.state) && (
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await api(`/native-runs/${detail.id}/cancel`, {});
                })
              }
            >
              Cancel native run
            </button>
          )}
          {detail.state === "cancelling" && (
            <p>Waiting for framework cleanup and lease release.</p>
          )}
          {detail.selectionError && (
            <p className="error">{detail.selectionError}</p>
          )}
          {detail.state === "completed" &&
            detail.selection?.failures.length > 0 && (
              <div className="panel">
                <h4>Rerun Failed tests</h4>
                <p>
                  {detail.selection.failures.length} Failed tests select{" "}
                  {detail.selection.expected.length} tests across these complete
                  fixture groups:
                </p>
                <ul>
                  {detail.selection.fixtures.map((f: string) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={retryReview}
                    onChange={(e) => setRetryReview(e.target.checked)}
                  />
                  I approve another FreshRun reset and the complete groups
                  listed above.
                </label>
                <button
                  disabled={busy || !retryReview}
                  onClick={() =>
                    void act(async () => {
                      await api(`/native-runs/${detail.id}/rerun`, {
                        reviewed: true,
                        acceptReset: true,
                      });
                      setRetryReview(false);
                    })
                  }
                >
                  Re-run Failed groups
                </button>
              </div>
            )}
          <NativeAnalysis detail={detail} busy={busy} act={act} api={api} />
          <h4>Test results and attempt history</h4>
          {detail.rows.map((r: any) => (
            <details key={r.fullName}>
              <summary>
                {r.status}
                {r.recovered ? " (recovered on rerun)" : ""} · {r.fullName}
              </summary>
              {r.history.map((h: any) => (
                <p key={h.attempt}>
                  Attempt {h.attempt}: {h.status} · {h.duration}
                  <br />
                  {h.message}
                </p>
              ))}
            </details>
          ))}
          <h4>Imported evidence</h4>
          {detail.attempts.map((a: any) => (
            <details key={a.id} open>
              <summary>
                Attempt {a.ordinal} · {a.kind} · {a.state}
              </summary>
              {a.report.problems?.map((p: string, i: number) => (
                <p className="error" key={i}>
                  {p}
                </p>
              ))}
              {a.evidence.warnings?.map((p: string, i: number) => (
                <p key={i}>{p}</p>
              ))}
              <ul>
                {a.evidence.files?.map((f: any) => (
                  <li key={f.id}>
                    <a
                      href={`/api/native-runs/${detail.id}/evidence/${a.id}/${f.id}`}
                    >
                      {f.label}
                    </a>{" "}
                    · {Math.ceil(f.size / 1024)} KB{" "}
                    {f.testName && `· ${f.testName}`}
                  </li>
                ))}
              </ul>
            </details>
          ))}
          <details>
            <summary>Monitoring events</summary>
            {detail.events.map((e: any) => (
              <p key={e.id}>
                {new Date(e.created_at).toLocaleString()} · {e.kind} ·{" "}
                {JSON.stringify(e.body)}
              </p>
            ))}
          </details>
          <a href={`/api/native-runs/${detail.id}/report`}>
            Download native regression report
          </a>
        </article>
      )}
    </section>
  );
}
