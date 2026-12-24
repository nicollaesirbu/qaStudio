import { TeamAccess } from "./TeamAccess";
import { useEffect, useState } from "react";
import { api } from "./workspace";
import type { AISettings, Model } from "../server/ai-settings";
const labels = {
  analysis: "Test Analysis",
  executor: "Test Executor",
  automation: "Test Automation",
  regression: "Regression Runner",
  failure: "Failure Analysis",
};
export function AIConfiguration() {
  const [config, setConfig] = useState<AISettings>();
  const [models, setModels] = useState<Model[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    setError("");
    try {
      const data = await api("/settings/ai");
      setConfig(data.config);
      setModels(data.models);
      setHistory(data.history);
      setError(data.error);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    void load();
  }, []);
  function row(key: "global" | keyof AISettings["agents"], name: string) {
    if (!config) return null;
    const value = key === "global" ? config.global : config.agents[key];
    const modelId =
      value.model ?? (key === "global" ? null : config.global.model);
    const model =
      models.find((m) => m.id === modelId) ??
      (!modelId ? models.find((m) => m.isDefault) : undefined);
    const effort =
      value.effort ??
      (key === "global" ? null : config.global.effort) ??
      model?.defaultEffort;
    const invalid = !model || !model.efforts.includes(effort!);
    function update(field: "model" | "effort", next: string) {
      setSaved("");
      setConfig((old) => {
        if (!old) return old;
        const current = key === "global" ? old.global : old.agents[key];
        const updated = { ...current, [field]: next || null };
        return key === "global"
          ? { ...old, global: updated }
          : { ...old, agents: { ...old.agents, [key]: updated } };
      });
    }
    return (
      <fieldset className="aiRow" key={key}>
        <legend>{name}</legend>
        <label>
          Model
          <select
            aria-label={name + " model"}
            value={value.model ?? ""}
            onChange={(e) => update("model", e.target.value)}
            disabled={busy || !models.length}
          >
            <option value="">
              {key === "global" ? "Codex default" : "Use global default"}
            </option>
            {value.model && !models.some((m) => m.id === value.model) && (
              <option value={value.model}>{value.model} (unavailable)</option>
            )}
            {models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Reasoning effort
          <select
            aria-label={name + " reasoning effort"}
            value={value.effort ?? ""}
            onChange={(e) => update("effort", e.target.value)}
            disabled={busy || !model}
          >
            <option value="">
              {key === "global" ? "Model default" : "Use global default"}
            </option>
            {value.effort && !model?.efforts.includes(value.effort) && (
              <option value={value.effort}>{value.effort} (unsupported)</option>
            )}
            {model?.efforts.map((e) => (
              <option key={e} value={e}>
                {e}
              </option>
            ))}
          </select>
        </label>
        <small className={invalid ? "aiInvalid" : ""}>
          {invalid
            ? "Select an available model and supported reasoning level."
            : `Effective selection · ${model.name} · ${effort}`}
        </small>
      </fieldset>
    );
  }
  return (
    <main className="workspace aiSettings">
      <header>
        <div>
          <small>SETTINGS</small>
          <h1>AI Configuration</h1>
        </div>
        <span className="badge">Codex CLI</span>
      </header>
      <p>
        Choose the defaults for your local owner connection across all projects.
        Each agent can override them. Changes apply when the next AI request
        starts. Active requests keep their settings.
      </p>
      <p>
        Reasoning options come from the connected model catalog. Higher effort
        can increase response time and usage. Failure Analysis applies to web
        and mobile regression findings.
      </p>
      {error && <p role="alert">{error}</p>}
      {saved && <p role="status">{saved}</p>}
      {!config && (
        <p>
          {busy
            ? "Loading AI configuration…"
            : "Configuration could not be loaded."}
        </p>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          setSaved("");
          try {
            const result = await api("/settings/ai", config, "PUT");
            setConfig(result.config);
            setSaved("AI configuration saved.");
          } catch (e: any) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        {row("global", "Global default")}
        {Object.entries(labels).map(([key, label]) =>
          row(key as keyof AISettings["agents"], label),
        )}
        <div className="aiActions">
          <button disabled={busy || !config || !models.length} type="submit">
            {busy ? "Please wait…" : "Save configuration"}
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setSaved("");
              void load();
            }}
          >
            Reload saved settings and models
          </button>
        </div>
      </form>
      <TeamAccess />
      <h2>Recent AI requests</h2>
      <p>
        Recorded model and reasoning settings at request start. Older requests
        have no configuration record.
      </p>
      {!history.length ? (
        <p>No recorded requests yet.</p>
      ) : (
        <div className="aiHistory">
          <table>
            <thead>
              <tr>
                <th>Started</th>
                <th>Agent</th>
                <th>Model</th>
                <th>Reasoning</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{new Date(h.created_at).toLocaleString()}</td>
                  <td>{labels[h.agent as keyof typeof labels]}</td>
                  <td>{h.model}</td>
                  <td>{h.effort}</td>
                  <td>{h.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}
