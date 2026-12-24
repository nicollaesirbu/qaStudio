import { AIConfigurationBadge } from "./AIConfigurationBadge";
export function NativeAnalysis({
  detail,
  busy,
  act,
  api,
}: {
  detail: any;
  busy: boolean;
  act: (fn: () => Promise<void>) => Promise<void>;
  api: (path: string, body?: unknown) => Promise<any>;
}) {
  const analyses = detail.analyses || [],
    revision = detail.attempts.at(-1)?.ordinal;
  const active = analyses.find((a: any) =>
    ["queued", "running"].includes(a.state),
  );
  const terminal = [
    "completed",
    "blocked",
    "cancelled",
    "interrupted",
  ].includes(detail.state);
  const affected = detail.rows.some((r: any) =>
    r.history.some((h: any) => h.status === "Failed"),
  );
  return (
    <section className="panel native-analysis">
      <h4>AI failure analysis</h4>
      <p>
        The connected provider analyzes saved observations after all reruns,
        including failures that recovered. Bounded logs and up to four saved
        screenshots are sent to the provider. Suggestions do not change test
        verdicts or business assertions. Uses the connected AI account.
      </p>
      <button
        disabled={busy || !terminal || !affected || !!active}
        onClick={() =>
          void act(async () => {
            await api(`/native-runs/${detail.id}/analyze`, {
              requestKey: crypto.randomUUID(),
            });
          })
        }
      >
        Analyze failed tests
      </button>
      {!terminal && (
        <p>Analysis waits until execution and all reruns finish.</p>
      )}
      {terminal && !affected && <p>No observed Failed tests to analyze.</p>}
      {active && (
        <p role="status">
          Analysis {active.state} · attempt revision {active.revision}{" "}
          <button
            disabled={busy}
            onClick={() =>
              void act(async () => {
                await api(
                  `/native-runs/${detail.id}/analyses/${active.id}/cancel`,
                  {},
                );
              })
            }
          >
            Cancel analysis
          </button>
        </p>
      )}
      {analyses.map((a: any, index: number) => (
        <details key={a.id} open={index === 0}>
          <summary>
            {a.trigger === "automatic" ? "Automatic" : "Manual"} analysis ·{" "}
            {a.state} · through attempt {a.revision}
            {a.revision !== revision ? " · Outdated execution revision" : ""}
          </summary>
          <AIConfigurationBadge value={a.ai_configuration} />
          <p>
            {new Date(a.created_at).toLocaleString()} · Analysis ID: {a.id}
          </p>
          {a.reason && <p className="error">{a.reason}</p>}
          {a.input && (
            <>
              <p>
                Coverage: {a.input.coverage.includedTests}/
                {a.input.coverage.affectedTests} affected tests ·{" "}
                {a.input.coverage.images} attached images ·{" "}
                {a.input.coverage.textCharacters} text characters.
              </p>
              {(a.input.coverage.importWarnings || []).map(
                (s: string, i: number) => (
                  <p key={"warning-" + i}>{s}</p>
                ),
              )}
              {a.input.coverage.omissions.map((s: string, i: number) => (
                <p key={i}>{s}</p>
              ))}
              <p>
                Video content is not inspected. Missing requirements limit
                product-defect conclusions.
              </p>
            </>
          )}
          {a.result && (
            <>
              <p className="analysis-summary">{a.result.summary}</p>
              {a.result.findings.map((f: any) => (
                <article key={f.fullName}>
                  <h5>{f.fullName}</h5>
                  <p>
                    {f.classification.replaceAll("_", " ")} · confidence:{" "}
                    {f.confidence}
                  </p>
                  <p>
                    <b>Observed:</b> {f.observation}
                  </p>
                  <p>
                    <b>Possible cause:</b> {f.hypothesis}
                  </p>
                  <b>Next checks</b>
                  <ul>
                    {f.nextChecks.map((n: string, i: number) => (
                      <li key={i}>{n}</li>
                    ))}
                  </ul>
                  <b>Supporting observations</b>
                  <ul>
                    {f.references.map((id: string) => {
                      const s = a.input.sources.find((r: any) => r.id === id);
                      return (
                        <li key={id}>
                          {s?.kind === "evidence" ? (
                            <a
                              href={`/api/native-runs/${detail.id}/evidence/${s.attemptId}/${s.fileId}`}
                            >
                              Attempt {s.ordinal}: {s.label}
                            </a>
                          ) : (
                            <span>
                              Attempt {s?.ordinal}: {s?.testName} — recorded
                              result
                            </span>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </article>
              ))}
            </>
          )}
          {a.input && (
            <details>
              <summary>Evidence included and unavailable</summary>
              <AIConfigurationBadge value={a.ai_configuration} />
              <ul>
                {a.input.sources
                  .filter((s: any) => s.kind === "evidence")
                  .map((s: any) => (
                    <li key={s.id}>
                      Attempt {s.ordinal} · {s.label} · {s.status}: {s.detail}
                    </li>
                  ))}
              </ul>
              <details>
                <summary>Text excerpts supplied to AI</summary>
                <AIConfigurationBadge value={a.ai_configuration} />
                {a.input.logs.map((l: any) => (
                  <div key={l.reference}>
                    <p>
                      {l.reference} ·{" "}
                      {l.truncated ? "Truncated excerpt" : "Complete text"}
                    </p>
                    <pre className="code-preview">{l.text}</pre>
                  </div>
                ))}
              </details>
            </details>
          )}
          {a.usage && (
            <p>
              Usage:{" "}
              {Object.entries(a.usage)
                .map(([k, v]) => `${k}: ${v}`)
                .join(" · ")}
            </p>
          )}
        </details>
      ))}
    </section>
  );
}
