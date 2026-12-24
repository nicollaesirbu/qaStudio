import { useAccess } from "./workspace";
import {
  lazy,
  Suspense,
  useEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Icon, type IconName } from "./Icons";
import { api, names, type Agent } from "./workspace";
const StoryWorkflow = lazy(async () => ({
  default: (await import("./StoryWorkflow")).StoryWorkflow,
}));
import { StoryDetails } from "./StoryDetails";

export type Stage = Exclude<Agent, "regression">;
export type CaseInfo = {
  id: string;
  title: string;
  revision: number;
  needsClarification: boolean;
  verdict: "Passed" | "Failed" | "Blocked" | null;
  build: string | null;
  environment: string | null;
  automated: boolean;
  automationState: string | null;
  executionState: string | null;
  executionId?: string | null;
  browserEvidence?: boolean;
  sourceChanged?: boolean;
};
export type Story = {
  id: string;
  title: string;
  updatedAt: string;
  cases: CaseInfo[];
  active: { agent: Stage; state: "queued" | "running" }[];
};
export type Props = {
  drafts: Map<string, string>;
  project: string;
  user: string;
  userId: string;
  codex: boolean;
  provider: string;
  setProvider: (p: string) => void;
  openAgent: (a: Agent) => void;
  newCase: (id: string) => void;
};
const filters = ["All stories", "Needs attention", "In progress", "Complete"];
function metrics(cases: CaseInfo[]) {
  const p = cases.filter((c) => c.verdict === "Passed").length,
    f = cases.filter((c) => c.verdict === "Failed").length,
    b = cases.filter((c) => c.verdict === "Blocked").length;
  const total = cases.length,
    clarify = cases.filter((c) => c.needsClarification).length,
    covered = cases.filter((c) => c.automated).length;
  return {
    p,
    f,
    b,
    total,
    clarify,
    covered,
    executed: p + f + b,
    percent: total ? Math.round((100 * covered) / total) : 0,
    issues: f + b + clarify,
    category:
      f + b + clarify ? 1 : total && p === total && covered === total ? 3 : 2,
  };
}
type Row = Story & ReturnType<typeof metrics>;
function Summary({ list }: { list: Row[] }) {
  const m = metrics(list.flatMap((r) => r.cases));
  const attention = list.filter((r) => r.issues).length;
  const stats: [IconName, string, React.ReactNode, string][] = [
    [
      "layers",
      "User stories",
      list.length,
      list.filter((r) => r.category === 3).length + " complete",
    ],
    [
      "exec",
      "Cases with a verdict",
      <>
        {m.executed} <em>/ {m.total}</em>
      </>,
      m.p + " passed",
    ],
    [
      "alert",
      "Needs attention",
      <>
        {attention} <em>{attention === 1 ? "story" : "stories"}</em>
      </>,
      m.f || m.b
        ? m.f + " failed · " + m.b + " blocked"
        : m.clarify
          ? m.clarify + " awaiting clarification"
          : "No issues flagged",
    ],
    [
      "auto",
      "Automation coverage",
      m.total ? m.percent + "%" : "—",
      m.covered + " of " + m.total + " tests",
    ],
  ];
  return (
    <section className="summary" aria-label="Project summary">
      {stats.map(([icon, label, value, sub], i) => (
        <div className="stat" key={label}>
          <div className="flex">
            <Icon name={icon} size={18} />
            {label}
          </div>
          <strong>{value}</strong>
          <span className={i === 2 ? "warn" : ""}>{sub}</span>
        </div>
      ))}
      <svg
        className="topo"
        viewBox="0 0 420 235"
        fill="none"
        stroke="currentColor"
        aria-hidden="true"
      >
        {Array.from({ length: 32 }, (_, i) => (
          <path
            key={i}
            d={`M${10 + i * 10} 265 C${30 + i * 10} ${140 + i * 3} ${195 + i * 6} ${200 - i * 3} ${250 + i * 6} ${115 - i * 2} S${270 + i * 7} ${14 - i * 2} 465 ${-55 + i * 5}`}
          />
        ))}
      </svg>
    </section>
  );
}
function Counter({
  count,
  label,
  color,
}: {
  count: number;
  label: string;
  color: string;
}) {
  return (
    <span>
      <i className={"dot " + (count ? color : "")} />
      <b className={count ? color : "zero"}>{count}</b>
      {label}
    </span>
  );
}
function StoryCard({
  r,
  user,
  stage,
  choose,
}: {
  r: Row;
  user: string;
  stage?: Stage;
  choose: (s?: Stage) => void;
}) {
  const attr = (s?: Stage) => ({
    "aria-expanded": s ? stage === s : !!stage,
    "aria-label": r.id + " " + (s ? names[s] : "details"),
    "aria-controls": stage ? "details-" + r.id : undefined,
    onClick: () => choose(s),
  });
  const segments = [r.p, r.f, r.b, r.total - r.executed];
  return (
    <>
      <button className="cell story" {...attr()}>
        <span className="key">
          <Icon name="story" size={14} />
          {r.id}
          <Icon name={stage ? "down" : "right"} size={13} />
        </span>
        <span className="storyName">{r.title}</span>
        {r.active.map((run, i) => (
          <span className="activeRequest" key={i}>
            <Icon name="spark" size={13} />
            {names[run.agent]} chat · {run.state}
          </span>
        ))}
        <span className="by">
          <span className="avatar">
            {user
              .split(" ")
              .map((n) => n[0])
              .slice(0, 2)
              .join("")}
          </span>
          {user} ·{" "}
          {new Date(r.updatedAt).toLocaleDateString("en-GB", {
            day: "numeric",
            month: "short",
          })}
        </span>
      </button>
      <button className="cell analysis" {...attr("analysis")}>
        <span className="mobileLabel">Test Analysis</span>
        <span className="measure">
          <b className="num">{r.total}</b>Total tests
        </span>
        {r.clarify ? (
          <span className="status warning">
            <Icon name="query" size={14} />
            {r.clarify} need{r.clarify === 1 ? "s" : ""} clarification
          </span>
        ) : r.total ? (
          <span className="status ok">
            <Icon name="done" size={14} />
            All clear
          </span>
        ) : (
          <span className="status idle">Not started</span>
        )}
      </button>
      <button className="cell exec" {...attr("executor")}>
        <span className="mobileLabel">Test Executor</span>
        <span className="measure">
          <b className="num">{r.executed}</b>Executed
        </span>
        <span className="meter">
          {segments.map(
            (n, i) =>
              n > 0 && (
                <i
                  key={i}
                  className={["", "red", "amber", "gray"][i]}
                  style={{ flex: n }}
                />
              ),
          )}
        </span>
        <span className="results">
          <Counter count={r.p} label="Passed" color="pass" />
          <Counter count={r.f} label="Failed" color="red" />
          <Counter count={r.b} label="Blocked" color="amber" />
        </span>
      </button>
      <button className="cell auto" {...attr("automation")}>
        <span className="mobileLabel">Test Automation</span>
        <span
          className="ring"
          style={{ "--p": r.percent + "%" } as CSSProperties}
          data-p={r.total ? r.percent + "%" : "—"}
        />
        <span className="ratio">
          <b>
            {r.covered}
            <em> / {r.total}</em>
          </b>
          <small>Coverage</small>
        </span>
      </button>
    </>
  );
}
export function StoryBoard(props: Props) {
  const { viewer } = useAccess();
  const { project } = props,
    [list, setList] = useState<Row[]>([]),
    [loaded, setLoaded] = useState(false),
    [error, setError] = useState(""),
    [search, setSearch] = useState(""),
    [filter, setFilter] = useState(0),
    [sort, setSort] = useState("recent"),
    [open, setOpen] = useState<{ id: string; stage: Stage }>(),
    [workflow, setWorkflow] = useState(false),
    [adding, setAdding] = useState(false),
    [key, setKey] = useState(""),
    [saving, setSaving] = useState(false);
  const sequence = useRef(0),
    searchInput = useRef<HTMLInputElement>(null);
  const url = "/projects/" + project;
  async function load() {
    const id = ++sequence.current;
    try {
      const stories: Story[] = await api(url + "/stories");
      if (id === sequence.current) {
        setList(stories.map((s) => ({ ...s, ...metrics(s.cases) })));
        setLoaded(true);
        setError("");
      }
    } catch (e: any) {
      if (id === sequence.current) setError(e.message);
    }
  }
  useEffect(() => {
    void load();
    const t = setInterval(load, 5000);
    const focusSearch = (e: KeyboardEvent) => {
      if (
        e.key === "/" &&
        !["INPUT", "TEXTAREA", "SELECT"].includes(
          (e.target as HTMLElement).tagName,
        )
      ) {
        e.preventDefault();
        searchInput.current?.focus();
      }
    };
    window.addEventListener("keydown", focusSearch);
    return () => {
      clearInterval(t);
      sequence.current++;
      window.removeEventListener("keydown", focusSearch);
    };
  }, [project]);
  const matched = list.filter((r) =>
    (r.id + " " + r.title).toLowerCase().includes(search.trim().toLowerCase()),
  );
  const shown = matched.filter((r) => !filter || r.category === filter);
  if (sort === "attention") shown.sort((a, b) => b.issues - a.issues);
  if (sort === "coverage") shown.sort((a, b) => a.percent - b.percent);
  if (sort === "name") shown.sort((a, b) => a.title.localeCompare(b.title));
  const [importError, setImportError] = useState("");
  return (
    <main className="stories">
      <div className="heading">
        <div>
          <h1>User stories</h1>
          <p className="sub">
            Track testing progress across{" "}
            {project === "FL" ? "Intra-Hub" : project}.
          </p>
        </div>
        <div className="actions workflowActions">
          {project === "FL" && !viewer && (
            <button
              className="btn"
              aria-expanded={workflow}
              onClick={() => {
                setWorkflow(!workflow);
                setAdding(false);
                setOpen(undefined);
              }}
            >
              <Icon name="layers" />
              Test workflow
            </button>
          )}
          <button
            className="btn primary"
            aria-expanded={adding}
            disabled={viewer}
            onClick={() => {
              setWorkflow(false);
              setAdding(!adding);
              setImportError("");
            }}
          >
            <Icon name={adding ? "close" : "plus"} />
            {adding ? "Close" : "Add story"}
          </button>
        </div>
      </div>
      {workflow && (
        <Suspense fallback={<p role="status">Opening workflow…</p>}>
          <StoryWorkflow
            key={JSON.stringify([props.userId, project])}
            user={props.userId}
            stories={list}
            project={project}
            refresh={load}
            openAgent={props.openAgent}
            inspect={(id, stage) => {
              setSearch("");
              setFilter(0);
              setOpen({ id, stage });
            }}
            close={() => setWorkflow(false)}
          />
        </Suspense>
      )}
      {adding && (
        <form
          className="importStory"
          onSubmit={async (e) => {
            e.preventDefault();
            setSaving(true);
            setImportError("");
            try {
              const story = await api(url + "/sources", { key: key.trim() });
              setKey("");
              setAdding(false);
              setSearch("");
              setFilter(0);
              setSort("recent");
              setOpen({ id: story.id, stage: "analysis" });
              await load();
            } catch (e: any) {
              setImportError(e.message);
            } finally {
              setSaving(false);
            }
          }}
        >
          <label>
            Flow issue key
            <input
              autoFocus
              required
              placeholder={project + "-123"}
              value={key}
              onChange={(e) => setKey(e.target.value.toUpperCase())}
            />
          </label>
          <button className="btn primary" disabled={saving}>
            {saving ? "Importing…" : "Import from Flow"}
          </button>
          {importError && <div role="alert">{importError}</div>}
        </form>
      )}
      {error && <div role="alert">{error}</div>}
      {!loaded ? (
        !error && <p>Loading user stories…</p>
      ) : (
        <>
          <Summary list={list} />
          <div className="toolbar">
            <div className="tabs">
              {filters.map((s, i) => (
                <button
                  key={s}
                  className={filter === i ? "active" : ""}
                  aria-pressed={filter === i}
                  onClick={() => setFilter(i)}
                >
                  {s}
                  <span className="n">
                    {i
                      ? matched.filter((r) => r.category === i).length
                      : matched.length}
                  </span>
                </button>
              ))}
            </div>
            <div className="actions">
              <label className="search">
                <Icon name="search" size={16} />
                <input
                  ref={searchInput}
                  aria-label="Search stories"
                  type="search"
                  placeholder="Search stories"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <kbd>/</kbd>
              </label>
              <label className="btn sort">
                <Icon name="sort" size={16} />
                {
                  (
                    {
                      recent: "Sort",
                      coverage: "Coverage",
                      attention: "Issues first",
                      name: "A–Z",
                    } as Record<string, string>
                  )[sort]
                }
                <Icon name="down" size={13} />
                <select
                  aria-label="Sort stories"
                  value={sort}
                  onChange={(e) => setSort(e.target.value)}
                >
                  <option value="recent">Recent activity</option>
                  <option value="attention">Most issues first</option>
                  <option value="coverage">Lowest coverage first</option>
                  <option value="name">Title A–Z</option>
                </select>
              </label>
            </div>
          </div>
          <div className="board">
            <div className="columns grid">
              {(["story", "analysis", "exec", "auto"] as const).map(
                (name, i) => (
                  <div key={name}>
                    <Icon name={name} />
                    {
                      [
                        "User Story ID",
                        "Test Analysis",
                        "Test Executor",
                        "Test Automation",
                      ][i]
                    }
                  </div>
                ),
              )}
            </div>
            {shown.map((r) => {
              const stage = open?.id === r.id ? open.stage : undefined;
              const choose = (s?: Stage) =>
                setOpen(
                  stage && (!s || stage === s)
                    ? undefined
                    : {
                        id: r.id,
                        stage: s || r.active[0]?.agent || "analysis",
                      },
                );
              return (
                <article
                  key={r.id}
                  onKeyDown={(e) => {
                    if (
                      stage &&
                      e.key === "Escape" &&
                      !e.nativeEvent.isComposing
                    ) {
                      e.currentTarget
                        .querySelector<HTMLButtonElement>(".cell.story")
                        ?.focus({ preventScroll: true });
                      setOpen(undefined);
                    }
                  }}
                  className={"grid storyRow" + (stage ? " expanded" : "")}
                >
                  <StoryCard
                    r={r}
                    user={props.user}
                    stage={stage}
                    choose={choose}
                  />
                  {stage && (
                    <StoryDetails
                      key={stage}
                      {...props}
                      story={r}
                      stage={stage}
                      refresh={load}
                      close={() => setOpen(undefined)}
                    />
                  )}
                </article>
              );
            })}
            {!shown.length && (
              <div className="noRows">
                {list.length ? (
                  <>
                    <p>No matching stories.</p>
                    <button
                      className="link"
                      onClick={() => {
                        setFilter(0);
                        setSearch("");
                      }}
                    >
                      Clear filters
                    </button>
                  </>
                ) : (
                  <>
                    <Icon name="story" size={26} />
                    <h2>Track your first user story</h2>
                    <p>
                      Use Add story to import a Flow issue and start Test
                      Analysis.
                    </p>
                  </>
                )}
              </div>
            )}
          </div>
          {!!shown.length && (
            <div className="between listFoot">
              <span>
                Showing {shown.length} of {list.length} stories
              </span>
              <div className="legend">
                {["Passed", "Failed", "Blocked", "Not run"].map((n, i) => (
                  <span key={n}>
                    <i className={"dot " + ["pass", "red", "amber", ""][i]} />
                    {n}
                  </span>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </main>
  );
}
