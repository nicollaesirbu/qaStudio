# Architecture

## Current implementation: local pilot 0.6

[Team access](TEAM_ACCESS.md) supports Google Workspace on a dedicated loopback listener or the temporary invitation pilot. Google access uses an approved HTTPS origin and an eight-hour session digest stored in PostgreSQL. Restarting the API restores verified Google sessions on the next request and creates fresh personal worker sockets. Separate provider connections end at shutdown. Both entry points render the same React application. The separate listener validates Google identities or invitations, browser sessions and the requested workspace operation before dispatch to the existing Fastify routes with a short-lived internal identity. Requests cannot supply an owner cookie or choose their user. Project membership, role, operation grants and row ownership are checked on the server. Workers use a private Unix socket for each active personal session. Disconnected or unauthorized work cannot fall back to the owner. The owner manages durable per-project grants in `team_accounts`.

One Mac runs the web/API process, a separate general worker, web regression, mobile preparation and native execution services and a dedicated PostgreSQL 17 instance with pgvector. The browser is the application client; there is no per-tester desktop client. Interactive target-site login opens Chrome on the host Mac, which currently limits that feature to its local owner.

```mermaid
flowchart LR
    User[Owner in web browser] --> UI[React and TypeScript UI]
    UI --> API[Fastify API on loopback]
    API --> DB[(PostgreSQL and pgvector)]
    Worker[Node worker] --> DB
    Regression[Web regression service] --> DB
    Mobile[Mobile preparation service] --> DB
    Mobile --> Bridge[Bounded JM3 bridge]
    Bridge --> JM3[Existing JM3 orchestrator and device adapters]
    JM3 --> Builds[Unity / Android / Xcode signing / Remote publisher]
    Regression --> Git
    Regression --> PW
    Regression --> Codex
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

There is no message broker or vector database service separate from PostgreSQL. The queues are database rows. Advisory locks serialize claims within each queue. A single local worker runs bounded lanes for separate story conversations and explicitly isolated browser cases. Normal browser work is exclusive. Unsupported isolated prerequisites can complete without a browser. See [the workflow guide](STORY_WORKFLOW.md). A separate regression service serializes whole regression workflows while each web attempt may use one to four browser workers. The general worker remains available during regression. This is not yet a general resource scheduler or a device lease system.

## Browser execution lifecycle

The [adaptive story executor](TEST_EXECUTOR.md) uses `server/live-browser.ts` for the model contract and `server/browser-script.ts` for preflight, script compilation, locator diagnostics and ephemeral masked viewport inputs. The worker supplies the validated action parameters. Model text never enters the script source. `server/executor-world.ts` manages the isolated QA sessions and associates verified resource IDs with the aliases in the case. The Dev adapters in `server/flow-fixtures.ts` and `server/atlas-fixtures.ts` provision and reconcile the temporary resources. Cross-application operations are limited to the pinned Flow and Atlas Dev origins. The worker stores operational observations on the step and the cleanup inventory on the first result. The single-session automation adapter rejects executions that require those resources.

The following diagram describes reviewed plans.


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

The reviewed plan uses a validated allowlist. It preserves source step count, order and expected text. Actions support navigation, click, fill, select and checkbox state; assertions cover visibility, exact text/value, count, enabled state, checkbox state and URL. Navigation stays on the target origin. Review is still necessary to ensure the proposed assertions cover the complete business meaning.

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
    USERS ||--o{ REGRESSION_RUNS : requests
    REGRESSION_RUNS ||--o{ REGRESSION_ATTEMPTS : retains
    REGRESSION_RUNS ||--o{ REGRESSION_EVENTS : records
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

Codex chat runs with user configuration ignored, read-only sandboxing and shell, browser, app and delegation features disabled. The local worker owns browser access. It accepts a reviewed plan or an explicit story chat execution request. A story command binds eligible case revisions and the server-resolved target to an owner-scoped message and queued browser executions in one transaction. The worker reads the build in headless Chrome and signs in to Flow Dev with the dedicated local QA account before observing test steps. The adaptive worker validates each proposed action or bounded action sequence and compiles temporary scripts with fixed operations and argument indexes. It can reobserve the page after a failed preflight. The coverage review checks the original step against the actions, role operations, setup observations and proposed assertions in a separate model invocation. Browser assertions and captured evidence determine the verdict. Story messages hydrate progress and evidence from the associated execution records. The child environment excludes application/database secrets and API billing credentials. Chat has a three-minute deadline; browser execution has a ten-minute deadline. Worker interruption never automatically replays actions.

Browser authentication is separate from QA Studio authentication. Saved target-site sessions are private local files scoped to owner/project/origin. They are copied into fresh browser contexts, never sent to the model or served as evidence. The application does not provide its own encryption-at-rest layer. Retention, encrypted backups, a restricted database runtime role and stronger multi-user isolation are rollout requirements.

## Story overview and conversations

`src/StoryBoard.tsx` refreshes the selected project's rows every five seconds. `server/story-board.ts` joins the signed-in user's imported sources to their local cases. It selects one current execution verdict per case, falling back to a matching attempt, and aggregates validated commits by functional hash. The overview excludes steps and evidence files. Opening a case loads its steps on demand with a revision check. Clarification flags are local annotations and do not invalidate existing results.

`src/StoryDetails.tsx` opens one stage at a time. The API binds a story request to one owned source, records the user's message with the job and returns queued or running chat status to the board. The worker verifies the Flow source again before invoking Codex. It uses bounded local case summaries, stage observations and conversation history for that user, project, story and agent. Worker responses and connection blockers retain the same story ID. A null story ID preserves the separate general conversation for each agent.

## Retrieval: current behavior and target design

Current retrieval embeds imported issue content with `Xenova/multilingual-e5-small`. Searches reread the current user’s imported source candidates through Flow before updating vectors and ranking a small result set. Browser planning currently uses the chosen saved case and initial DOM, not an automatic RAG search. Chat receives recent conversation, explicitly selected/read Flow sources and, for Test Executor, bounded recent execution observations.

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

Migration should preserve run IDs and source/version semantics while replacing filesystem artifacts with managed storage and moving orchestration behind authenticated worker connections. Device leases, independent platform starts and approved Flow publication belong to this future layer. The local regression service already implements persisted five-minute monitoring.

## Test Automation extension (0.4)

`automation_repositories` stores per-user/project destination settings. `automation_jobs` snapshots the source execution, repository, recommendation, generated files, provenance, validation and Git references. `server/automation-contract.ts` verifies eligibility and evidence; `automation-generator.ts` and fixed templates preserve the approved plan; `automation-git.ts` manages isolated worktrees and branch operations; `automation-worker.ts` coordinates the lifecycle. `src/Automation.tsx` exposes review and explicit validation/commit/push controls. No Pull Request endpoint or automatic merge exists. See the [workflow and current adapter boundaries](TEST_AUTOMATION.md).

## Regression Runner extension (0.5)

`server/regression-routes.ts` enforces QA lead access and owner-scoped records. Configurations are stored per owner/project; each run snapshots its configuration and reviewed request. `regression-service.ts` claims jobs using a database advisory lock, rechecks authorization and keeps a one-second heartbeat. `regression-engine.ts` prepares an isolated Git worktree from pinned local refs, merges the requested source, checks the managed scaffold and TypeScript, and runs the fixed Playwright command. The structured reporter emits test discovery and individual results. PostgreSQL stores progressive results, full attempt history, counts, workflow state and analysis; private JSON reports live under `.local/regression/artifacts/<run-id>`.

```mermaid
sequenceDiagram
    actor Lead as QA lead
    participant API
    participant DB as PostgreSQL
    participant Runner as Regression service
    participant Git as Isolated Git worktree
    participant PW as Playwright
    participant AI as Codex CLI
    Lead->>API: Reviewed suite, target, build and rerun policy
    API->>DB: Queue immutable request
    Runner->>DB: Claim and authorize
    Runner->>Git: Pin base/source SHAs, create branch and merge
    Runner->>PW: Preflight browser and target
    loop Initial suite and configured Failed-only reruns
        Runner->>PW: Execute exact selected test identities
        PW-->>Runner: Discovery and per-test observations
        Runner->>DB: Persist results and every attempt
    end
    Note over Runner,DB: Separate timer checks persisted monitoring deadlines every 15 seconds; next deadline is 5 minutes after each check
    Runner->>AI: Analyze failed, recovered and blocked observations
    AI-->>Runner: Advisory analysis, no verdict changes
    Runner->>DB: Complete run with reconciled counts
    Lead->>API: Dashboard, report or explicit Failed-only rerun
