# Delivery roadmap

This is a dependency-driven plan, not a calendar estimate. AI implementation speed does not remove integration access, device availability, source-contract or verification work. Completed local increments are not equivalent to a production-ready multi-user MVP.

## Delivered increments

| Increment              | Delivered                                                                                                                                           | Validation recorded                                                                                                  |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| 0.1 — Foundation       | Pale-green web UI, local sessions, membership checks, PostgreSQL/pgvector, source reads, local case drafts and domain rules                         | Local API/domain tests and browser checks                                                                            |
| 0.2 — Codex chat       | Owner-only Auto/Codex selection, persisted conversation, Flow context, cancellation, usage events and failure handling                              | Real Codex responses and follow-up context; live read-only Flow source analysis                                      |
| 0.3 — Browser executor | Codex plan proposal, tester review, isolated Chrome execution, per-step results, dependencies, screenshots, DOM/assertion evidence and JSON reports | 26 automated tests; build passed; live three-step synthetic browser case Passed with evidence and reload persistence |

External product regression, real-site sign-in providers, mobile devices and team provider connections were not certified by the synthetic browser check. Local evidence and private source screenshots are intentionally absent from the public repository.

## Next milestones and acceptance gates

### 1. Flow Test Management contract and source integrity

- Verify supported APIs for cases, ordered steps, test data, expected results, versions, execution records and references.
- Implement explicit synchronization direction, conflict detection and revision-aware writes without replacing existing requirement descriptions.
- Add idempotent publication with readback of reports, relationships and attachments.
- Gate: a case can be imported, versioned, executed and linked back to the exact Flow revision; interrupted writes do not duplicate records.

### 2. Harden browser execution for business flows

- Add reviewed prerequisite and cleanup recipes with uniquely owned test resources.
- Extend authenticated execution, frames, navigation, popup and file workflows only with explicit capability coverage.
- Add controlled step-level replanning when new DOM states are needed; preserve source assertions and review boundaries.
- Add actionable failure categories, defect drafts and version-bound tester approval for publication.
- Gate: representative independent business cases run alone and concurrently without shared-data interference; cleanup is verified; failures retain evidence and correct verdicts.

### 3. Test Automation adapter

- Consume only verified Passed evidence for the current functional case version.
- Produce functional-category tests with separate data, shared page objects and isolated fixtures.
- Preserve case identity, source revision, business assertions and execution evidence through code generation and maintenance.
- Use a separate branch with optional push and no Pull Request. Technical repairs may follow project policy; business changes and removals require the configured approver. Integration remains manual.
- Gate: generated tests pass repository checks and independent execution without weakened assertions, shared mutable fixtures or unverified cleanup.

### 4. Native Mobile/Unity regression adapters

- Managed web branch preparation from `qaAutomation` plus `pre-release`, pinned commit IDs, conflict blocking, monitoring and Failed-only reruns are delivered in 0.5. Extend those contracts to native project adapters.
- Add build artifacts, device inventory/leases, AltTester connection checks and platform readiness states.
- Launch each selected platform when it is ready; monitor at least every five minutes.
- Support configurable reruns while preserving every attempt, then automatic analysis of remaining failures.
- Gate: dashboard counts reconcile with discovered/executed tests, build and run IDs are traceable, interruptions recover without duplicate execution, and QA lead approval controls Flow publication.

### 5. Team access and provider policy

- Configure the dedicated Google OAuth client, invitations and project-specific permissions.
- Decide supported individual/team provider connections, per-user attribution, spending/allowance controls and Auto-routing rules.
- Validate Claude and other adapters before enabling their manual selector options; do not silently substitute providers.
- Deploy HTTPS and isolate credentials, browser sessions, artifacts and worker capabilities between users.
- Gate: two or three users operate concurrently without inheriting another user's AI allowance, Flow identity, target session or evidence.

### 6. Scale and hybrid operations

- Incremental source synchronization, authorization-aware hybrid search, revision invalidation and retrieval evaluation at thousands of cases.
- Durable resource scheduling, leases, heartbeat/recovery, service startup management, backup/restore and artifact retention.
- Restricted database runtime identity, migration discipline, observability and verified disaster recovery.
- Gate: meet an agreed retrieval/queue latency target on representative data, restore tested backups, recover crashed workers and prove no cross-user or cross-run leakage.

## MVP completion criteria

The full agreed MVP is complete when the four agents carry out their supported workflows with source/version traceability, appropriate approvals, evidence-backed results and operational recovery for the initial team. Disabled controls, advisory chat, local schema and mocked integrations do not count as completed execution capabilities.

## Open integration decisions

