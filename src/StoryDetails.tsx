import type { criterionReview } from "../server/analysis-review";
import { useAccess } from "./workspace";
import { Fragment } from "react";
import { executionCommand } from "../execution-command";
import { BrowserResults } from "./BrowserChat";
import { ClearContext } from "./ClearContext";
import { AIConfigurationBadge } from "./AIConfigurationBadge";
import { useEffect, useRef, useState } from "react";
import { Icon } from "./Icons";
import { api, names } from "./workspace";
import type { CaseInfo, Props, Story, Stage } from "./StoryBoard";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";

type DetailProps = Props & {
  story: Story;
  stage: Stage;
  refresh: () => Promise<void>;
  close: () => void;
};
function status(c: CaseInfo, s: Stage) {
  if (s === "analysis")
    return c.needsClarification ? "Needs clarification" : "Ready";
  if (s === "executor") return c.verdict || "Not run";
  return c.automated
    ? "Automated"
    : c.automationState?.replaceAll("_", " ") || "Not covered";
}
function concern(c: CaseInfo, s: Stage) {
  return s === "analysis"
    ? c.needsClarification
    : s === "executor"
      ? c.verdict === "Failed" || c.verdict === "Blocked"
      : !c.automated;
}
type Step = { action: string; data: string; expected: string };
type AnalysisFormat = "" | "xlsx" | "csv" | "flow";
function ConfirmCriterion({
  path,
  revision,
}: {
  path: string;
  revision: number;
}) {
  const [review, setReview] =
    useState<ReturnType<typeof criterionReview>>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    api(path)
      .then(({ review }) => {
        if (!current) return;
        if (review && review.revision !== revision)
          setError("This case has changed. Reopen the latest version.");
        else setReview(review);
      })
      .catch((e) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [path, revision]);
  if (error) return <p role="alert">{error}</p>;
  if (!review) return null;
  const {
    caseId,
    functionalHash,
    sourceId,
    sourceRevision,
    criterion,
    requirement,
    confirmed,
  } = review;
  async function confirm() {
    setBusy(true);
    try {
      const result = await api(path, {
        caseId,
        revision,
        functionalHash,
        sourceId,
        sourceRevision,
        criterion,
        confirm: true,
      });
      setReview(result.review);
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="caseSteps">
      <b>
        {sourceId} · Imported revision {sourceRevision}
      </b>
      <p>{requirement}</p>
      {requirement !== criterion && (
        <p>
          <b>Original excerpt</b>
          {criterion}
        </p>
      )}
      {confirmed ? (
        <strong role="status">Manually confirmed for v{revision}</strong>
      ) : (
        <>
          <p>
            Review the edited steps above. Confirm only if they still test this
            criterion.
          </p>
          <button
            disabled={busy}
            className="link"
            onClick={() => void confirm()}
          >
            Confirm criterion for v{revision}
          </button>
        </>
      )}
    </div>
  );
}
function CaseSteps({
  path,
  revision,
  review,
}: {
  path: string;
  revision: number;
  review: boolean;
}) {
  const [steps, setSteps] = useState<Step[]>(),
    [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    api(path + "/steps")
      .then((result) => {
        if (!current) return;
        if (result.revision !== revision)
          setError("This case has changed. Reopen the latest version.");
        else setSteps(result.steps);
      })
      .catch((e) => {
        if (current) setError(e.message);
      });
    return () => {
      current = false;
    };
  }, [path, revision]);
  if (error) return <p role="alert">{error}</p>;
  if (!steps) return <small>Loading steps…</small>;
  if (!steps.length) return <small>No saved steps.</small>;
  return (
    <>
      <ol className="caseSteps">
        {steps.map((step, i) => (
          <li key={i}>
            <strong>{step.action}</strong>
            {step.data && (
              <div>
                <b>Data</b> {step.data}
              </div>
            )}
            <div>
              <b>Expected</b> {step.expected}
            </div>
          </li>
        ))}
      </ol>
      {review && (
        <ConfirmCriterion path={path + "/criterion"} revision={revision} />
      )}
    </>
  );
}
export function StoryDetails({
  story,
  stage,
  project,
  drafts,
  refresh,
  close,
  codex,
  provider,
  setProvider,
  openAgent,
  newCase,
}: DetailProps) {
  const { ai, viewer, team, can } = useAccess();
  const key = project + "/" + story.id + "/" + stage,
    base = "/projects/" + project,
    scope = "?storyId=" + encodeURIComponent(story.id);
  const [draft, setDraft] = useState(drafts.get(key) || ""),
    [messages, setMessages] = useState<any[]>([]),
    [runs, setRuns] = useState<any[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(""),
    [loadError, setLoadError] = useState(""),
    [only, setOnly] = useState(
      stage === "executor" && story.cases.some((c) => concern(c, stage)),
    );

  const executions = messages.flatMap((m) => m.executions || []);
  const running = executions.some((r) =>
    ["queued", "running"].includes(r.state),
  );
  const [format, setFormat] = useState<AnalysisFormat>("");
  const localDrafts = format === "xlsx" || format === "csv";
  const exportPath = "/api" + base + "/stories/" + encodeURIComponent(story.id);
  const [expanded, setExpanded] = useState<string>();
  const sequence = useRef(0),
    box = useRef<HTMLDivElement>(null),
    composer = useRef<HTMLTextAreaElement>(null);
  const outstanding = runs.filter(
    (r) => r.agent === stage && ["running", "queued"].includes(r.state),
  );
  const issues = story.cases.filter((c) => concern(c, stage));
  async function update() {
    const id = ++sequence.current;
    try {
      const [ms, rs] = await Promise.all([
        api(base + "/messages" + scope + "&agent=" + stage),
        api(base + "/runs" + scope),
      ]);
      if (id === sequence.current) {
        setMessages(ms);
        setRuns(rs);
        setFormat(
          (current) =>
            current ||
            rs.find(
              (r: any) => r.agent === "analysis" && r.request.analysisFormat,
            )?.request.analysisFormat ||
            "",
        );
        setLoadError("");
      }
    } catch (e: any) {
      if (id === sequence.current) setLoadError(e.message);
    }
  }
  useEffect(() => {
    void update();
    const timer = setInterval(update, 3500);
    composer.current?.focus({ preventScroll: true });
    const frame = requestAnimationFrame(() => {
      const chat = composer.current?.closest(".storyChat");
      const row = chat?.closest(".storyRow");
      const target = row && row.clientHeight <= window.innerHeight ? row : chat;
      target?.scrollIntoView({ block: "center" });
    });
    return () => {
      clearInterval(timer);
      sequence.current++;
      cancelAnimationFrame(frame);
    };
  }, [key]);
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [messages.at(-1)?.id]);
  async function act(fn: () => Promise<void>) {
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e: any) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  async function downloadAnalysis() {
    const response = await fetch(exportPath + "/analysis.xlsx");
    if (!response.ok)
      throw Error((await response.json()).error || "Could not download Excel.");
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = story.id + "_test_analysis.xlsx";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function send() {
    if (viewer) return;
    if (stage === "executor" && executionCommand(draft) && !can("execute")) {
      setError("Ask the owner to enable browser execution for this project.");
      return;
    }

    if (
      !draft.trim() ||
      busy ||
      outstanding.length ||
      (stage === "analysis" && !localDrafts)
    )
      return;
    void act(async () => {
      if (stage === "executor" && executionCommand(draft)) {
        if (running) throw Error("Tests are already running for this story.");
        await api(base + "/stories/" + story.id + "/browser-runs", {
          message: draft.trim(),
          requestKey: crypto.randomUUID(),
        });
      } else
        await api(base + "/runs", {
          storyId: story.id,
          agent: stage,
          ...(stage === "analysis" ? { analysisFormat: format } : {}),
          message: draft,
          provider,
          platforms: project === "JM3" ? ["android", "ios"] : ["web"],
          requestKey: crypto.randomUUID(),
        });
      if (drafts.get(key) === draft) drafts.delete(key);
      setDraft("");
      await Promise.all([update(), refresh()]);
    });
  }
  const showIssues = only && !!issues.length;
  return (
    <div className="focus" id={"details-" + story.id}>
      <section>
        <div className="between">
          <h3>
            <Icon
              name={
                stage === "analysis"
                  ? "analysis"
                  : stage === "executor"
                    ? "exec"
                    : "auto"
              }
            />
            {names[stage]}
          </h3>
          <button
            className="link"
            disabled={viewer && stage === "analysis"}
            onClick={() =>
              stage === "analysis" ? newCase(story.id) : openAgent(stage)
            }
          >
            {stage === "analysis" ? "New draft" : "Open " + names[stage]}
            <Icon name={stage === "analysis" ? "plus" : "out"} size={14} />
          </button>
        </div>
        {stage === "analysis" && (
          <div className="analysisFormat">
            <label>
              In which format would you like your test cases?
              <select
                aria-label="Test case format"
                value={format}
                disabled={busy || !!outstanding.length}
                onChange={(e) => setFormat(e.target.value as AnalysisFormat)}
              >
                <option value="">Choose a format</option>
                <option value="xlsx">Excel workbook (.xlsx)</option>
                <option value="csv">CSV (Excel-compatible)</option>
                <option value="flow">Flow</option>
              </select>
            </label>
            <p className="sub">
              {format === "flow"
                ? "Flow test-case saving is not available yet. Select Excel or CSV to save local drafts."
                : localDrafts
                  ? "The agent saves local drafts here. Excel includes coverage, open decisions, steps and source revisions. Execution starts separately."
                  : "Choose a format before asking the agent to create test cases."}
            </p>
            {!!story.cases.length && (
              <div className="flex">
                <a
                  href={exportPath + "/analysis.xlsx"}
                  download
                  onClick={(event) => {
                    if (team) return;
                    event.preventDefault();
                    if (!busy) void act(downloadAnalysis);
                  }}
                >
                  Download Excel
                </a>
                <a href={exportPath + "/cases.csv"} download>
                  Download CSV
                </a>
              </div>
            )}
          </div>
        )}
        <div className="tabs">
          <button
            className={!showIssues ? "active" : ""}
            onClick={() => setOnly(false)}
          >
            All tests ({story.cases.length})
          </button>
          <button
            disabled={!issues.length}
            className={showIssues ? "active" : ""}
            onClick={() => setOnly(true)}
          >
            {stage === "executor"
              ? "Failed & blocked"
              : stage === "analysis"
                ? "Needs clarification"
                : "Uncovered"}{" "}
            ({issues.length})
          </button>
        </div>
        <div className="tcList">
          {(showIssues ? issues : story.cases).map((c) => {
            const label = status(c, stage),
              flagged = concern(c, stage);
            const isOpen = expanded === c.id;
            return (
              <div key={c.id} className="testInfo">
                <div className="tc">
                  <button
                    className="testTitle"
                    aria-expanded={isOpen}
                    onClick={() => setExpanded(isOpen ? undefined : c.id)}
                  >
                    <Icon name={isOpen ? "down" : "right"} size={13} />
                    <span>
                      <strong>{c.title}</strong>
                      <small>
                        v{c.revision}
                        {stage === "executor" && c.build
                          ? " · " + c.environment + " · " + c.build
                          : ""}
                      </small>
                    </span>
                  </button>
                  {stage === "analysis" ? (
                    <label className="flag">
                      <input
                        type="checkbox"
                        checked={c.needsClarification}
                        disabled={busy || viewer}
                        onChange={(e) => {
                          const needsClarification = e.target.checked;
                          void act(async () => {
                            await api(
                              base + "/cases/" + c.id + "/clarification",
                              { revision: c.revision, needsClarification },
                              "PATCH",
                            );
                            await refresh();
                          });
                        }}
                      />
                      Needs clarification
                    </label>
                  ) : (
                    <span
                      className={
                        "status " +
                        (label === "Failed"
                          ? "bad"
                          : flagged
                            ? "warning"
                            : label === "Not run"
                              ? "idle"
                              : "ok")
                      }
                    >
                      {label}
                    </span>
                  )}
                </div>
                {isOpen && (
                  <CaseSteps
                    key={c.revision}
                    path={base + "/cases/" + c.id}
                    review={
                      stage === "analysis" &&
                      !team &&
                      !viewer &&
                      !c.needsClarification &&
                      !c.sourceChanged &&
                      c.revision > 1
                    }
                    revision={c.revision}
                  />
                )}
              </div>
            );
          })}
          {!story.cases.length && (
            <p className="sub">
              No saved test cases for {story.id}.{" "}
              {stage === "analysis"
                ? "Choose Excel or CSV and ask the agent to generate test cases. Saved cases will appear here automatically."
                : "Start with a test case in Test Analysis."}
            </p>
          )}
        </div>
        {stage === "automation" && (
          <p className="sub">
            Coverage counts validated, committed tests for the current case
            version.
          </p>
        )}
      </section>
      <section className="storyChat">
        <div className="between">
          <div className="agentHead">
            <span className="flex">
              <span className="spark">
                <Icon name="spark" size={18} />
              </span>
              {names[stage]} agent
            </span>
            <ClearContext
              project={project}
              agent={stage}
              storyId={story.id}
              lastMessageId={messages.at(-1)?.id}
              busy={busy}
              pending={running || !!outstanding.length}
              act={act}
              onCleared={() => {
                sequence.current++;
                setMessages([]);
                setLoadError("");
                if (drafts.get(key) === draft) drafts.delete(key);
                setDraft("");
                requestAnimationFrame(() =>
                  composer.current?.focus({ preventScroll: true }),
                );
              }}
            />
          </div>
          <button
            className="smallIcon"
            aria-label="Collapse story"
            onClick={close}
          >
            <Icon name="close" />
          </button>
        </div>
        <div ref={box} className="exchange" aria-live="polite">
          {messages.length ? (
            messages.map((m) => (
              <Fragment key={m.id}>
                <div className={"bubble " + m.role}>
                  <small>
                    {m.role === "user"
                      ? "You"
                      : m.role === "assistant"
                        ? m.ai_configuration?.model?.startsWith("claude")
                          ? "Claude API"
                          : "Codex"
                        : "Status"}
                  </small>
                  <AIConfigurationBadge value={m.ai_configuration} />
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{
                      img: ({ alt }) => <span>{alt}</span>,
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
                {!!m.executions?.length && (
                  <BrowserResults
                    rows={m.executions}
                    rerun={
                      running || busy || outstanding.length
                        ? undefined
                        : (id) =>
                            void act(async () => {
                              await api(
                                base + "/stories/" + story.id + "/browser-runs",
                                {
                                  message: "/run",
                                  retryId: id,
                                  requestKey: crypto.randomUUID(),
                                },
                              );
                              await Promise.all([update(), refresh()]);
                            })
                    }
                    cancel={(id) =>
                      void act(async () => {
                        await api("/executions/" + id + "/cancel", {});
                        await update();
                      })
                    }
                  />
                )}
              </Fragment>
            ))
          ) : (
            <p>
              Ask about {story.id}. The agent receives this story from Flow, its
              saved test results and this stage’s recent messages.
            </p>
          )}
        </div>
        {outstanding.map((r) => (
          <div className="between" key={r.id}>
            <small role="status">Request {r.state}</small>
            <button
              className="link"
              disabled={busy || viewer}
              onClick={() =>
                void act(async () => {
                  await api("/runs/" + r.id + "/cancel", {});
                  await Promise.all([update(), refresh()]);
                })
              }
            >
              Cancel request
            </button>
          </div>
        ))}
        {!!messages.length &&
          !outstanding.length &&
          ["cancelled", "interrupted"].includes(
            runs.find((r) => r.agent === stage)?.state,
          ) && (
            <small>
              Last request {runs.find((r) => r.agent === stage).state}
            </small>
          )}
        {(error || loadError) && <div role="alert">{error || loadError}</div>}
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          {stage === "executor" && executionCommand(draft) && (
            <small>
              {can("execute")
                ? ""
                : "Ask the owner to enable browser execution. "}
              Runs eligible cases in isolated browsers. {ai} receives page
              observations and masked screenshots. Flow Dev setup can create
              temporary tasks and Wiki pages and remove owned fixtures after the
              run.
            </small>
          )}
          <div className="compose">
            <textarea
              ref={composer}
              rows={2}
              maxLength={8000}
              disabled={busy || viewer}
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                drafts.set(key, e.target.value);
              }}
              aria-label={"Ask " + names[stage] + " about " + story.id}
              placeholder={"Ask about " + story.id + "…"}
              onKeyDown={(e) => {
                if (
                  e.key === "Enter" &&
                  !e.nativeEvent.isComposing &&
                  !e.shiftKey
                ) {
                  e.preventDefault();
                  send();
                }
              }}
            />
            <button
              className="primary"
              aria-label="Send message"
              disabled={
                busy ||
                !draft.trim() ||
                !!outstanding.length ||
                (stage === "analysis" && !localDrafts)
              }
            >
              <Icon name="send" size={17} />
            </button>
          </div>
          <div className="between chatBottom">
            <select
              aria-label="AI provider"
              value={provider}
              onChange={(e) => setProvider(e.target.value)}
            >
              <option value="auto">
                {codex
                  ? team
                    ? "Auto / " + ai
                    : "Auto / Codex CLI"
                  : "Auto / offline"}
              </option>
              {ai === "Claude API" && (
                <option value="claude">Claude API</option>
              )}
              <option value="codex" disabled={!codex || ai === "Claude API"}>
                Codex CLI
              </option>
            </select>
            <small>
              {codex
                ? "Shift + Enter for a new line"
                : team
                  ? "Choose your AI account in Connections"
                  : "Connect Codex to receive replies"}
            </small>
          </div>
        </form>
      </section>
    </div>
  );
}