```

Five-minute observations are distinct from worker liveness and UI refresh. Monitoring deadlines survive service restarts; stale active runs become Interrupted without action replay. A cancelled or incomplete workflow cannot receive a clean Passed verdict even if some test assertions passed. Failures retained from previous attempts remain visible after recovery. The UI is in `src/Regression.tsx`. See [the runner contract](REGRESSION_RUNNER.md) for adapter boundaries and operations.

## Mobile preparation extension (0.6)

`mobile_configs`, `mobile_jobs` and `mobile_events` retain owner/project configuration, immutable operation inputs, framework checkpoint IDs and sanitized observations. The dedicated `mobile-service.ts` has separate build/check lanes, permission rechecks, heartbeat/recovery and five-minute monitoring. The bridge emits a structured protocol over a separate pipe; raw build stdout/stderr is not a public API report. Repository-owned logs and receipts remain in the configured checkout.

`jm3-bridge.ts` imports the installed checkout's preparation APIs and retains their gates, leases and publication logic. It uses an observational checkpoint callback and per-platform progress, without replacing validation or build implementations. `mobile-devices.ts` reuses physical-device discovery and makes only scoped AltTester inventory/temporary scene queries. `mobile-runtime.ts` validates ignored runtime/WDA settings before exposing handoff commands. `RegressionWorkspace.tsx` switches between web execution and `MobileRegression.tsx` readiness views. No native test outcomes are fabricated from build readiness.

The native preparation switches the explicitly configured dedicated checkout's current branch; it does not reuse the web worktree adapter. The external framework is trusted executable code, not an OS sandbox. Existing signed credentials remain machine-local. See [the complete integration contract and limits](MOBILE_UNITY.md).


## Native execution and evidence (0.7)

`NativeRuns.tsx` selects a ready platform from a persisted preparation, a physical device identifier and a bounded automatic rerun budget. A reviewed FreshRun reset is mandatory. Owner/lead routes atomically persist `native_runs` and the initial `native_attempts` row; they snapshot the candidate SHA, build token, preparation ID and configuration. A ready Android release can launch while iOS is still being prepared, and vice versa.

```mermaid
flowchart LR
  UI[Native regression UI] --> API[Lead and owner authorization]
  API --> DB[(Native runs / attempts / events)]
  DB --> Worker[Native service: Android and iOS lanes]
  Worker --> Bridge[Structured child process bridge]
  Bridge --> Prepared[JM3 prepared runner validation and leases]
  Prepared --> Device[FreshRun / selected physical device]
  Device --> Report[Unique attempt directory: discovery + TRX + summary]
  Report --> Import[Identity reconciliation / confined evidence copy]
  Import --> DB
  Import --> Evidence[Private local evidence]
  DB --> UI
  Evidence --> API
