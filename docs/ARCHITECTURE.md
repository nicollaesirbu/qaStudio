# Architecture

## Current implementation: local pilot 0.4

One Mac runs the web/API process, a separate worker process and a dedicated PostgreSQL 17 instance with pgvector. The browser is the application client; there is no per-tester desktop client. Interactive target-site login opens Chrome on the host Mac, which currently limits that feature to its local owner.

```mermaid
flowchart LR
    User[Owner in web browser] --> UI[React and TypeScript UI]
    UI --> API[Fastify API on loopback]
    API --> DB[(PostgreSQL and pgvector)]
    Worker[Node worker] --> DB
    API --> Flow[Official Flow CLI - verified personal reads]
    Worker --> Flow
    Worker --> Codex[Owner Codex CLI - ephemeral JSON turns]
    API --> Embed[Local multilingual embedding model]
    Embed --> DB
    Worker --> PW[Playwright - isolated Chrome contexts]
    Worker --> Git[Managed Git worktrees and generated Playwright tests]
    API --> Login[Interactive Chrome sign-in]
    Login --> Auth[Private local browser session files]
    Auth --> PW
    PW --> Target[Test application]
    PW --> Evidence[Private screenshots and DOM evidence]
    API --> Evidence
    API --> UI
```

### Component map

| Component              | Responsibility                                                                                      | Entry points                                                   |
| ---------------------- | --------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Web UI                 | Agent conversations, case drafts, connection state, browser plan review and reports                 | `src/main.tsx`, `src/Executor.tsx`                             |
| API                    | Authentication, request-origin checks, membership/role checks, request validation and persistence   | `server/app.ts`, `server/execution-routes.ts`                  |
| Worker                 | Claim queued work, recheck authorization, invoke the relevant adapter and persist results           | `server/worker.ts`, `server/execution-worker.ts`               |
| Codex adapter          | Check the owner's login; run bounded ephemeral JSON turns; expose final responses and numeric usage | `server/codex.ts`                                              |
| Browser adapter        | Validate operations, execute actions/assertions, capture evidence and close the browser             | `server/execution-plan.ts`, `server/browser-executor.ts`       |
| Browser authentication | Project/origin-scoped saved state with a 12-hour reuse window                                       | `server/browser-auth.ts`                                       |
| Flow adapter           | Verify the configured personal identity and read source issues                                      | `server/flow.ts`                                               |
| Retrieval              | Generate local 384-dimensional embeddings and search pgvector                                       | `server/embedding.ts`, source/search routes in `server/app.ts` |
| Persistence/bootstrap  | Schema, database access, migrations and local processes                                             | `server/schema.sql`, `server/db.ts`, `scripts/`                |

There is no message broker or vector database service separate from PostgreSQL. The queues are database rows. Advisory locks serialize claims within each queue; a single local worker services browser jobs and chat jobs. This is not yet a general resource scheduler.

## Browser execution lifecycle

```mermaid
sequenceDiagram
    actor Tester
    participant API
    participant DB as PostgreSQL
    participant Worker
    participant Browser as Isolated browser
    participant Codex
    Tester->>API: Select case revision, target, environment and build
    API->>DB: Save immutable case snapshot; queue planning
    Worker->>DB: Claim job and recheck access
    Worker->>Browser: Open target; collect bounded initial DOM
    Browser-->>Worker: DOM inventory
    Worker->>Codex: Source steps plus DOM and allowed plan schema
    Codex-->>Worker: Proposed actions, assertions and dependencies
    Worker->>DB: Save validated plan as ready for review
    Tester->>API: Review and approve plan
    API->>DB: Check functional version; queue execution
    Worker->>Browser: Run source steps in order
    loop Each source step
        Browser-->>Worker: Action/assertion results and evidence
        Worker->>DB: Persist partial step results
    end
    Worker->>DB: Save verdict and attempt for source functional hash
    Tester->>API: Read report and evidence
    API-->>Tester: Authorized results and files
```

Planning uses `queued_plan → planning → ready`; execution uses `ready → queued → running → completed`. Cancellation, invalid prerequisites and stale workers lead to `cancelled`, `blocked` or `interrupted` states. Workflow state and test verdict are separate: a completed workflow can have a Failed or Blocked verdict. Interrupted workflows retain previously observed failures.

The browser plan is a validated allowlist, not generated executable JavaScript. It preserves source step count, order and expected text. Actions support navigation, click, fill, select and checkbox state; assertions cover visibility, exact text/value, count, enabled state, checkbox state and URL. Navigation stays on the target origin. Review is still necessary to ensure the proposed assertions cover the complete business meaning.

Unresolved steps remain Blocked. A non-passing prerequisite blocks its dependents, while independent steps can continue. Assertions are checked by Playwright; the model does not decide a step passed merely by describing it. There are no automatic retries, hidden locator repairs or silent expectation changes.

## Persistence and provenance