| Decision                                                            | Needed before                                      |
| ------------------------------------------------------------------- | -------------------------------------------------- |
| Verified Flow Test Management API and permission model              | Authoritative case synchronization and publication |
| Supported provider/account model and current costs                  | Multi-user AI access                               |
| Dedicated Google client and invitations                             | Team sign-in                                       |
| Repository locations, build commands, devices and test environments | Automation and mobile regression                   |
| Business-change and deletion approvers per project                  | Autonomous maintenance policies                    |
| Cleanup recipes and owned test-account provisioning                 | Parallel business execution                        |
| Evidence retention and backup objectives                            | Shared/hybrid deployment                           |

Do not convert these missing contracts into invented application behavior. Continue work that does not depend on them and keep the affected capability visibly unavailable or Blocked.

## Increment 0.4

Implemented a managed Playwright repository adapter with configurable destination/base/remote, Passed-evidence validation, Codex recommendations, deterministic case generation, independent/repeated browser validation and separate-branch commits. Optional push verifies the remote commit. No Pull Requests are created. Native existing-framework adapters, shared server-data isolation/cleanup and generalized maintenance are still pending. See [Test Automation](TEST_AUTOMATION.md).

## Increment 0.5

Delivered the lead-only managed web Regression Runner on `main`, after merging `feat/test-automation`, without a Pull Request. Includes isolated branch preparation, exact revision tracking, real Playwright execution, a separate durable job service, five-minute monitoring, automatic and manual Failed-only reruns, preserved attempt history, Codex analysis and dashboard/report retrieval.

Validation: 38 automated tests, TypeScript/Vite build and dependency audit; a synthetic live UI regression with three cases verified two automatic rerun selections followed by one manual rerun selection, exact visit counts, real Codex analysis, report access and reload persistence. Monitoring was verified by exercising a due persisted deadline and checking its next 300-second interval, not by claiming a five-minute wall-clock soak.

Next: native repository/build/Unity/AltTester adapters and resource leases, followed by approved Flow publication and team rollout. The web increment is not certification of a product regression or completion of the full mobile MVP. See [Regression Runner](REGRESSION_RUNNER.md).

## Increment 0.6

Integrated the real JM3 `qaAutomation` preparation APIs without modifying game sources. Delivered configurable native checkout preparation, Android/signed-iOS build orchestration, framework gates and Remote publication, independent platform metadata, checkpoint resume, cancellation, durable monitoring, physical device discovery and exact-session AltTester probes. The UI exposes these through a separate Mobile / Unity panel.

Validation: 49 automated checks and successful TypeScript/Vite build. Real framework preflight passed 27 checks with verified workstation configuration. Live hardware inspection found a USB iPhone, no ready Android device and an AltTester server with no registered game; these results remained correctly distinguished in the dashboard. No new player build or native device test was run for this implementation verification. Synthetic process/build-state tests are not signed-build acceptance evidence.

Next: execute the prepared mobile regression from QA Studio under the framework's device/platform leases, ingest native per-case evidence, and implement dependency-aware reruns that preserve FreshRun/ordered-fixture semantics. Do not reuse web file/line reruns for native sequential-progression fixtures. Approved Flow reporting and team deployment remain separate milestones. See [Mobile / Unity](MOBILE_UNITY.md).


## Increment 0.7

Delivered native prepared-regression launch from the UI on `main`, without a Pull Request. Includes explicit platform/device/reset review, pinned candidate/build identity, independent platform execution lanes, five-minute monitoring, native TRX and referenced evidence imports, per-test history, bounded automatic reruns and manually reviewed Failed-fixture reruns. Reruns include the full fixture's prerequisites and retain FreshRun semantics; the dashboard shows recovered tests separately.

Validation: 67 automated tests, successful TypeScript/Vite build and zero-vulnerability dependency audit, plus synthetic browser interaction with the actual installed JM3 TRX parser. It does not claim a real device regression, a signed build or Cloudflare publication. Native AI failure analysis, approved Flow publication, multi-user execution connections, retention and hybrid workers remain separate milestones.


## Increment 0.8

Delivered automatic Mobile/Unity AI failure analysis after all reruns plus the **Analyze failed tests** control. Added immutable execution snapshots, versioned analysis history, bounded saved-log excerpts and image inputs, validated result/evidence citations, recovered-test handling, cancellation, access rechecks, stale recovery and supersession on a new rerun. Test verdicts and business assertions are unchanged by AI output.

Validation: 77 automated tests, TypeScript/Vite build and dependency audit. Live browser verification used synthetic native regression data and two real Codex calls: automatic and manual, each with imported log excerpts and two screenshots. Both analyses survived reload, cited stored evidence and preserved the Failed verdict. No physical device regression, report publication or test repair was performed.

Next: approved Flow publication, broader native adapters, evidence retention and team execution connections. AI analysis is advisory and does not implement autonomous test maintenance.
