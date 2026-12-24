import { useRef, useState } from "react";
import type { Story } from "./StoryBoard";
import { api } from "./workspace";
import { AIConfigurationBadge } from "./AIConfigurationBadge";

export const executionCommand = (message: string) =>
  /^(?:(?:please )?(?:execute|run|start) (?:all )?(?:the )?(?:tests|test cases)|(?:execut[aă]|ruleaz[aă]|porne[sș]te) (?:toate )?(?:testele|cazurile de test)|\/run)[.!]?$/i.test(
    message.trim(),
  );

type Step = {
  step: number;
  expected: string;
  actual: string;
  status: string;
  evidence: string[];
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
  ai_configuration: { model: string; effort: string } | null;
};
export function BrowserResults({
  rows,
  cancel,
}: {
  rows: Execution[];
  cancel: (id: string) => void;
}) {
  const first = rows[0];
  return (
    <div className="bubble browserResults">
      <strong>Browser execution</strong>
      <small>
        {first.environment} · {first.build} ·{" "}
        {new Date(first.created_at).toLocaleString()}
        <br />
        {first.target}
      </small>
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
          {r.reason && <p>{r.reason}</p>}
          <AIConfigurationBadge value={r.ai_configuration} />
          {r.steps?.map((s) => (
            <details key={s.step}>
              <summary>
                Step {s.step} · {s.status}
              </summary>
              <p>
                Expected — {s.expected}
                <br />
                Observed — {s.actual}
              </p>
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
          {r.verdict && (
            <a href={"/api/executions/" + r.id + "/report"}>Download report</a>
          )}
        </div>
      ))}
    </div>
  );
}

export function BrowserSetup({
  story,
  base,
  last,
  done,
  close,
}: {
  story: Story;
  base: string;
  last?: Execution;
  done: () => Promise<void>;
  close: () => void;
}) {
  const [target, setTarget] = useState(last?.target || ""),
    [environment, setEnvironment] = useState(last?.environment || "Dev"),
    [build, setBuild] = useState(last?.build || ""),
    [busy, setBusy] = useState(false),
    [note, setNote] = useState("");
  const [selection, setSelection] = useState(() =>
    story.cases.filter((c) => !c.needsClarification).slice(0, 100),
  );
  const key = useRef({ body: "", id: "" });
  const cases = selection.map(({ id, revision }) => ({ id, revision }));
  async function perform(action: string) {
    setBusy(true);
    setNote("");
    try {
      if (action === "run") {
        const body = { target, environment, build, cases };
        if (key.current.body !== JSON.stringify(body))
          key.current = { body: JSON.stringify(body), id: crypto.randomUUID() };
        await api(base + "/stories/" + story.id + "/browser-runs", {
          ...body,
          requestKey: key.current.id,
        });
        await done();
      } else {
        await api(base + "/browser-session/" + action, { target });
        setNote(
          action === "open"
            ? "Sign in in Chrome, return to the target, then save the session."
            : action === "save"
              ? "Session saved for up to 12 hours."
              : "Session cleared.",
        );
      }
    } catch (e: any) {
      setNote(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="browserSetup"
      onSubmit={(e) => {
        e.preventDefault();
        void perform("run");
      }}
    >
      <div className="between">
        <strong>Run in browser · {story.id}</strong>
        <button type="button" className="link" disabled={busy} onClick={close}>
          Close
        </button>
      </div>
      <p>
        Use a test environment. The agent can change app data. It reads visible
        page content and saves screenshots and checks locally.
      </p>
      <label>
        Target URL
        <input
          required
          type="url"
          value={target}
          placeholder="https://…"
          onChange={(e) => setTarget(e.target.value)}
        />
      </label>
      <div className="between">
        <label>
          Environment
          <input
            required
            value={environment}
            onChange={(e) => setEnvironment(e.target.value)}
          />
        </label>
        <label>
          Tested build
          <input
            required
            value={build}
            onChange={(e) => setBuild(e.target.value)}
          />
        </label>
      </div>
      <div>
        {["open", "save", "clear"].map((a, i) => (
          <button
            key={a}
            className="link"
            disabled={!target || busy}
            type="button"
            onClick={() => void perform(a)}
          >
            {["Open sign-in", "Save session", "Clear session"][i]}
          </button>
        ))}
      </div>
      <div className="browserCases">
        {story.cases.map((c) => {
          const selected = selection.some((s) => s.id === c.id);
          return (
            <label key={c.id}>
              <input
                type="checkbox"
                checked={selected}
                disabled={
                  c.needsClarification || (!selected && selection.length >= 100)
                }
                onChange={() =>
                  setSelection(
                    selected
                      ? selection.filter((s) => s.id !== c.id)
                      : [...selection, c],
                  )
                }
              />
              {c.title} · v{c.revision}
              {c.needsClarification ? " · Needs clarification" : ""}
            </label>
          );
        })}
      </div>
      {!cases.length && <p>Select a saved case without open clarifications.</p>}
      {note && <p role="status">{note}</p>}
      <button className="primary" disabled={busy || !cases.length}>
        Execute {cases.length} {cases.length === 1 ? "test" : "tests"}
      </button>
    </form>
  );
}
