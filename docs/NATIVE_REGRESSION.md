# Native Mobile / Unity regression

Version 0.7 extends the [JM3 preparation integration](MOBILE_UNITY.md) with device execution, persisted per-test outcomes and evidence, and automatic/manual Failed-fixture reruns. It targets the inspected JM3 `qaAutomation` framework contract (commit `456053f903a1ba232115a7c0e3e09b338c53b823`); other native frameworks require an adapter. No Pull Request is created and no Flow/Jira report is published.

## Start from the UI

1. Open **Regression Runner → Mobile / Unity** using the local owner's QA lead account.
2. Complete a preparation below. Select a platform with a verified Remote artifact, candidate SHA and valid runtime settings. iOS also requires its signed receipt. Build readiness does not count as a passed test.
3. Select the prepared build and enter the exact device serial/UDID from the device check. Physical connectivity and framework leases are rechecked by the runner; stale readiness cannot bypass them.
4. Choose 0–5 automatic reruns. Review the selected build/device and accept FreshRun's game reinstall, local data reset and test-account business actions.
5. Click **Start mobile regression**. Android and iOS can start independently as soon as their respective preparations are ready. Each run is single-platform and single-device; device pools/multi-device scenarios are outside this adapter.

The application requires the Mac owner's execution connection, even for another user's lead role. Team identity sharing is not implemented. The launch uses a separate persistent worker, so closing the browser does not stop the run. The Mac must remain running and connected.

## Execution contract

The application calls the framework's `runPreparedRegression` API. Its candidate, compiled-test and tooling fingerprint checks, artifact/publication validation, application identifier checks, platform/artifact leases, physical-device leases, backend TeamOffer lease and cleanup remain authoritative. The adapter only replaces the invocation's unique run name, device environment variable and server-derived filter. It reuses the original invocation factory and its pinned `VSTestNoBuild`/FreshRun behavior; it does not substitute a general `dotnet test` command or weaken business assertions.

Every attempt gets `qastudio-<attempt UUID>` as its run name. The importer accepts exactly one matching timestamped directory under `JM3Autotests/TestResults/Regression`. It never selects the newest run or follows a `latest` pointer. The framework's generic `last-<platform>-regression.json` is not used for selection or reporting because its filter field describes the default runner invocation.

Before each attempt, the candidate SHA and artifact build token must still match the reviewed snapshot. The framework then verifies its own preparation fingerprints and receipts. A changed or rebuilt candidate blocks an old run; start a new reviewed run from a new preparation.

## Results and evidence

The installed framework's strict TRX reader reconciles NUnit identities, result rows and counters. QA Studio additionally checks the unique run/platform/mode, discovered test names, required tutorial prerequisites and exit codes. Empty, incomplete, aborted, inconsistent or missing reports cannot become Passed. Valid observed TRX rows are retained when the final summary is missing; the run remains Blocked. Failed test outcomes and runner state are separate: a valid completed execution can have verdict Failed.

The dashboard displays run ID, platform/device, build/token, total/executed/Passed/Failed/Blocked/Skipped/recovered counts, test messages and every attempt. Imported evidence includes referenced screenshots/video, supported Allure attachments, TRX and known runner logs. Image/video capture depends on what the framework actually produced. A missing attachment is displayed as a warning, never replaced with fabricated evidence.

Only regular files confined to the unique attempt directory are copied. Symlinks, traversal, private configuration names, unsupported formats and oversized files are rejected. Downloads resolve UUIDs through the stored manifest and enforce the run's owner and project lead access. All downloads are attachments; executable HTML reports are not served. Source logs may contain product/test-account data and remain private; automated publication is not part of this release.

Evidence is copied into `.local/native-evidence`, so framework source-report cleanup does not remove already imported files. The database JSON export contains results and the evidence manifest, not embedded media. Back up the database and evidence directory together. Current limits are 1000 referenced files, 256 MiB/file and 1 GiB/attempt; warnings identify rejected references. Evidence retention automation remains pending.

## Rerun Failed tests

Native progression tests can depend on earlier tests. A rerun therefore selects **complete fixture groups containing currently Failed tests**, including previously Passed setup/progression tests. The UI displays the groups and known case count before a manual rerun. Framework-declared tutorial prerequisites are also preserved, and its FreshRun category exclusions remain intact. Connection/Blocked/Skipped-only tests do not trigger automatic reruns.

The filter is derived from validated NUnit fixture class identities, with no user-provided expression or shell command. Results must reconcile with the previously observed group inventory plus declared prerequisite additions. Parameterized test names remain exact report identities; unsupported fixture class formats block the rerun instead of guessing.

Automatic reruns consume the configured initial-run budget, one fresh attempt at a time. **Re-run Failed groups** schedules exactly one manual round after renewed reset approval and only for a completed, validated run. It does not restart the automatic budget. Cancellation, incomplete imports and infrastructure-blocked attempts require investigation and a newly reviewed run.

Earlier failures remain visible. A subsequent Passed result is shown as **recovered on rerun**, and the overall verdict becomes **Passed with reruns** when appropriate. A later Skipped/Blocked result cannot erase an unresolved failure; new failures in a previously Passed prerequisite also count.

## Monitoring and recovery

`native-service.ts` claims one run per platform using database locks and retains the framework's cross-process resource leases. It records a worker heartbeat each second and a durable observation every five minutes; the scheduler checks deadlines every 15 seconds. UI refresh every 2.5 seconds is not the monitoring interval. Per-case results are imported when an attempt finishes; the current release does not stream live Allure case counters.

Cancel signals only the owned bridge and waits for framework cleanup. Expired heartbeats mark active runs Interrupted without replaying them. Surviving framework leases remain authoritative; do not delete leases or publish a passing verdict to recover a stalled run. Inspect device state and the native framework logs before starting a new run.

## Verification boundary

Validation: **67 automated tests pass**, with successful TypeScript/Vite build and a zero-vulnerability dependency audit. Automated coverage checks launch permissions/review, idempotency, evidence confinement and private downloads, build pins, result reconciliation, failure history, automatic/manual retries, access revocation, cancellation and 300-second monitoring/recovery. Synthetic browser verification exercises the UI launch, real JM3 TRX parsing, Failed-fixture rerun, image download and persistence after reload.

No new Unity player build, device install/reset or real product regression was executed for this increment's integration verification. A successful synthetic result certifies the application data path only. Version 0.8 adds [native AI failure analysis](NATIVE_FAILURE_ANALYSIS.md); approved Flow publication remains future work.
