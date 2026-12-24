# QA Studio

An English-language local QA workspace using the approved pale green design. The workspace opens on an expandable overview of imported stories with a separate conversation for each testing stage. The full four-agent MVP remains in development.

The release number appears above **QA Studio** in the navigation and in the workspace footer. The UI, `/api/config` and the Codex client read the version from `package.json`. See [release and verification steps](docs/LOCAL_DEVELOPMENT.md#application-version).

## Documentation

- [Product plan and agreed policies](docs/PRODUCT_PLAN.md)
- [Current and target architecture, diagrams and data flow](docs/ARCHITECTURE.md)
- [Delivery roadmap and acceptance gates](docs/ROADMAP.md)
- [Test Automation: configuration, validation and branches](docs/TEST_AUTOMATION.md)
- [Regression Runner: branch preparation, monitoring and reruns](docs/REGRESSION_RUNNER.md)
- [Mobile/Unity: JM3 builds, devices and AltTester](docs/MOBILE_UNITY.md)
- [Native execution, evidence and Failed reruns](docs/NATIVE_REGRESSION.md)
- [Native AI failure analysis](docs/NATIVE_FAILURE_ANALYSIS.md)
- [Local setup, configuration and operations](docs/LOCAL_DEVELOPMENT.md)

The main workspace is local to the owner. [Temporary team access](docs/TEAM_ACCESS.md) provides isolated agent chats through an email-protected Cloudflare Quick Tunnel. Open **Settings → Team access** to invite testers. Sharing is off by default.

## Run on this Mac

Open http://127.0.0.1:4310 and use the key in `.local/access-key.txt`. The key stays outside Git and logs.

Run `npm ci`, `npm run db:migrate`, `npm run build`, then `npm run local` from this directory. The launcher starts the dedicated PostgreSQL cluster on loopback port 55432 and the API, general worker, web regression service mobile preparation service and native execution service as separate processes. Logs and PID files are in `.local/`. Services survive closing the browser but do not automatically restart after reboot.

For a fresh installation, install PostgreSQL 17 and pgvector for that version, then run `npm run setup` before migration. On this Mac pgvector was compiled for PostgreSQL 17 because its Homebrew package targeted other versions. The dedicated database uses password authentication.

For development, stop the current API, set APP_ORIGIN to http://127.0.0.1:5173, run `npm run dev` and start `npm run worker`, `npm run regression-worker` `npm run mobile-worker` and `npm run native-worker` separately. Restore APP_ORIGIN to port 4310 for the built application.

## User stories

Choose a project and use **Add story** to import an issue from Flow. Each row shows your saved work in that project. Search by ID or title, filter by progress or sort by activity, issues, coverage or title. The summary always describes the whole project.

- Click a story ID to expand its active chat or start with Test Analysis. Click a stage to focus its own chat. Click again or press Escape to collapse. Unsent drafts stay in memory across stories, projects and stages until refresh or sign-out.
- The expanded story fills the window with independently scrollable cases and messages. On narrow screens, chat appears above the cases.
- **Clear Context** starts a fresh conversation for the current agent and story, or just the current general agent chat. It archives the previous messages, clears the unsent draft and detaches any general chat source. The next prompt omits the archived conversation. Story requirements, case format, saved cases, results, evidence and request history remain available. Finish or cancel active requests and chat test runs before clearing.
- Click a case title to inspect saved steps, data and expected results. **Needs clarification** is a manual local flag per case. **New draft** opens the case editor with the story selected.
- Test Executor counts the latest recorded outcome for each case with matching functional steps. Its details start with failed and blocked cases when present. Automation coverage counts cases with a passing validation and a saved commit for those steps.
- **Needs attention** includes stories with failed, blocked or flagged cases. **Complete** requires at least one case, all passed, all covered and no outstanding flags. Other stories appear under **In progress**.
- Enter sends a message and Shift+Enter adds a line. In a story’s Test Executor chat, `Execute the tests` immediately starts a headless run. Ordinary messages remain advisory. Validation and Git operations require explicit actions. QA leads can open **Regression Runner** under the project selector.

## Implemented

- React/TypeScript UI for four agents, project navigation, connections and source/case management.
- Expiring local owner sessions, Google token-verification route, origin checks and server-side project roles.
- PostgreSQL persistence for messages, requests, events, source documents, case revisions and execution/approval schema.
- Transactional job creation with idempotency keys. A separate worker checks access again and records connection blockers.
- Personal Flow issue reads through the official CLI, verifying the owner identity before every read. Other users cannot inherit this connection.
- Local multilingual 384-dimensional embeddings and pgvector retrieval. Every indexed candidate is reread from Flow before search results are shown.
- Structured local case drafts, functional fingerprints and optimistic revision updates.
- Domain rules for verdict aggregation and automation eligibility.

## Configure Google

1. Create a dedicated Web OAuth client in a team-controlled Google Cloud project.
2. Register the exact JavaScript origin http://127.0.0.1:4310 for this local build.
3. Configure the consent screen and permitted test users.
4. Set the public Client ID as GOOGLE_CLIENT_ID in `.env`. The Google Identity Services button does not require a client secret.
5. Invite each account using `npx tsx scripts/invite.ts colleague@example.com FL tester` or the explicit project/role required.
6. Restart the API and verify sign-in. The server binds the verified Google subject to the invitation.

Google identifies the user. Flow and AI require separately authorized connections. Team access also requires an approved HTTPS deployment. The current server binds only to loopback.

Reference https://developers.google.com/identity/gsi/web/guides/verify-google-id-token

## Remaining integrations

| Capability            | Current state                                              | Required next step                                                 |
| --------------------- | ---------------------------------------------------------- | ------------------------------------------------------------------ |
| AI chat               | Local Codex and temporary tester Codex or Claude API chats  | Project-aware team access and spending controls |
| Flow Test Management  | Local drafts only                                          | Supported contract for cases, ordered steps, versions and writes   |
| Test Executor         | Reviewed browser plans and step evidence                   | Flow Test Management sync, advanced browser flows and AltTester    |
| Test Automation       | Passed-evidence compiler, validation and separate branches | Native repository adapters and maintenance policies                |
| Regression Runner     | Managed web and prepared native runs, evidence and reruns  | Approved Flow reporting and broader native adapters                |
| Approvals and reports | Schema prepared                                            | Version-bound approval service, Flow publication and readback      |
| Team deployment       | Temporary chat pilot                                                | Google client, invitations, personal connections and HTTPS         |
| RAG at scale          | Small catalog implementation                               | Incremental sync and the retrieval benchmark at thousands of cases |
| Operations            | Local launcher                                             | Resource leases, recovery, backups, retention and launchd          |

A blocked chat request is a connection status, not an AI answer. Browser execution records separate workflow states and evidence-backed test verdicts, including Blocked. This build executes reviewed browser cases and merges selected local revisions into isolated regression branches; it does not merge into source branches or publish reports. Codex chat uses the signed-in local ChatGPT account and its configured allowance or credits.

## Verification

Every QA Studio implementation requires automated unit tests and automated E2E tests that verify the affected workflow from the user's perspective. Follow the [testing requirements](AGENTS.md) and report both results separately.

Run `npm run build`, `npm test`, `npm run test:e2e` and `npm audit --omit=dev`. Tests create namespaced temporary local users/data and clean up only those records. Use a dedicated database in CI.

Coverage includes authentication, origin enforcement, roles, cross-user isolation, concurrent duplicate requests, access revocation and revision conflicts. Browser verification uses real local services and read-only Flow access.

## Secrets and deployment limits

`.env` and `.local/` remain outside Git, including the access key, database and model cache. Do not publish imported source content or raw conversations without review. The dedicated local database currently uses its schema owner. A restricted database runtime role and row-level security remain necessary before team rollout.

## AI configuration

Open **Settings → AI Configuration** as the local owner. Choose a global model and reasoning effort, then optionally override either value for Test Analysis, Test Executor, Test Automation, Regression Runner or Failure Analysis. Settings apply across projects and persist in PostgreSQL. All agents initially inherit the Codex model default and that model's default reasoning effort.

The model catalog comes from the signed-in CLI's `model/list` protocol, including supported reasoning levels. Save validates every effective model and effort combination. Unsupported or unavailable selections block the request with an actionable error. Changes apply at the next AI invocation, including jobs already queued; an active invocation retains its resolved settings. Failure Analysis covers web and native regression analysis. Regression Runner controls its conversational assistant.

The adapter passes explicit `--model` and `--effort` values to the existing restricted CLI process. Recent AI requests record their selected model, reasoning effort and provider completion state. That state describes the AI response, not the test verdict. Completed conversations and execution/analysis details also display the configuration. Earlier records remain without model metadata. Settings and catalog access remain owner-only, matching the existing connection boundary.

After updating an existing installation, run `npm run db:migrate`, `npm run build` and restart managed services when no jobs are active. Model discovery uses the installed Codex app-server over local stdio and does not start a conversation. See the [official app-server protocol](https://developers.openai.com/codex/app-server/).

## Codex CLI integration

Set CODEX_LOCAL_ENABLED=true to enable the local owner's connection. CODEX_EXECUTABLE may override the installed CLI path. The process checks for ChatGPT login before each request. API billing credentials and application/database secrets are excluded from the child environment. The existing CLI authentication remains on the Mac.

Choose Auto or Codex CLI in any agent conversation. Only the owner account can use this connection. Each agent has separate project-scoped conversation history. Up to 20 recent messages, each bounded to 8,000 characters, are replayed into an ephemeral CLI turn. This is application-managed conversational context, not a shared CLI thread. Attach up to three imported Flow sources through the request API, or one through the UI. Sources are reread with the verified Flow identity before their content is sent to Codex. Exact intra-hub-dev.web.app/browse links in the current message are also resolved when they belong to the selected project.

The CLI runs with read-only sandboxing, shell/code-mode/browser/app and delegation features disabled, user configuration ignored and web search disabled. Story chat supports test-case drafting and explicit browser execution through the local worker. The Test Executor panel handles reviewed browser execution; Test Automation supports reviewed generation, validation, separate-branch commits and optional branch pushes. It never creates Pull Requests or merges. Existing global CLI account settings still govern allowance and credits. The app does not set up an API key or buy credits.

The worker serializes requests, records running/completed/failed states, supports cancellation and enforces a three-minute timeout. Interrupted requests are never automatically replayed. Public events retain completion state, source revisions and numeric usage. Raw stderr, reasoning and tool payloads are not saved or returned. Responses use Markdown with tables and code blocks. Raw HTML and remote image rendering are disabled.

Verification includes 49 automated checks and live browser tests for real Codex responses, follow-up context and persistence. Live Flow-attached drafting and direct Flow links were verified in the browser. The full shared project workflow with Google sign-in remains pending.

References

- https://learn.chatgpt.com/docs/non-interactive-mode
- https://learn.chatgpt.com/docs/app-server

## Adaptive browser execution from story chat (0.15)

Send `Execute the tests`, `Rulează testele` or `/run` in a story’s **Test Executor** chat. The command immediately queues all eligible cases from that story. Cases needing clarification are counted separately. Actions can change test data. Use isolated test accounts and non-sensitive data. The agent sends saved steps, bounded DOM observations and masked viewport screenshots to Codex. Visible page text can still contain sensitive information.

For FL the worker opens Flow Dev, reads the app-version metadata and signs in with the existing QA_A test account from `~/QAAgent/playwright-regression/.env` exclusively on the pinned Flow Dev origin. The worker never sends sign-in fields to Codex. Each chat case uses a fresh context without importing manual sessions. A missing account or failed sign-in blocks execution. Missing version metadata is reported as “Not captured”. Other projects require a known deployment target (`QA_STUDIO_<PROJECT>_WEB_TARGET`) and never inherit Flow credentials.

The worker compiles short, validated action sequences into temporary Playwright scripts in memory. The model can choose another approach after an ambiguous locator, an obstructed control or a modal. Only preflight failures can trigger a new action proposal. The worker stops after an uncertain write. A separate coverage check compares the complete step with the proposed assertions, role operations and observed setup. Playwright evaluates the assertions. A failed expectation stops dependent steps. Each independent case continues with a fresh session.

For explicit task setup on Flow Dev, the worker can prepare private QA resources through the official Flow CLI and the Atlas API, sign in a separate reader, verify access and clean up after each case. See [Test Executor operations and limits](docs/TEST_EXECUTOR.md) before running. Review the stored diagnostics, setup evidence and cleanup state in the results. Recordings are unavailable.

Open **Progress and cancellation** to stop an individual case. Chat shows the final totals. Expand **Results and evidence** and a step to inspect the screenshot and DOM checks or download the case report. **Run this case again** rechecks an unchanged case with new data. **Download Excel** uses the local Codex spreadsheet runtime. **Run data (JSON)** exports the same three tables without that dependency. Reloading the story restores the results. The existing panel also lists these executions. Run `npm test` and, after `npm run build`, `npm run test:e2e` with a dedicated migrated database. The chat E2E uses real Chrome, an isolated target and a controlled Codex provider.

## Reviewed browser plans (0.3)

Open **Test Executor**, choose a saved local case, target URL, environment and tested build, then **Prepare with Codex**. The worker reads the initial DOM in a fresh Chrome context and asks Codex for a structured execution plan. Review the source steps, locators, actions, assertions and dependencies, then select the review checkbox and **Execute reviewed plan**. The plan cannot remove/reorder steps or change their expected text. AI proposals are not proof of business coverage: the tester reviews that mapping before execution.

For authentication, enter the target URL and select **Open sign-in browser**. Sign in manually in the Chrome window on this Mac, return to the target application, and select **Save browser session**. The encrypted-at-rest state of the host disk is the host's responsibility; the app stores private browser session files under ignored `.local/browser-auth` with restricted permissions. Saved sessions are scoped to owner/project/origin and expire after 12 hours. Each execution copies that state into a new browser context. **Clear browser session** deletes the saved state. Password entry in execution plans is rejected. Do not put credentials in case data or plans.

Supported operations: navigate within the target origin, click, fill non-password fields, select and check/uncheck. Supported assertions: visibility, exact rendered text/value, count, enabled/disabled, checked/unchecked and URL. A completed click is not a Passed step: reviewed assertions must succeed. Assertion mismatch is Failed; unavailable actions, missing prerequisites, cancellation and unsupported operations are Blocked. Dependent steps stop after non-passing prerequisites; independent steps continue. No automatic retries or locator repairs occur.

Each execution retains an immutable case snapshot and functional hash, source revision as imported, environment, build, reviewed plan and per-step timestamps/results. Attempt results determine automation eligibility for the matching functional version. Executed steps retain masked viewport screenshots, a bounded DOM inventory, performed actions and assertion outcomes. Files stay in `.local/evidence/<execution-id>` and are served only through authenticated, owner-scoped routes. Reports include locators for Passed cases. Inputs/textareas are masked in screenshots; DOM inventories omit input values. Page text can still contain sensitive information, so use isolated test data and review evidence before sharing. There is no video or Playwright trace capture in this version.

Execution is serialized on the local worker, with cancellation and a ten-minute total deadline. A stopped worker leaves an interrupted execution with a Blocked verdict unless an observed failure must be retained; it never replays actions. An approved plan is rejected if the case's functional content changes before execution. Browser sessions and evidence are excluded from Git. No reports are published to Flow or Jira.

Requires installed Google Chrome (default) or a Playwright browser channel set through EXECUTOR_BROWSER_CHANNEL. The reviewed plan panel does not run the adaptive chat adapter. Mobile/AltTester, general popups, frames, file transfer and arbitrary account or fixture management remain outside this panel. For unsupported or ambiguous steps, the plan must retain a Blocked reason. Preparing a plan opens only the target page; it does not execute case actions. Authenticated login behavior depends on the target site's automation restrictions.

References: [Playwright locators](https://playwright.dev/docs/api/class-locator), [isolated browser contexts](https://playwright.dev/docs/api/class-browsercontext).

## Test Automation (0.4)

Configure a local repository and optional GitHub remote in Test Automation, select a verified Passed case and generate tests. Review source and data, validate, then commit on the generated branch. Optional push is a separate explicit action. No Pull Requests are created. See the [complete workflow and limits](docs/TEST_AUTOMATION.md).

## Regression Runner (0.5)

As QA lead, configure a compatible local managed Playwright repository, base branch (default `qaAutomation`) and merge branch (default `pre-release`). Select target URL, environment, build identifier, worker count and rerun limit, review repeated execution and test-data requirements, then start. The service creates `regression/<run-id>`, records exact input/output commits, executes tests, monitors every five minutes and reruns only Failed cases. The dashboard preserves every attempt, distinguishes Passed after rerun, and offers manual rerun, Codex analysis, cancellation and JSON reports. No Pull Requests or remote pushes are created by the runner.

The current adapter supports web tests in the QA Studio managed format. JM3 build preparation and device/AltTester checks are available in the separate Mobile / Unity panel; native suite execution, result ingestion and dependency-aware Failed-fixture reruns are available with an explicitly reviewed device/reset selection. The build field records the selected environment's build identifier; it does not create or independently verify that deployment. See [setup, lifecycle and limitations](docs/REGRESSION_RUNNER.md).

## Mobile / Unity (0.6)

Open Regression Runner → Mobile / Unity and configure a dedicated `jb-match3` checkout. Check prerequisites and devices, then review and start Android + signed iOS Remote preparation. QA Studio follows the existing JM3 orchestrator, including gates, separate build clones, signing, Cloudflare verification and independent platform readiness. Cancellation, recorded-checkpoint resume and JSON reports are available. Preparation never starts device tests. See [configuration, effects and current limitations](docs/MOBILE_UNITY.md).

## Test Analysis CSV (0.11)

Open an imported story's **Test Analysis** panel. The agent asks **In which format would you like your test cases?** Select **CSV (Excel-compatible)** and ask it to generate cases. The worker validates the structured answer and saves new cases atomically with its response. The panel and story totals update automatically; open a case to review its ordered actions, data and expected results. Unresolved cases appear under **Needs clarification**. The latest requested format and saved cases survive refresh. Exact repeated cases are not appended twice; existing cases and execution history are not rewritten.

**Download CSV** exports the story's saved cases with a UTF-8 BOM, comma delimiters, CRLF records and quoted multiline values for Excel. Its first nine columns follow the supplied follow-up report: `id,previousVerdict,verdict,followupExecuted,version,title,observed,remaining,resultFile`. Added columns contain source ID, local case revision, numbered actions, test data, expected results and clarification state. IDs are stable local case UUIDs. New cases are **Not run** / **Not executed**; when a current-version execution exists, its recorded verdict and build are retained. Previous verdicts, observations and evidence files are left blank rather than fabricated. This is a test-case export, not a full execution-evidence report. Spreadsheet formula prefixes are escaped.

**Flow** explains that Flow test-case saving is not available yet and asks you to select CSV. Neither choice publishes issues, comments or test cases to Flow. General agent chat directs case creation to the story panel. Invalid model output saves no cases and can be retried explicitly; cancellation also prevents publication of partial case batches.

Verification: `npm test` includes parser/CSV boundary and private API tests. `npm run test:e2e` includes the real browser → API → worker → database flow with deterministic external Codex/Flow fixtures: format selection, invalid-output recovery, saved steps, clarification counts, download, refresh, duplicate suppression and story isolation. It does not certify live provider output quality or future Flow Test Management synchronization.
