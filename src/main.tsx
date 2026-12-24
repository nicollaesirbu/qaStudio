import { appVersion } from "../version";
import { ClearContext } from "./ClearContext";
import { AIConfigurationBadge } from "./AIConfigurationBadge";
import { AIConfiguration } from "./AIConfiguration";
import { RegressionWorkspace } from "./RegressionWorkspace";
import { Automation } from "./Automation";
import { Executor } from "./Executor";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import React, { useEffect, useState, useRef } from "react";
import { TeamContext } from "./workspace";
import "./style.css";
import { api, names, type Agent } from "./workspace";
import { Icon, Brand } from "./Icons";
import { StoryBoard } from "./StoryBoard";
import "./stories.css";
type Team = {
  connections: React.ReactNode;
  connected: boolean;
  provider?: string;
  flow: boolean;
  logout: () => void;
};
export function App({ team }: { team?: Team }) {
  const [me, setMe] = useState<any>(null),
    [config, setConfig] = useState<any>(),
    [provider, setProvider] = useState("auto"),
    [contextSource, setContextSource] = useState(""),
    [codex, setCodex] = useState<any>({ available: false }),
    [project, setProject] = useState("FL"),
    [agent, setAgent] = useState<Agent>("analysis"),
    [tab, setTab] = useState(
      team && !team.connected ? "integrations" : "stories",
    );
  const [messages, setMessages] = useState<any[]>([]),
    [runs, setRuns] = useState<any[]>([]),
    [sources, setSources] = useState<any[]>([]),
    [cases, setCases] = useState<any[]>([]),
    [integrations, setIntegrations] = useState<any[]>([]);
  const [draft, setDraft] = useState(""),
    [token, setToken] = useState(""),
    [key, setKey] = useState(""),
    [search, setSearch] = useState(""),
    [results, setResults] = useState<any[] | null>(null),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [selected, setSelected] = useState<any>(),
    [env, setEnv] = useState("Dev"),
    [retries, setRetries] = useState(2),
    [platform, setPlatform] = useState("web");
  const [newCase, setNewCase] = useState(false),
    [caseTitle, setCaseTitle] = useState(""),
    [sourceId, setSourceId] = useState(""),
    [steps, setSteps] = useState([{ action: "", data: "", expected: "" }]);
  const view = useRef("");
  const contextRevision = useRef(0);
  const generalComposer = useRef<HTMLTextAreaElement>(null);
  const storyDrafts = useRef(new Map<string, string>());
  view.current = project + "/" + agent + "/" + tab;
  const lead =
    me?.projects.find((p: any) => p.project === project)?.role === "lead";
  const access = me?.projects.find((p: any) => p.project === project);
  const can = (name: string) => !team || access?.permissions.includes(name);
  const viewer = access?.role === "viewer";
  const ai = !team
    ? "Codex"
    : team.provider === "claude"
      ? "Claude API"
      : team.connected
        ? "Codex"
        : "your AI provider";
  async function reload() {
    const m = await api("/me");
    if (
      m.projects.length &&
      !m.projects.some((p: any) => p.project === project)
    ) {
      setProject(m.projects[0].project);
      setPlatform(m.projects[0].project === "JM3" ? "both" : "web");
    }
    if (
      team &&
      me &&
      JSON.stringify(m.projects) !== JSON.stringify(me.projects)
    ) {
      setTab("stories");
      setAgent("analysis");
      setDraft("");
      setMessages([]);
      setRuns([]);
      setSources([]);
      setCases([]);
      setResults(null);
      setSelected(null);
      setNewCase(false);
      setContextSource("");
      storyDrafts.current.clear();
    }
    setMe(m);
    return m;
  }
  async function refresh() {
    if (tab === "settings" || tab === "stories" || tab === "integrations")
      return;
    const scope = project + "/" + agent + "/" + tab;
    const revision = contextRevision.current;
    const [ms, rs, ss, cs] = await Promise.all([
      api("/projects/" + project + "/messages?agent=" + agent),
      api("/projects/" + project + "/runs"),
      api("/projects/" + project + "/sources"),
      api("/projects/" + project + "/cases"),
    ]);
    if (view.current !== scope || revision !== contextRevision.current) return;
    setMessages(ms);
    setRuns(rs);
    setSources(ss);
    setCases(cs);
  }
  async function action(fn: () => Promise<unknown>) {
    setError("");
    setBusy(true);
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    api("/config")
      .then(setConfig)
      .catch((e) => setError(e.message));
    reload().catch((e) => {
      if (team) setError(e.message);
    });
  }, []);
  useEffect(() => {
    if (!me) return;
    let live = true;
    const load = () =>
      refresh().catch((e) => {
        if (live) setError(e.message);
      });
    load();
    const timer = setInterval(load, 3500);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [!!me, project, agent, tab]);
  useEffect(() => {
    if (!me) return;
    let live = true;
    api("/integrations")
      .then((v) => {
        if (!live) return;
        setIntegrations(v.items);
        setCodex(v.codex);
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
    };
  }, [!!me, project, team?.connected, team?.provider]);
  useEffect(() => {
    if (!team || !me) return;
    const timer = setInterval(
      () => reload().catch((e) => setError(e.message)),
      4000,
    );
    return () => clearInterval(timer);
  }, [!!team, project, JSON.stringify(me?.projects)]);
  useEffect(() => {
    if (team) setProvider("auto");
  }, [team?.provider]);
  useEffect(() => {
    if (!config?.googleClientId || me) return;
    let canceled = false;
    const script = document.createElement("script");
    script.src = "https://accounts.google.com/gsi/client";
    script.async = true;
    script.onload = () => {
      if (canceled) return;
      (window as any).google.accounts.id.initialize({
        client_id: config.googleClientId,
        callback: (r: any) =>
          action(async () => {
            await api("/auth/google", { credential: r.credential });
            await reload();
          }),
      });
      (window as any).google.accounts.id.renderButton(
        document.getElementById("google-login"),
        { theme: "outline", size: "large" },
      );
    };
    document.head.appendChild(script);
    return () => {
      canceled = true;
      script.remove();
    };
  }, [config, !!me]);
  if (team && (!me || !me.projects.length))
    return (
      <main className="teamPage">
        <Brand />
        <p role="status">
          {error ||
            (!me
              ? "Opening QA Studio…"
              : "No projects assigned. Ask the owner to update your permissions.")}
        </p>
        <button onClick={team.logout}>Sign out</button>
      </main>
    );
  if (!me)
    return (
      <main className="login">
        <div className="login-art">
          <span className="logo">Q</span>
          <h1>Your QA workspace.</h1>
          <p>From requirements to verified results.</p>
          <div className="journey">
            {Object.values(names).map((n, i) => (
              <div key={n}>
                <b>0{i + 1}</b>
                {n}
              </div>
            ))}
          </div>
        </div>
        <section className="login-form">
          <small>QA STUDIO / LOCAL PILOT</small>
          <h2>Welcome back</h2>
          <p>
            {config?.teamOrigin
              ? "Use your local owner key on this Mac."
              : "Use the local access key on this Mac while Google sign-in is being configured."}
          </p>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              action(async () => {
                await api("/auth/local", { token });
                setToken("");
                await reload();
              });
            }}
          >
            <label>
              Local access key
              <input
                type="password"
                autoComplete="off"
                value={token}
                onChange={(e) => setToken(e.target.value)}
                required
              />
            </label>
            <button disabled={busy || !token}>Open workspace</button>
          </form>
          <div id="google-login" />
          {config?.teamOrigin ? (
            <a href={config.teamOrigin}>Sign in with Google as a team member</a>
          ) : (
            !config?.googleClientId && (
              <div className="notice">
                Google sign-in requires a dedicated OAuth Web Client ID. Team
                access is not active yet.
              </div>
            )
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
        </section>
      </main>
    );
  async function submit() {
    if (!draft.trim() || busy) return;
    await action(async () => {
      await api("/projects/" + project + "/runs", {
        agent,
        message: draft,
        provider,
        sourceIds: contextSource ? [contextSource] : [],
        environment: env,
        platforms: platform === "both" ? ["android", "ios"] : [platform],
        retries,
        requestKey: crypto.randomUUID(),
      });
      setDraft("");
      await refresh();
    });
  }
  const openAgent = (a: Agent) => {
    setAgent(a);
    setTab("workspace");
    setDraft("");
    setContextSource("");
    setMessages([]);
    setSelected(null);
  };
  const current = runs.filter((r) => r.agent === agent);
  return (
    <TeamContext.Provider
      value={
        team
          ? { ...access, provider: team.connected ? team.provider : undefined }
          : undefined
      }
    >
      <div className="shell">
        <aside>
          <a
            href="/"
            onClick={
              team
                ? (e) => {
                    e.preventDefault();
                    setTab("stories");
                  }
                : undefined
            }
            aria-label="QA Studio home"
          >
            <Brand />
          </a>
          <label className="project-label">
            PROJECT
            <div className="projectSelect">
              <Icon name={project === "JM3" ? "layers" : "web"} />
              <select
                aria-label="Project"
                value={project}
                onChange={(e) => {
                  setProject(e.target.value);
                  setDraft("");
                  setTab("stories");
                  setError("");
                  setCaseTitle("");
                  setSteps([{ action: "", data: "", expected: "" }]);
                  setContextSource("");
                  setPlatform(e.target.value === "FL" ? "web" : "both");
                  setMessages([]);
                  setRuns([]);
                  setSources([]);
                  setCases([]);
                  setResults(null);
                  setSelected(null);
                  setNewCase(false);
                  setAgent("analysis");
                }}
              >
                {me.projects.map((p: any) => (
                  <option key={p.project} value={p.project}>
                    {p.project === "FL"
                      ? "Intra-Hub / Web"
                      : p.project === "JM3"
                        ? "JM3 / Unity"
                        : p.project}
                  </option>
                ))}
              </select>
            </div>
          </label>
          {lead && (
            <button
              className={
                "regressionLink" +
                (agent === "regression" && tab === "workspace" ? " active" : "")
              }
              onClick={() => openAgent("regression")}
            >
              <Icon name="run" />
              Regression Runner
              <Icon name="out" size={14} />
            </button>
          )}
          <small>WORKSPACE</small>
          <nav>
            <button
              className={tab === "stories" ? "active" : ""}
              onClick={() => setTab("stories")}
            >
              <Icon name="home" />
              User stories
            </button>
            <button
              className={tab === "sources" ? "active" : ""}
              onClick={() => setTab("sources")}
            >
              <Icon name="layers" />
              Sources &amp; cases
            </button>
            <button
              className={tab === "integrations" ? "active" : ""}
              onClick={() => setTab("integrations")}
            >
              <Icon name="link" />
              Connections
            </button>
            {me.user.id === "owner" && (
              <button
                className={tab === "settings" ? "active" : ""}
                onClick={() => setTab("settings")}
              >
                Settings
              </button>
            )}
          </nav>
          <small>AGENT TOOLS</small>
          <nav>
            {(Object.keys(names) as Agent[])
              .filter((a) => a !== "regression")
              .map((a, i) => (
                <button
                  className={agent === a && tab === "workspace" ? "active" : ""}
                  key={a}
                  onClick={() => openAgent(a)}
                >
                  <Icon
                    name={i === 0 ? "analysis" : i === 1 ? "exec" : "auto"}
                  />
                  {names[a]}
                </button>
              ))}
          </nav>
          <footer>
            <div className="identity">
              <div className="initials">
                {me.user.name
                  .split(" ")
                  .map((n: string) => n[0])
                  .slice(0, 2)
                  .join("")}
              </div>
              <div>
                <b>{me.user.name}</b>
                <span>{lead ? "QA Lead" : viewer ? "Viewer" : "Tester"}</span>
              </div>
            </div>
            <button
              onClick={() =>
                action(async () => {
                  if (team) return team.logout();
                  await api("/logout", {});
                  storyDrafts.current.clear();
                  setMe(null);
                  setTab("stories");
                  setDraft("");
                  setRuns([]);
                  setSources([]);
                  setCases([]);
                  setContextSource("");
                  setIntegrations([]);
                  setSelected(null);
                  setResults(null);
                  setNewCase(false);
                  setMessages([]);
                })
              }
            >
              Sign out
            </button>
          </footer>
        </aside>
        {tab === "settings" ? (
          <AIConfiguration />
        ) : tab === "stories" ? (
          <StoryBoard
            key={project}
            drafts={storyDrafts.current}
            project={project}
            user={me.user.name}
            userId={me.user.id}
            codex={codex.available}
            provider={provider}
            setProvider={setProvider}
            openAgent={openAgent}
            newCase={(id) => {
              setTab("sources");
              setSourceId(id);
              setNewCase(true);
              setCaseTitle("");
              setSteps([{ action: "", data: "", expected: "" }]);
            }}
          />
        ) : (
          <main className="workspace">
            <header>
              <div>
                <small>
                  {project === "FL"
                    ? "INTRA-HUB / PLAYWRIGHT"
                    : "JM3 / ALTTESTER"}
                </small>
                <h1>
                  {tab === "sources"
                    ? "Sources & test cases"
                    : tab === "integrations"
                      ? "Connections"
                      : names[agent]}
                </h1>
              </div>
              <span className="badge">
                {team ? "Team workspace" : "Local pilot"}
              </span>
            </header>
            <div className="notice">
              {team
                ? (team.connected
                    ? ai + " connected. "
                    : "Choose your AI account in Connections. ") +
                  (team.flow
                    ? "Flow connected."
                    : "Connect Flow to import stories.") +
                  (viewer ? " Viewer access is read-only." : "")
                : codex.available
                  ? "Codex CLI is connected to your local ChatGPT account. Chat can analyze requirements and draft suggestions. Browser execution and branch-based automation are available in their agent panels. Flow report publication remains unavailable."
                  : "Connect Codex CLI on this Mac to enable AI chat. Team sign-in and test execution require separate setup."}
            </div>
            {error && (
              <div className="error" role="alert">
                {error}
                <button onClick={() => setError("")}>Dismiss</button>
              </div>
            )}
            {tab === "integrations" && team ? (
              team.connections
            ) : tab === "integrations" ? (
              <section className="panel">
                <h2>Integration readiness</h2>
                {integrations.map((i) => (
                  <article className="connection" key={i.name}>
                    <div>
                      <h3>{i.name}</h3>
                      <p>{i.detail}</p>
                    </div>
                    <span
                      className={
                        "badge " + (i.status === "Connected" ? "good" : "warn")
                      }
                    >
                      {i.status}
                    </span>
                  </article>
                ))}
              </section>
            ) : tab === "sources" ? (
              <>
                <section className="panel">
                  <h2>Bring requirements from Flow</h2>
                  <p>
                    Reads use your verified personal identity. Existing Flow
                    descriptions remain unchanged.
                  </p>
                  <form
                    className="inline"
                    onSubmit={(e) => {
                      e.preventDefault();
                      action(async () => {
                        await api("/projects/" + project + "/sources", { key });
                        setKey("");
                        await refresh();
                      });
                    }}
                  >
                    <label>
                      Flow issue key
                      <input
                        placeholder={project + "-123"}
                        value={key}
                        onChange={(e) => setKey(e.target.value.toUpperCase())}
                        required
                      />
                    </label>
                    <button disabled={busy || viewer}>Import source</button>
                  </form>
                  {sources.map((s) => (
                    <article className="row" key={s.id}>
                      <div>
                        <b>
                          {s.id} / {s.title}
                        </b>
                        <p>Revision {s.revision}</p>
                      </div>
                      <span className="badge">
                        {s.indexed ? "Indexed" : "Ready to index"}
                      </span>
                    </article>
                  ))}
                  <form
                    className="inline"
                    onSubmit={(e) => {
                      e.preventDefault();
                      action(async () =>
                        setResults(
                          await api("/projects/" + project + "/search", {
                            text: search,
                          }),
                        ),
                      );
                    }}
                  >
                    <label>
                      Semantic search
                      <input
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Find cases about daily rewards…"
                        required
                      />
                    </label>
                    <button disabled={busy || viewer || !sources.length}>
                      Search
                    </button>
                  </form>
                  <p className="muted">
                    The first search downloads the local embedding model.
                    Current Flow access is verified before results are returned.
                  </p>
                  {results && (
                    <div aria-live="polite">
                      {results.length ? (
                        results.map((r) => (
                          <article className="row" key={r.id}>
                            <b>
                              {r.id} / {r.title}
                            </b>
                            <span>{Number(r.similarity).toFixed(3)}</span>
                          </article>
                        ))
                      ) : (
                        <p>No accessible matches.</p>
                      )}
                    </div>
                  )}
                </section>
                <section className="panel">
                  <div className="row">
                    <h2>Local test-case drafts</h2>
                    <button
                      disabled={!sources.length || viewer}
                      onClick={() => {
                        setNewCase(!newCase);
                        setSourceId(sources[0]?.id || "");
                      }}
                    >
                      New draft
                    </button>
                  </div>
                  <p>
                    Drafts are stored locally. Publishing to Flow Test
                    Management requires its connector.
                  </p>
                  {newCase && (
                    <form
                      className="case-form"
                      onSubmit={(e) => {
                        e.preventDefault();
                        action(async () => {
                          await api("/projects/" + project + "/cases", {
                            sourceId,
                            title: caseTitle,
                            steps,
                          });
                          setNewCase(false);
                          setCaseTitle("");
                          setSteps([{ action: "", data: "", expected: "" }]);
                          await refresh();
                        });
                      }}
                    >
                      <label>
                        Source
                        <select
                          value={sourceId}
                          onChange={(e) => setSourceId(e.target.value)}
                        >
                          {sources.map((s) => (
                            <option key={s.id}>{s.id}</option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Case title
                        <input
                          autoFocus
                          value={caseTitle}
                          onChange={(e) => setCaseTitle(e.target.value)}
                          required
                        />
                      </label>
                      {steps.map((s, i) => (
                        <fieldset key={i}>
                          <legend>Step {i + 1}</legend>
                          {(["action", "data", "expected"] as const).map(
                            (k) => (
                              <label key={k}>
                                {k === "expected"
                                  ? "Expected result"
                                  : k === "data"
                                    ? "Test data"
                                    : "Action"}
                                <textarea
                                  value={s[k]}
                                  required={k !== "data"}
                                  onChange={(e) =>
                                    setSteps(
                                      steps.map((old, j) =>
                                        j === i
                                          ? { ...old, [k]: e.target.value }
                                          : old,
                                      ),
                                    )
                                  }
                                />
                              </label>
                            ),
                          )}
                        </fieldset>
                      ))}
                      <div className="inline">
                        <button
                          type="button"
                          className="secondary"
                          onClick={() =>
                            setSteps([
                              ...steps,
                              { action: "", data: "", expected: "" },
                            ])
                          }
                        >
                          Add step
                        </button>
                        <button disabled={busy}>Save draft</button>
                      </div>
                    </form>
                  )}
                  {cases.map((c) => (
                    <details key={c.id}>
                      <summary>
                        {c.title}
                        <span className="badge">
                          {c.eligible
                            ? "Eligible for automation"
                            : "Needs verified execution"}
                        </span>
                      </summary>
                      <p>
                        {c.source_id} / Revision {c.revision}
                      </p>
                      <ol>
                        {c.steps.map((s: any, i: number) => (
                          <li key={i}>
                            <b>{s.action}</b>
                            <p>Data — {s.data || "None specified"}</p>
                            <p>Expected — {s.expected}</p>
                          </li>
                        ))}
                      </ol>
                    </details>
                  ))}
                  {!cases.length && (
                    <div className="empty">
                      Import a requirement to create a structured test-case
                      draft.
                    </div>
                  )}
                </section>
              </>
            ) : (
              <>
                {agent === "automation" && can("automate") && (
                  <Automation key={project} project={project} />
                )}
                {agent === "executor" && can("execute") && (
                  <Executor
                    key={project}
                    project={project}
                    cases={cases}
                    onComplete={() => {
                      void refresh();
                    }}
                  />
                )}
                {agent === "regression" &&
                  (can("mobile") || can("regress")) && (
                    <RegressionWorkspace key={project} project={project} />
                  )}
                {team &&
                  ((agent === "executor" && !can("execute")) ||
                    (agent === "automation" && !can("automate")) ||
                    (agent === "regression" &&
                      !can("mobile") &&
                      !can("regress"))) && (
                    <p className="notice">
                      Ask the owner to enable this tool for your role. Your
                      project history stays available.
                    </p>
                  )}
                <section className="panel conversation">
                  <div className="row conversationHead">
                    <h2>Conversation</h2>
                    <ClearContext
                      project={project}
                      agent={agent}
                      lastMessageId={messages.at(-1)?.id}
                      pending={current.some((r) =>
                        ["queued", "running"].includes(r.state),
                      )}
                      busy={busy}
                      act={action}
                      onCleared={() => {
                        if (
                          view.current !==
                          project + "/" + agent + "/workspace"
                        )
                          return;
                        contextRevision.current++;
                        setMessages([]);
                        setDraft("");
                        setContextSource("");
                        setSelected(null);
                        generalComposer.current?.focus({ preventScroll: true });
                      }}
                    />
                    <span className="badge">{current.length} requests</span>
                  </div>
                  {messages.length ? (
                    messages.map((m) => (
                      <article className={"message " + m.role} key={m.id}>
                        <small>
                          {m.role === "user"
                            ? "YOU"
                            : m.role === "assistant"
                              ? m.ai_configuration?.model?.startsWith("claude")
                                ? "CLAUDE API"
                                : "CODEX CLI"
                              : "CONNECTION STATUS"}{" "}
                          / {new Date(m.created_at).toLocaleTimeString()}
                        </small>
                        <AIConfigurationBadge value={m.ai_configuration} />
                        {m.role === "assistant" ? (
                          <div className="markdown">
                            <ReactMarkdown
                              remarkPlugins={[remarkGfm]}
                              components={{
                                img: ({ alt }) => (
                                  <span>{alt || "Image omitted"}</span>
                                ),
                                a: ({ children, href }) => (
                                  <a
                                    href={href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                  >
                                    {children}
                                  </a>
                                ),
                              }}
                            >
                              {m.body}
                            </ReactMarkdown>
                          </div>
                        ) : (
                          <p>{m.body}</p>
                        )}
                      </article>
                    ))
                  ) : (
                    <div className="empty">
                      <h3>
                        {agent === "analysis"
                          ? "Start with a requirement"
                          : agent === "executor"
                            ? "Every step needs evidence"
                            : agent === "automation"
                              ? "Preserve the business flow"
                              : "Prepare a traceable regression"}
                      </h3>
                      <p>
                        {agent === "analysis"
                          ? "Import a Flow story, then describe what you want to analyze."
                          : "Requests and connection blockers are saved with your project history."}
                      </p>
                    </div>
                  )}
                  <form
                    className="composer"
                    onSubmit={(e) => {
                      e.preventDefault();
                      submit();
                    }}
                  >
                    <label className="sr-only" htmlFor="message">
                      Message
                    </label>
                    <textarea
                      id="message"
                      ref={generalComposer}
                      readOnly={busy || viewer}
                      placeholder="Describe the task for this agent…"
                      value={draft}
                      onChange={(e) => setDraft(e.target.value)}
                      rows={3}
                      maxLength={8000}
                    />
                    <label>
                      Attach a Flow source
                      <select
                        value={contextSource}
                        disabled={busy}
                        onChange={(e) => setContextSource(e.target.value)}
                      >
                        <option value="">Conversation only</option>
                        {sources.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.id} / {s.title}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p className="muted">
                      {ai} receives up to 20 recent messages from this project
                      and agent. Attached sources are reread from Flow.
                    </p>
                    <div className="row">
                      <select
                        aria-label="AI provider"
                        value={provider}
                        onChange={(e) => setProvider(e.target.value)}
                      >
                        <option value="auto">
                          Auto
                          {codex.available
                            ? team
                              ? " / " + ai
                              : " / Codex CLI"
                            : " / awaiting connection"}
                        </option>
                        <option
                          value="codex"
                          disabled={
                            !codex.available || team?.provider === "claude"
                          }
                        >
                          Codex CLI
                        </option>
                        <option value="chatgpt" disabled>
                          ChatGPT / unavailable
                        </option>
                        <option
                          value="claude"
                          disabled={
                            !team?.connected || team?.provider !== "claude"
                          }
                        >
                          {team?.connected && team.provider === "claude"
                            ? "Claude API"
                            : "Claude / unavailable"}
                        </option>
                      </select>
                      <button
                        disabled={
                          busy ||
                          viewer ||
                          (!!team && !team.connected) ||
                          !draft.trim()
                        }
                      >
                        {codex.available
                          ? "Send message ↑"
                          : team
                            ? "Connect AI first"
                            : "Save request ↑"}
                      </button>
                    </div>
                  </form>
                </section>
                {current.length > 0 && (
                  <section className="panel">
                    <h2>Request history</h2>
                    {current
                      .filter((r) => ["queued", "running"].includes(r.state))
                      .map((r) => (
                        <div className="row" key={r.id} role="status">
                          <p>
                            {r.request.provider === "claude"
                              ? "Claude API"
                              : "Codex"}{" "}
                            {r.state} / {r.id.slice(0, 8)}
                          </p>
                          <button
                            onClick={() =>
                              action(async () => {
                                await api("/runs/" + r.id + "/cancel", {});
                                await refresh();
                              })
                            }
                          >
                            Cancel request
                          </button>
                        </div>
                      ))}
                    {current.map((r) => (
                      <button
                        className="run-row"
                        key={r.id}
                        onClick={() =>
                          action(async () =>
                            setSelected(await api("/runs/" + r.id)),
                          )
                        }
                      >
                        <div>
                          <b>{r.request.message.slice(0, 85)}</b>
                          <small>{r.id}</small>
                        </div>
                        <span
                          className={
                            "badge " +
                            (r.state === "completed" ? "good" : "warn")
                          }
                        >
                          {r.state}
                        </span>
                      </button>
                    ))}
                  </section>
                )}
                {selected && (
                  <section className="panel" aria-live="polite">
                    <h2>Request {selected.id.slice(0, 8)}</h2>
                    {selected.events
                      ?.filter((e: any) => e.body.usage)
                      .map((e: any) => (
                        <p key={e.id}>
                          Codex usage / Input {e.body.usage.input_tokens} tokens
                          / Output {e.body.usage.output_tokens} tokens
                        </p>
                      ))}
                    <p>
                      {runs.find((r) => r.id === selected.id)?.reason ||
                        selected.reason ||
                        "Waiting for the worker"}
                    </p>
                    <p>
                      Environment {selected.request.environment} / Platforms{" "}
                      {selected.request.platforms.join(", ")}
                    </p>
                  </section>
                )}
              </>
            )}
            <p className="bottom">
              QA Studio v{appVersion} / Persistent local workspace / Flow is the
              reporting destination
            </p>
          </main>
        )}
      </div>
    </TeamContext.Provider>
  );
}
