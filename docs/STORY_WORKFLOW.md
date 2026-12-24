# Running the three QA agents on a Flow scope

The local owner can use **User stories → Test workflow** in project FL. Use the
same story IDs in each stage. The workflow keeps human review between analysis,
live execution and automation. Import and analysis read Flow. The executor can
write to disposable data in Dev. No stage changes a source work item, posts a
result to Flow or automatically publishes an automation branch.

## Before starting

1. Launch the application and its worker. Check the CLI identity, the AI connection
   and the Flow Dev target. Choose available models and reasoning effort in
   **Settings → AI Configuration**. A personal member connection has its own
   access and limits. A solo Wiki run currently requires the owner.
2. Configure a managed Git repository in Test Automation. Leave its remote
   empty for local-only work. Keep the generated repository out of the QA
   Studio application checkout's tracked files.
3. Confirm the two designated test accounts are distinct and have the necessary
   Dev access. Keep credentials and sessions private. Never use real project
   data as a substitute for missing fixtures.

## 1. Review the design

Paste up to 50 keys from one project. Valid keys are retained in this browser
tab for the same user and project. The review checkbox always resets when
the workflow reopens. Import missing sources and analyze stories
without saved cases. Existing cases stay in place. For a partial design, use that
story's Analysis conversation to request only the missing behavior. Inspect
**Excel** and the saved steps, including data, exact expected results, examples
and open product decisions. The workbook links a quoted criterion only when
its excerpt belongs to one listed item in the same imported revision. An
unmapped criterion needs review. A matching quote alone cannot establish
that every behavior or boundary is covered.

For Wiki cases declare the first action as `Prepare isolated Wiki fixtures`.
An empty space or a literal page with its initial body belongs in setup. Put
creation, publication, comments and other actions under test in subsequent
steps. Identify roles and literal data again where needed. For linked task
scenarios include owned aliases and exact titles. A missing environment,
approved migration sample or historical record belongs in prerequisites.
Use clarification for an unanswered decision about expected behavior.

For a new private space, `QA-only membership verified` requires exact member
IDs, roles and empty or absent watcher fields at creation. These checks
cannot establish server-wide notification suppression. A saved prerequisite
requiring that guarantee is blocked. If an agent added the condition without
a requirement, review the source, correct the setup as a new revision and
retain all business steps. Verify the criterion link against that revision
and rerun the case. Historical passes do not cover an edited procedure.

## 2. Review and run in Dev

Review the expanded procedures and select **I reviewed these cases**. **Run
isolated** sends untested case IDs and their revisions. A change to the selection
requires a fresh review. Active, outdated or unresolved cases are excluded.
Changing a case, changing a cited source revision or submitting an ID from
another story invalidates the selection. Use the individual story's results
to retry a blocked case after resolving its specific cause.

The worker can process three independent conversations and three isolated
browser cases at a time. Ordinary browser work retains exclusive access.
A separate prerequisite check can report unsupported setups while the browsers
are busy. It uses the same authorization, case-version checks and attempt
history. A blocked precondition with **No browser actions were run** is not
live coverage. In the worker, up to three owner requests can use the AI
provider concurrently. A successful reconnect requires a complete answer and
a terminal success event. An incomplete model turn cannot supply a verdict.

The scope summary counts each current case once. **With browser evidence**
requires a captured build and a screenshot reference in the latest verdict.
It can include a blocked setup. Review the first failed or blocked step to
determine how far the scenario progressed. **Automated** is a subset of
currently Passed cases with a validated commit for this procedure.

Inspect **Results and evidence** for each step. Check the build, screenshot,
DOM record, role operations, readbacks and observed assertions. Masking can
hide a textbox or document in a screenshot. Inspect the corresponding checks.
Sensitive artifacts remain local. A mismatch can come from the product,
the chosen control, missing access or a test assumption. Preserve the original
attempt and classify it before another run. Verify resource removal even on
failed attempts. Investigate any incomplete cleanup by exact owned ID.

## 3. Generate, inspect, validate and commit locally

Generate tests for the current Passed executions. The server checks the latest
case and attempt, source, step order, exact assertions, local evidence and
fixture receipts again. The workbook label **Replay candidate** means the
recording has the expected structure. Only the Automation service checks
the current files and validation outcomes. Its AI recommendation is advisory.

Review the generated diff, source data, ownership, role order and cleanup
before authorizing validation. The managed Flow/Atlas fixture uses QA Studio
on this Mac. Run these specs through **Test Automation**. They require its
local validation host, stored source and authenticated fixture adapter.
Verify one independent attempt and two parallel repetitions with no retries,
skips or retained resources. Commit locally after a successful validation.
Revalidation keeps the original local commit and prior validation records.
A generated test on an individual job branch covers its recorded case only.
A full regression requires separate regression support for the adapter.

### Batch scheduling

If the local Studio request counter is exhausted, a batch pauses for the
server's Retry-After period, up to one minute, then submits the same request
key once. Provider failures and uncertain responses are shown for review.
Leaving the workflow stops further submissions. Jobs already accepted by
the server remain visible.

Two different cases can validate at once when both use the versioned, owned
Flow/Atlas adapter in the owner's local-only repository. One separate local
generation or commit can proceed for a different case. Each validation owns
its worktree, loopback host, artifact directory and fixtures. Remote operations,
ordinary Playwright validation and older recordings retain exclusive access.

## How to review improvements

| Area | Check before counting a result | Follow-up when missing |
| --- | --- | --- |
| Design | Current source, numbered criteria, examples, data and full expected results | Ask Analysis for the uncovered outcome and retain earlier decisions |
| Execution | Actual target build, executed actions and observed assertions | Identify a setup, control or product gap, then rerun the affected case |
| Evidence | Same case ID, revision and ordered screenshots or cleanup receipts | Preserve the record and collect a complete new execution |
| Automation | No changed assertion, three fresh attempts and verified removal | Inspect the failing step, correct the adapter or fixture and validate again |

Run `npm run build`, `npm test` and `npm run test:e2e` with the isolated
database described in [local development](LOCAL_DEVELOPMENT.md). The workflow,
analysis-report, wiki-operations and automation-replay test files cover
selection, agent handoff, exports, execution guards, recording and replay.
Controlled browser tests of the Studio UI and live acceptance on a target
application are reported separately.