```mermaid
erDiagram
    USERS ||--o{ MEMBERSHIPS : has
    USERS ||--o{ SESSIONS : authenticates
    USERS ||--o{ MESSAGES : owns
    USERS ||--o{ RUNS : requests
    RUNS ||--o{ EVENTS : records
    RUNS ||--o{ APPROVALS : may_require
    USERS ||--o{ SOURCES : imports
    USERS ||--o{ CASES : owns
    CASES ||--o{ ATTEMPTS : verifies
    CASES ||--o{ BROWSER_EXECUTIONS : snapshots
```

- Sources are keyed by user, project and source ID, with imported revision and optional embedding.
- Cases contain ordered action/data/expected triples, an editable revision and a functional fingerprint. Current case editing updates the case row; it is not a complete historical case-version catalog. Execution snapshots preserve the version actually used.
- Browser executions contain the case snapshot, imported source revision, target, build, environment, reviewed plan, timestamps, partial results and final verdict.
- Completed attempts refer to the case's functional fingerprint. Eligibility requires a matching Passed attempt; a newer in-progress or non-passing browser execution can prevent eligibility.
- Evidence lives under `.local/evidence/<execution-id>`. Authorized API routes serve only files referenced by that execution's recorded results. Evidence is not exposed as a static directory.
- Screenshots mask inputs/textareas and explicitly marked sensitive elements. DOM inventories omit input values. Raw cookies, storage state, raw CLI errors and private model reasoning are not report fields.
- Approvals and audit schema exist, but the full version-bound publication workflow is not implemented. Browser plan approval is recorded as an audit event.

## Trust boundaries and controls

The API validates session, origin and project membership before protected operations. Regression requests additionally require a lead role. Owner-scoped records are not shared just because users belong to the same project. The worker rechecks active membership before and during execution.

Codex chat runs with user configuration ignored, read-only sandboxing and shell, browser, app and delegation features disabled. Browser actions are performed by the explicit Playwright adapter after review. The child environment excludes application/database secrets and API billing credentials. Chat has a three-minute deadline; browser execution has a ten-minute deadline. Worker interruption never automatically replays actions.

Browser authentication is separate from QA Studio authentication. Saved target-site sessions are private local files scoped to owner/project/origin. They are copied into fresh browser contexts, never sent to the model or served as evidence. The application does not provide its own encryption-at-rest layer. Retention, encrypted backups, a restricted database runtime role and stronger multi-user isolation are rollout requirements.

## Retrieval: current behavior and target design

Current retrieval embeds imported issue content with `Xenova/multilingual-e5-small`. Searches reread the owner's imported source candidates through Flow before updating vectors and ranking a small result set. Browser planning currently uses the chosen saved case and initial DOM, not an automatic RAG search. Chat receives recent conversation, explicitly selected/read Flow sources and, for Test Executor, bounded recent execution observations.

For thousands of cases, use a durable incremental synchronization cursor or supported change feed, structured filters before semantic ranking, exact retrieval by ID/revision and a rebuildable vector index. Authorization must be enforced before context reaches a model. Store index revision and content revision separately; invalidated vectors must not make stale case text appear authoritative. Benchmark relevance, permission isolation, revision freshness and latency before choosing additional infrastructure. These capabilities are planned, not implemented.

## Target hybrid architecture

```mermaid
flowchart TB
    Team[QA team browser clients] --> Control[Shared HTTPS control plane]
    Control --> Identity[Google identity and project permissions]
    Control --> Data[(PostgreSQL, case versions and pgvector)]
    Control --> Providers[Per-user or approved team AI adapters]
    Control --> FlowTM[Flow Test Management and approved reports]
    Control --> Jobs[Durable jobs and resource leases]
    Jobs --> Web[Browser worker pool]
    Jobs --> Mac[Mac build and iOS worker]
    Jobs --> Android[Android and AltTester worker]
    Web --> Artifacts[Private artifact storage]
    Mac --> Artifacts
    Android --> Artifacts
    Control --> Artifacts
```

The target control plane owns policy, identity, provenance and durable workflow state. Workers advertise capabilities, acquire leases for devices/build resources and return immutable observations. Artifacts remain private with lifecycle policies. Provider access must be supported for the selected deployment model; sharing the local owner's subscription is not the team architecture.

Migration should preserve run IDs and source/version semantics while replacing filesystem artifacts with managed storage and moving orchestration behind authenticated worker connections. Device leases, independent platform starts, five-minute regression monitoring and approved Flow publication belong to this future layer.

## Test Automation extension (0.4)

`automation_repositories` stores per-user/project destination settings. `automation_jobs` snapshots the source execution, repository, recommendation, generated files, provenance, validation and Git references. `server/automation-contract.ts` verifies eligibility and evidence; `automation-generator.ts` and fixed templates preserve the approved plan; `automation-git.ts` manages isolated worktrees and branch operations; `automation-worker.ts` coordinates the lifecycle. `src/Automation.tsx` exposes review and explicit validation/commit/push controls. No Pull Request endpoint or automatic merge exists. See the [workflow and current adapter boundaries](TEST_AUTOMATION.md).