```

`native-bridge.ts` retains `runPreparedRegression` validation and leases, overriding only its invocation factory to bind a unique run name, selected device and server-derived fixture filter. The original factory still prepares pinned binaries, configuration and FreshRun options. No caller-supplied shell commands or result paths are accepted by HTTP routes. Native internal retries are disabled: application attempt rows own retries.

The parser is the installed framework's strict NUnit TRX reader. Summary identity, discovery inventory, process/test exits and retry selection must reconcile. Results are stored before evidence copy so media/storage failure cannot erase observed Failed tests. Every attempt remains immutable after completion. Aggregate results retain history and distinguish recovered tests; an incomplete retry cannot turn an earlier failure into Passed. Infrastructure problems yield Blocked even if a partial TRX contains passing cases.

Explicit TRX/Allure references and known runner logs are imported from the unique attempt directory into private UUID-named storage. Manifest-based owner/lead downloads never serve arbitrary paths or Allure HTML. Five-minute persisted observations, heartbeat checks and no-replay crash recovery are independent of UI refresh. See [Native execution](NATIVE_REGRESSION.md) for operational boundaries.


## Native AI failure analysis (0.8)

`native_analyses` is a separate durable queue and history; it never owns or updates test verdicts. Final execution transactions enqueue analysis only after the retry budget is exhausted or a native failure ends the workflow. Recovered failures remain eligible; clean passing runs do not enqueue AI work. Manual analysis uses the same queue through owner/lead-protected routes.

Each row freezes the run/build identity, ordered attempts, results and evidence manifest, plus its last attempt ordinal. A partial unique index allows only one queued/running analysis per run. The native service has a separate globally serialized analysis lane, so AI latency does not occupy Android/iOS device lanes. It checks access before context preparation, before Codex and before publication, with heartbeat revocation checks in between. Reruns supersede queued/running analysis in the same transaction; final AI persistence locks the run and rechecks the revision. Old completed analysis remains explicitly versioned history.

`native-analysis-input.ts` builds a bounded, redacted context from copied evidence only, not repository files. Validated PNG/JPEG files are staged in private UUID directories and passed via the installed CLI's `--image` interface. The existing tool-disabled, read-only Codex process returns only its final answer and numeric usage. Strict JSON validation requires one finding per included test and valid, related source references; model-generated paths/URLs are never used as evidence destinations. Video, missing/unsupported files and context omissions are disclosed.

The UI shows hypotheses, confidence, next checks, source links, coverage and analysis history separately from execution state/verdict. Cancellation, unavailable CLI, invalid output and stale worker recovery do not change regression counts. See [the analysis contract](NATIVE_FAILURE_ANALYSIS.md) for limits and verification.
