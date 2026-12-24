import { NativeRuns } from "./NativeRuns";
import { useEffect, useState } from "react";
const defaults = {
  localPath: "",
  baseBranch: "qaAutomation",
  sourceBranch: "pre-release",
  remote: "origin",
  unityPath: "",
  iosHost: "",
  altHost: "127.0.0.1",
  altPort: 13000,
  altSecure: false,
  androidDeviceId: "",
  iosDeviceId: "",
  androidAppId: "",
  iosAppId: "",
};
import { api as api, useAccess } from "./workspace";
export function MobileRegression({ project }: { project: string }) {
  const access = useAccess();
  const [config, setConfig] = useState(defaults),
    [loaded, setLoaded] = useState(false),
    [saved, setSaved] = useState(false),
    [reviewed, setReviewed] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [jobs, setJobs] = useState<any[]>([]),
    [selected, setSelected] = useState(""),
    [detail, setDetail] = useState<any>();
  useEffect(() => {
    let active = true;
    api(`/projects/${project}/mobile-config`)
      .then((value) => {
        if (active) {
          if (value) {
            setConfig(value);
            setSaved(true);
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
        const list = await api(`/projects/${project}/mobile-jobs`);
        const d = selected ? await api(`/mobile-jobs/${selected}`) : undefined;
        if (active) {
          setJobs(list);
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
      setJobs(await api(`/projects/${project}/mobile-jobs`));
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  function edit(key: string, value: unknown) {
    setConfig((c) => ({ ...c, [key]: value }));
    setSaved(false);
    setReviewed(false);
  }
  function start(action: string) {
    void act(async () => {
      const job = await api(`/projects/${project}/mobile-jobs`, {
        action,
        reviewed: action === "prepare" && reviewed,
        requestKey: crypto.randomUUID(),
      });
      setSelected(job.id);
      setReviewed(false);
    });
  }
  const report = detail?.report || {};
  return (
    <section className="panel regression">
      <NativeRuns key={project} project={project} preparations={jobs} />
      <h2>Mobile / Unity preparation</h2>
      <p>
        JM3 Android + signed iOS · Remote content · QA lead access · No Pull
        Requests
      </p>
      {error && (
        <div className="error" role="alert">
          {error}
          <button onClick={() => setError("")}>Dismiss</button>
        </div>
      )}
      <details open={!saved}>
        <summary>JM3 repository and machine configuration</summary>
        {access.team && (
          <p>
            Ask the owner to configure the machine and device IDs. You can only
            run on configured devices.
          </p>
        )}
        <fieldset disabled={access.team}>
          <p>
            Use a dedicated local jb-match3 checkout. Preparation fetches the
            configured remote, switches this checkout to a new candidate branch
            and merges the source. Android and iOS builds use the framework's
            separate clones. Existing source branch pointers are preserved.
          </p>
          <form
            className="case-form"
            onSubmit={(e) => {
              e.preventDefault();
              void act(async () => {
                const value = await api(
                  `/projects/${project}/mobile-config`,
                  config,
                );
                setConfig(value);
                setSaved(true);
              });
            }}
          >
            {(
              [
                [
                  "localPath",
                  "JM3 repository path",
                  "/absolute/path/to/jb-match3",
                ],
                ["baseBranch", "Mobile base branch", "qaAutomation"],
                ["sourceBranch", "Mobile merge source", "pre-release"],
                ["remote", "Git remote", "origin"],
                [
                  "unityPath",
                  "Unity executable (optional override)",
                  "/Applications/Unity/Hub/Editor/version/Unity.app/Contents/MacOS/Unity",
                ],
                [
                  "iosHost",
                  "Mac LAN host embedded in iOS build (optional override)",
                  "Reachable Mac LAN IP or verified hostname",
                ],
                ["altHost", "AltTester server host", "127.0.0.1"],
                [
                  "androidDeviceId",
                  "Android serial (optional)",
                  "Required if multiple devices are available",
                ],
                [
                  "iosDeviceId",
                  "iOS UDID (optional)",
                  "Required if multiple USB devices are available",
                ],
                [
                  "androidAppId",
                  "Android AltTester registration ID (optional)",
                  "Choose the intended device's current app ID",
                ],
                [
                  "iosAppId",
                  "iOS AltTester registration ID (optional)",
                  "Choose the intended device's current app ID",
                ],
              ] as const
            ).map(([key, label, placeholder]) => (
              <label key={key}>
                {label}
                <input
                  disabled={!loaded || busy}
                  required={[
                    "localPath",
                    "baseBranch",
                    "sourceBranch",
                    "remote",
                    "altHost",
                  ].includes(key)}
                  value={config[key]}
                  placeholder={placeholder}
                  onChange={(e) => edit(key, e.target.value)}
                />
              </label>
            ))}
            <label>
              AltTester server port
              <input
                type="number"
                min={1}
                max={65535}
                value={config.altPort}
                onChange={(e) => edit("altPort", Number(e.target.value))}
              />
            </label>
            <label>
              <input
                type="checkbox"
                checked={config.altSecure}
                onChange={(e) => edit("altSecure", e.target.checked)}
              />{" "}
              AltTester uses secure WebSocket
            </label>
            <p>
              Existing ignored preparation settings and runtime appsettings
              remain in the checkout. Signing and Cloudflare credentials are
              never entered here. Optional overrides take precedence; an empty
              field preserves framework configuration.
            </p>
            <button disabled={!loaded || busy}>
              Save mobile configuration
            </button>
          </form>
        </fieldset>
      </details>
      {saved && (
        <p className="muted">
          Checkout: {config.localPath} · {config.baseBranch} +{" "}
          {config.sourceBranch}
        </p>
      )}
      <div className="inline">
        <button disabled={!saved || busy} onClick={() => start("preflight")}>
          Check build prerequisites
        </button>
        <button disabled={!saved || busy} onClick={() => start("devices")}>
          Check devices and AltTester
        </button>
      </div>
      <p>
        Device checks do not install or launch the game. AltTester probes
        connect only to the registration IDs you select, read the scene and
        close their own temporary sessions. Registration IDs must belong to the
        intended devices.
      </p>
      <label className="approval">
        <input
          type="checkbox"
          checked={reviewed}
          onChange={(e) => setReviewed(e.target.checked)}
        />{" "}
        I approve candidate checkout changes, both Remote builds, iOS signing,
        scoped Cloudflare publication/retention and replacement of this
        checkout's permanent automation artifacts.
      </label>
      <button
        disabled={!saved || !reviewed || busy}
        onClick={() => start("prepare")}
      >
        Prepare Android and iOS builds
      </button>
      <p>
        Preparation never starts device tests. Each verified platform is
        released independently. Build readiness, device connectivity and test
        results are separate observations.
      </p>
      <h3>Recent mobile operations</h3>
      {!jobs.length && <p>No mobile operations yet.</p>}
      {jobs.map((j) => (
        <button
          className="run-row"
          key={j.id}
          onClick={() => setSelected(j.id)}
        >
          <div>
            <b>{j.action}</b>
            <small>{j.id}</small>
            <small>{j.preparation_id || j.branch}</small>
          </div>
          <span
            className={
              "badge " +
              (["ready", "completed"].includes(j.state) ? "good" : "warn")
            }
          >
            {j.state}
          </span>
        </button>
      ))}
      {detail && (
        <div className="execution-detail" aria-live="polite">
          <h3>Mobile operation {detail.id}</h3>
          <p>
            {detail.action} / {detail.state}
            {report.state ? " / " + report.state : ""}
          </p>
          {detail.reason && <p className="error">{detail.reason}</p>}
          <p>
            Branch: {detail.branch} / Preparation:{" "}
            {detail.preparation_id || "Not created"}
          </p>
          {report.candidateSha && (
            <p>
              Base: {report.baseSha} / Source: {report.sourceSha} / Candidate:{" "}
              {report.candidateSha}
            </p>
          )}
          <p>
            Last 5-minute check:{" "}
            {detail.last_monitor_at
              ? new Date(detail.last_monitor_at).toLocaleString()
              : "Not due"}{" "}
            / Next:{" "}
            {detail.next_monitor_at
              ? new Date(detail.next_monitor_at).toLocaleString()
              : "No active schedule"}
          </p>
          <div className="inline">
            {["queued", "running"].includes(detail.state) && (
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await api(`/mobile-jobs/${detail.id}/cancel`, {});
                  })
                }
              >
                Cancel mobile operation
              </button>
            )}
            {detail.preparation_id &&
              ["blocked", "interrupted", "cancelled"].includes(
                detail.state,
              ) && (
                <button
                  disabled={busy || !reviewed}
                  onClick={() =>
                    void act(async () => {
                      await api(`/mobile-jobs/${detail.id}/resume`, {
                        reviewed: true,
                      });
                      setReviewed(false);
                    })
                  }
                >
                  Resume recorded preparation
                </button>
              )}
          </div>
          {detail.state === "cancelling" && (
            <p>
              Waiting for the framework to stop owned processes, restore build
              state and release its leases.
            </p>
          )}
          {report.failure && <p className="error">{report.failure}</p>}
          {!!report.conflicts?.length && (
            <p className="error">
              Merge conflicts require reviewed resolution in the candidate:{" "}
              {report.conflicts.join(", ")}. No automatic ours/theirs resolution
              is applied.
            </p>
          )}
          {report.checks?.map((c: any) => (
            <p key={c.name}>
              <span className={"badge " + (c.ok ? "good" : "warn")}>
                {c.ok ? "Passed" : "Blocked"}
              </span>{" "}
              {c.name}: {c.detail}
            </p>
          ))}
          {report.gates?.map((g: any, i: number) => (
            <p key={i}>
              <b>
                {g.mode}: {g.ok ? "Passed" : "Blocked"}
              </b>{" "}
              · {JSON.stringify(g.counts)} {g.problems?.join("; ")}
            </p>
          ))}
          {report.runtimeSettings && (
            <>
              <h4>Regression handoff configuration</h4>
              <p>
                {report.runtimeSettings.ok
                  ? "Configured; verify device connectivity before starting FreshRun."
                  : "Handoff blocked: fix local runtime/WDA settings and resume the recorded preparation to revalidate."}
              </p>
              {report.runtimeSettings.checks.map((c: any) => (
                <p key={c.name}>
                  {c.name}: {c.ok ? "Passed" : "Blocked"} — {c.detail}
                </p>
              ))}
            </>
          )}
          {report.platforms &&
            ["android", "ios"].map((platform) => {
              const p = report.platforms[platform];
              if (!p) return null;
              return (
                <article className="panel" key={platform}>
                  <h4>
                    {platform === "ios" ? "iOS signed app" : "Android APK"}
                  </h4>
                  <p>
                    Status: {p.state} {p.reason}
                  </p>
                  {p.artifact && (
                    <>
                      <p>
                        Version: {p.artifact.version} / Build:{" "}
                        {p.artifact.versionCode} / Revision:{" "}
                        {p.artifact.revision}
                      </p>
                      <p>Artifact: {p.artifact.path}</p>
                      <p>
                        Content: {p.artifact.contentMode} /{" "}
                        {p.artifact.contentVersion}
                      </p>
                      <p>Build token: {p.artifact.buildToken}</p>
                      <p>
                        Remote publication verified:{" "}
                        {p.publicationVerified ? "Yes" : "No"}
                        {platform === "ios"
                          ? " / Signing verified: " +
                            (p.signingVerified ? "Yes" : "No")
                          : ""}
                      </p>
                    </>
                  )}
                  {p.state === "ready" &&
                    detail.preparation_id &&
                    report.runtimeSettings?.ok && (
                      <>
                        <p>
                          Framework handoff command, from this checkout's
                          JM3Autotests directory. FreshRun resets the game's
                          local data on the selected device. Verify device/WDA
                          readiness first.
                        </p>
                        <pre className="code-preview">
                          npm run test:prepared-regression -- --platform{" "}
                          {platform === "ios" ? "IOS" : "Android"} --preparation{" "}
                          {detail.preparation_id} --record-video-on-failure
                          --open-report
                        </pre>
                      </>
                    )}
                </article>
              );
            })}
          {report.android &&
            ["android", "ios"].map((platform) => {
              const p = report[platform];
              return (
                <article key={platform}>
                  <h4>
                    {platform} device: {p.ok ? "Verified" : "Blocked"}
                  </h4>
                  <p>{p.selectedDeviceId || p.reason}</p>
                  <pre className="code-preview">
                    {JSON.stringify(p.inventory, null, 2)}
                  </pre>
                  {p.wda && (
                    <p>
                      WDA configuration:{" "}
                      {p.wda.configured ? "Valid" : p.wda.reason}. Runtime WDA
                      session not started.
                    </p>
                  )}
                </article>
              );
            })}
          {report.alttester && (
            <>
              <h4>
                AltTester:{" "}
                {report.alttester.serverReachable
                  ? "Server reachable"
                  : "Unavailable"}
              </h4>
              <p>{report.alttester.reason}</p>
              <pre className="code-preview">
                {JSON.stringify(
                  {
                    registrations: report.alttester.apps,
                    probes: report.alttester.probes,
                  },
                  null,
                  2,
                )}
              </pre>
            </>
          )}
          {report.note && <p>{report.note}</p>}
          <details>
            <summary>Mobile events and monitoring</summary>
            {detail.events?.map((e: any) => (
              <p key={e.id}>
                {new Date(e.created_at).toLocaleString()} / {e.kind} /{" "}
                {JSON.stringify(e.body)}
              </p>
            ))}
          </details>
          <a href={`/api/mobile-jobs/${detail.id}/report`}>
            Download mobile preparation report
          </a>
        </div>
      )}
    </section>
  );
}
