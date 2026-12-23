# Regression Runner (0.5)

QA Studio runs managed web regression suites from a configurable local repository. It prepares an isolated branch, executes Playwright, records progressive results, monitors long runs, reruns Failed tests and presents the complete history to the QA lead. This increment is implemented directly on `main`; the runner creates no Pull Requests.

## Prerequisites and configuration

1. Start QA Studio with `npm run db:migrate`, `npm run build` and `npm run local`. Sign in as the local owner with the project's `lead` role.
2. Use a trusted repository compatible with the [Test Automation managed scaffold](TEST_AUTOMATION.md). Generated tests must have been reviewed, validated and integrated into the selected local branches. Existing arbitrary Playwright, Unity and native repositories need dedicated adapters.
3. Keep the source repository clean. Ensure the desired **local** branches exist and contain the intended revisions. Defaults are `qaAutomation` and `pre-release`; both are configurable. An empty merge branch means base-only execution. The runner does not fetch remote updates.
4. Open **Regression Runner → Repository configuration**. Save the absolute repository root, base branch and merge branch. Configuration is scoped to the signed-in owner and selected project.
5. Select the explicit target URL, Dev/QA/Staging environment and build identifier. For authenticated sites, save a matching owner/project/origin browser session through Test Executor first. Saved sessions expire after 12 hours.
6. Choose zero to five automatic reruns, one to four browser workers and an attempt timeout of 1–240 minutes. Review the suite for repeated execution, isolated test data and required cleanup, then start.

The build identifier is supplied by the lead and persisted with the request. This adapter runs the selected deployed web environment; it does not build, deploy or independently verify that environment's version. Browser contexts isolate cookies/storage, but do not automatically isolate shared server-side test data. Use only reviewed trusted code: test execution is a local process, not an OS security sandbox.

## Branch preparation and preflight

The service resolves local input branches to exact commit IDs, creates `regression/<run-id>` in `.local/regression/worktrees/<run-id>` and merges the selected source revision into that new branch. It records base, merge and tested commit IDs. Source branch pointers and the source working tree stay unchanged. No remote push or source-branch integration is performed.

Dirty repositories, incompatible scaffolds, missing branches and TypeScript errors block preparation. Merge conflicts are recorded privately in `artifacts/<run-id>/merge-conflicts.json`; the service aborts the merge in its own worktree and blocks the run. It does not guess business-sensitive conflict resolutions. Resolve input branches explicitly, then start a new run.

Preflight starts the configured browser and navigates to the target. Reachability and browser version are recorded. This confirms browser startup/navigation, not that all application requirements or login privileges are satisfied. Individual test assertions determine the result.

## Execution and result contract

The run snapshots configuration, target, environment, build and review flags. The dedicated regression process serializes whole workflows independently of the chat/executor worker. Within a web attempt, Playwright uses the configured worker count.

The reporter discovers stable test IDs and emits individual results. Empty, duplicated or invalid discovery and incomplete reports block the workflow. Results are persisted during execution and reconciled against discovery; the model cannot set Passed statuses. Failed and timed-out tests are Failed; skipped/interrupted tests are Blocked. A missing final result becomes Blocked, retaining any earlier Failed observation for that case.

Dashboard counts refer to the latest effective result per discovered test: `total = passed + failed + blocked + pending`, and `executed = passed + failed`. They do not sum all retry invocations. Every attempt, error and duration remains available under the case history. A later pass after a failure is marked **Passed after rerun**, and the overall verdict becomes **Passed with reruns**, preserving the initial failures.

## Reruns and analysis

- Automatic reruns select only the current Failed test IDs, up to the configured limit. Passed and Blocked-only cases are not selected. Playwright's internal retries are disabled so each attempt is recorded explicitly.
- A rerun validates the same prepared commit and clean worktree. Discovery must match the exact Failed selection, including file and line. Changed worktrees require a new run.
- **Re-run failed tests** becomes available after completion when failures remain. Each click queues one additional Failed-only attempt and then refreshes analysis; it does not restart the entire automatic retry budget.
- Runner/protocol failures stop automatic reruns. Cancellation and interrupted workflows require review and a new run, rather than automatically replaying actions.
- After all attempts, Codex analyzes Failed, recovered and Blocked observations. Its output is advisory and cannot alter assertions, results, branches or reports. A clean first-pass run needs no failure analysis. If Codex is unavailable, test results remain available and analysis is marked unavailable. **Analyze failed tests** can request another analysis after completion.

## Monitoring, cancellation and recovery

These timers serve separate purposes:

| Mechanism              | Interval                                   | Purpose                                                   |
| ---------------------- | ------------------------------------------ | --------------------------------------------------------- |
| Worker heartbeat       | 1 second                                   | Detect cancellation/access revocation and update liveness |
| Monitor scheduler      | 15 seconds                                 | Check persisted due deadlines                             |
| Regression observation | 5 minutes after start/previous observation | Record workflow state, counts and worker responsiveness   |
| Dashboard refresh      | 2.5 seconds                                | Display saved progress                                    |
| Stale worker threshold | 30 seconds                                 | Mark abandoned workflows Interrupted without replay       |

Monitor updates and events use one database transaction and row locks, preventing duplicate observations for the same due deadline. Actual checks occur on the first scheduler tick after their deadline, subject to service availability; this is not a hard real-time guarantee. Runs shorter than five minutes may finish before their first monitoring event. Last/next check timestamps are visible in the dashboard.

**Cancel regression** stops active browser processes and keeps partial results. Lead access is checked again during work. Graceful shutdown aborts active work; after an unexpected process stop, the service marks stale workflows Interrupted. Reports cannot turn a failed/blocked workflow into a clean Passed run merely because some recorded tests passed. Never automatically replay an interrupted suite with potentially mutating actions.

## Persistence, access and artifacts

- `regression_configs`: owner/project configuration.
- `regression_runs`: immutable input snapshot, Git pins, discovery, counts, workflow and analysis.
- `regression_attempts`: initial/automatic/manual selections and every result.
- `regression_events`: preparation, preflight, attempts, monitoring and final events.
- `.local/regression/artifacts/<run-id>/attempt-<n>.json`: private attempt report.

All dashboard and report routes enforce record ownership and QA lead permission. Local execution additionally requires the Mac owner connection. Browser authentication and application/database secrets are excluded from model context; the runner receives only its scoped browser session path and the supported child environment. Error messages may contain target-page text, so review exported reports before sharing.

The dashboard offers the aggregate JSON report and per-attempt JSON reports. Screenshot/trace viewing for regression attempts is not implemented in this increment. Artifacts and worktrees remain local; automatic retention, backups and historical run pagination beyond the latest 50 remain future operations work. Nothing is published to Flow or Jira.

## Validation and remaining adapters

Automated coverage includes real Git preparation and merge conflicts, real browser execution, exact Failed-only reruns, unchanged source refs, cancellation, count/history semantics, permissions, report isolation and persisted monitoring deadlines. A live synthetic UI check additionally verified automatic and manual reruns, real Codex analysis, report download and reload persistence.

The separate [Mobile / Unity adapter](MOBILE_UNITY.md) now delegates JM3 builds, Android/iOS device checks, AltTester probes and independent platform readiness to the existing framework. Native suite execution/result ingestion/reruns, arbitrary repository frameworks, version-bound Flow publication approval and team provider connections remain pending. The managed web adapter rejects incompatible repositories rather than claiming they ran successfully.
