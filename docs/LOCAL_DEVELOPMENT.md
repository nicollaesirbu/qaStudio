# Local development and operations

## Supported bootstrap

The current launcher targets an Apple Silicon Mac with Homebrew PostgreSQL 17 at `/opt/homebrew/opt/postgresql@17/bin`. It is not a portable container deployment yet. Use a current Node.js version compatible with Vite 7 (Node 22.12+ or a supported newer LTS), npm, Google Chrome, PostgreSQL 17 and pgvector installed for that PostgreSQL version.

The Flow CLI and Codex CLI are optional for starting the UI, but their verified personal connections are required for their respective operations. The Codex adapter was verified with the locally installed CLI; its feature flags and JSON output are version-sensitive. Set `CODEX_EXECUTABLE` when using a different installation and rerun adapter tests before upgrading.

For a new clone:

```sh
git clone https://github.com/nicollaesirbu/qaStudio.git
cd qaStudio
npm ci
npm run setup
```

Before migration, edit the generated `.env` locally:

| Setting                    | Purpose                                                               |
| -------------------------- | --------------------------------------------------------------------- |
| `OWNER_EMAIL`              | Local owner identity; replace the bootstrap placeholder               |
| `OWNER_NAME`               | Optional display name used when creating the owner                    |
| `TEAM_ORIGIN` | Optional exact HTTPS origin for [Google team access](TEAM_ACCESS.md#google-workspace) on 127.0.0.1:4311 |
| `GOOGLE_CLIENT_ID` | Public Web client ID for the approved origin |
| `APP_ORIGIN`               | Exact browser origin; built local app uses `http://127.0.0.1:4310`    |
| `DATABASE_URL`             | Dedicated local database; generated credentials must remain private   |
| `LOCAL_ACCESS_TOKEN`       | Generated owner access key; never commit it                           |
| `FLOW_OWNER_UID`           | UID read from the authenticated personal Flow CLI identity            |
| `FLOW_EXECUTABLE`          | Optional CLI path; defaults to `~/.local/bin/flow`                    |
| `CODEX_LOCAL_ENABLED`      | Set to `true` only to enable the local owner's existing ChatGPT login |
| `CODEX_EXECUTABLE`         | Optional path to the supported Codex executable                       |
| `EXECUTOR_BROWSER_CHANNEL` | Defaults to installed Google Chrome (`chrome`)                        |
| `GOOGLE_CLIENT_ID`         | Dedicated Web OAuth client; keep unset until configured               |

`setup` creates private configuration and starts the dedicated database. It preserves an existing `.env` and exits without reinitializing it. Do not copy `.env.example` over `.env` before invoking `setup`: that would trigger its existing-configuration shortcut. The example file documents settings for manual configuration; it is not a complete provisioned database.

```sh
npm run db:migrate
npm run build
npm run local
```

Open `http://127.0.0.1:4310` and enter the value from `.local/access-key.txt`. The launcher starts the database, API, general worker, web regression service mobile preparation service and native execution service when necessary. Migration is idempotent but is not a numbered production migration framework. The current seed creates the configured owner plus the pilot projects `FL` and `JM3`; changing `.env` later does not rewrite an existing owner row.

## Daily use

- **Test Analysis:** import a source from Flow, attach it or paste its supported link, then send a message through Auto/Codex.
- **Sources & cases:** create local drafts with action, data and expected result for every step. These drafts are not published to Flow Test Management.
- **Test Executor:** choose a saved case, explicit target, environment and tested build. Prepare with Codex, review every assertion and dependency, approve, then execute. Inspect per-step results and download the report.
- **Authenticated browser cases:** open the sign-in browser, log in manually on the host Mac, return to the target site, and save the session. Do not put passwords in test data or plan JSON. Clear the saved session when it is no longer needed.
- **Test Automation:** configure a managed repository, generate from Passed evidence, validate and commit on a separate branch; optional push never creates a PR.
- **Regression Runner:** as QA lead, configure a compatible managed repository and local branches, choose target/environment/build and rerun policy, review the suite, then start. Inspect attempts, monitor events and analysis; rerun Failed tests or download the report. See [the runner guide](REGRESSION_RUNNER.md). Native device execution remains pending.

Current browser plans are based on the initial page DOM. They are not an unrestricted browser agent. Unsupported or ambiguous steps should be Blocked rather than filled with guessed locators or invented business expectations. Use isolated test data: business actions can write to the target application and automatic data cleanup is not implemented.

## Processes and local state

| Location/service                                 | Contents                                           |
| ------------------------------------------------ | -------------------------------------------------- |
| `127.0.0.1:4310`                                 | Built UI and API                                   |
| `127.0.0.1:55432`                                | Dedicated PostgreSQL instance                      |
| `.local/api.pid`, `.local/worker.pid`            | Launcher process IDs                               |
| `.local/api.log`, `.local/worker.log`            | Local service logs                                 |
| `.local/regression.pid`, `.local/regression.log` | Regression service process and log                 |
| `.local/regression/worktrees/<id>`               | Pinned regression branches and worktrees           |
| `.local/regression/artifacts/<id>`               | Private attempt reports and merge-conflict details |
| `.local/postgres`                                | Database files                                     |
| `.local/models`                                  | Downloaded embedding model                         |
| `.local/browser-auth`                            | Sensitive target-site session state                |
| `.local/evidence/<id>`                           | Execution screenshots and DOM/assertion evidence   |

Before stopping a service, check that its PID still belongs to this checkout's expected Node process. Send SIGTERM to that process; the worker cancels active work during orderly shutdown. Do not delete `.local` to restart: it contains the database and evidence. Run `npm run local` to restart services. Automatic restart after reboot and backup/restore automation are not implemented.

For hot-reload development, stop the built API, set `APP_ORIGIN=http://127.0.0.1:5173`, run `npm run dev`, and run `npm run worker`, `npm run regression-worker` `npm run mobile-worker` and `npm run native-worker` separately. Avoid starting a duplicate worker while the launcher-managed worker is active. Restore the built origin before returning to `npm run local`.

## Application version

Every new QA Studio implementation requires one version increment before final validation. Check the current version and any pending changes first. If this implementation already has its increment, keep it when resuming work.

- For new functionality, run `npm version minor --no-git-tag-version`.
- For fixes, UI polish or refactors, run `npm version patch --no-git-tag-version`.

These commands update the manifest and the lockfile together. Include both files with the implementation. Rebuild the UI and restart the managed API and workers when idle so the running services use the same release.

Run `npx tsx --test tests/version.test.ts` for the brand component. After building, run `npm run test:e2e` against a migrated test database. The browser test starts its own loopback server, checks the release above QA Studio on desktop and mobile, and compares the footer and API with the package version.

## Validation

```sh
npm run build
npm test
npm run test:e2e
npm audit --omit=dev
```

Tests include real browser checks and database-backed API tests. Configure a dedicated test database using the same schema and ensure its pgvector extension and `.local` working directory are available. Do not point concurrent test workers at a database processing real user jobs: queue/recovery tests operate through the real worker code. Test records use unique identities and are removed after the suite.

The recorded 0.3 verification had 26 passing automated tests plus a complete UI check with real Codex planning, three Passed steps, authorized evidence downloads and persisted results after reload. That UI check used a synthetic local form, not a live product regression. External identity-provider login and mobile/Unity execution remain unverified.

## Conversation reset checks

Run `npm run db:migrate` on the dedicated test database and `npm run build` first.
Run `npx tsx --test tests/chat-context.test.ts tests/api.test.ts` to check request validation, permissions, stale/active requests and isolation across the full message history.
Run `npx tsx --test tests/e2e/chat-context.test.ts` to check desktop and mobile sizing, failure recovery, draft and source reset, persistence and the prompt received by the controlled Codex fixture before and after clearing.

## AI Configuration E2E coverage

`tests/e2e/ai-configuration.test.ts` covers each of the five agents independently.
It selects a model and reasoning effort through Settings, saves, refreshes the
browser, reopens Settings and checks both selections and the unchanged values
of other agents. Each agent case also saves a second combination and checks
that it replaces the first after another refresh.

Additional cases save all agent overrides together, return to global defaults,
and verify that an unsupported reasoning selection preserves the last saved
configuration and can be corrected through the UI.

Run `npm run build` followed by
`npx tsx --test tests/e2e/ai-configuration.test.ts` for this coverage, or use
`npm run test:e2e` for all browser scenarios. The new cases create a fresh
PostgreSQL database and local API process per test, so the configured database
connection needs permission to create and drop databases. Each case closes its
browser and API process and drops only its own database, verifying its absence.

The Codex executable is a deterministic catalog fixture with synthetic model
names. The browser, authentication, API validation and PostgreSQL persistence
use the actual application. These tests cover settings persistence without
making requests to the connected AI provider. Passed screenshots are kept under
the ignored `.local/e2e/ai-configuration/` directory.

## Publication after validation

After every QA Studio implementation, automatically commit the scoped changes
and push to `origin/main` once all unit and E2E tests pass on the final code.
The user has granted standing authorization, so a separate confirmation is
unnecessary. Follow the [automatic commit and push requirements](../AGENTS.md#automatic-commit-and-push),
verify the remote commit and include its link and validation results in the
completion report.

## Troubleshooting

| Symptom                     | Check                                                                                                                                     |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Source import blocked       | Official Flow CLI is signed in as the UID configured for the local owner                                                                  |
| Codex not available         | Owner account, `CODEX_LOCAL_ENABLED`, CLI path and ChatGPT CLI login                                                                      |
| Invalid generated plan      | The worker intentionally rejects missing steps, changed expectations, unsupported operations and malformed JSON; no case actions have run |
| Browser preparation blocked | Chrome installation, target availability, saved session validity and supported page flow                                                  |
| Case changed after review   | Prepare a new execution from the current functional version                                                                               |
| Interrupted execution       | Inspect the saved partial results before manually starting a new attempt; there is no automatic replay                                    |
| Google sign-in unavailable  | A dedicated client and invitations are not configured; local owner access is separate                                                     |

## Public repository boundary

Commit source, lockfiles, tests and documentation. Keep generated configuration, database files, model caches, authentication state, raw conversations, imported requirements and execution evidence local unless separately reviewed and explicitly approved for publication. A code push does not imply publishing reports to Flow. No license has been selected in this repository.

## Regression service operations

The launcher manages the regression service separately from chat/browser execution. The service claims one regression at a time, while each attempt supports one to four Playwright workers. Stop or cancel runs before maintenance. After an unexpected stop, the next service marks stale active runs Interrupted after the 30-second heartbeat window; it does not replay them. Start a new run after reviewing partial observations. Worktrees and reports remain local for diagnosis; automatic retention is pending. Keep source repositories trusted and maintain their local branches explicitly: the runner does not fetch, push, create PRs or move source branches.

The 0.6 baseline had 49 passing automated tests plus live synthetic UI verification of initial execution, automatic/manual reruns, Codex analysis and persistent dashboard reports. That fixture is separate from real product environments and its temporary records were cleaned up. Five-minute monitoring is covered by a due-deadline database test.

## Mobile preparation operations (0.6)

The launcher manages `.local/mobile.pid` and `.local/mobile.log`; use `npm run mobile-worker` only when the managed process is stopped. Native Node 24, .NET, Unity, Android modules, Xcode and CocoaPods are framework prerequisites. Configure a dedicated checkout in the Mobile / Unity panel and follow [the mobile guide](MOBILE_UNITY.md). Prerequisite checks never build or publish. The reviewed preparation action changes the configured checkout's active branch, builds both platforms and performs the framework's scoped Remote publication. Native logs, receipts and checkpoints live under that checkout's ignored `JM3Autotests/.codex-build/regression-preparation/`.

Stop the mobile service before running tests that seed worker queues in the same database; use a separate database in CI. Resume is explicit, bound to the saved configuration/checkpoint, and never removes framework leases. Device checks do not start the game or install WDA. Mobile preparation has been live-checked at the toolchain/device-inspection level; a real new Android/signed-iOS build and native regression have not been certified by the QA Studio integration tests.

## Native regression execution (0.7)

Run migration and build before restarting the API. `npm run local` also manages `.local/native.pid` / `.local/native.log`; `npm run native-worker` is the standalone equivalent. The process has independent Android/iOS lanes. Stop all launcher-managed workers before tests that create queue fixtures in the same database, then restart them; CI should use an isolated database.

Native imported evidence is stored in `.local/native-evidence/<run UUID>/<attempt UUID>/` and must be backed up together with PostgreSQL. It is intentionally ignored by Git. Per-file/per-attempt limits are 256 MiB / 1 GiB and up to 1000 imported references; omitted files are reported as warnings. Retention/deletion automation is not implemented yet. Framework source reports remain under the configured checkout's `JM3Autotests/TestResults/Regression/`.

Read [Native regression](NATIVE_REGRESSION.md) before starting FreshRun. Real device/build acceptance requires a prepared release, connected device and the reviewed destructive reset; synthetic application checks do not certify those external prerequisites.

## Native AI failure analysis (0.8)

Apply `npm run db:migrate` and rebuild before restarting the API and native service. There is no new provider credential: the feature uses the existing local owner's signed-in Codex CLI connection (`CODEX_LOCAL_ENABLED=true`). The native service now has an independent AI lane alongside Android and iOS lanes. If CLI access is unavailable, analysis is saved as Unavailable with no API fallback or automatic request replay.

`native_analyses` contains snapshots, redacted context, validated output, references and numeric usage. Temporary image copies under `.local/native-analysis/<analysis UUID>/` are removed when a worker finishes or fails normally; a hard process crash may leave orphan staging directories for operator cleanup after checking no analysis process is using them. Original imported evidence is unchanged. Back up PostgreSQL and `.local/native-evidence` together.

See [AI failure analysis](NATIVE_FAILURE_ANALYSIS.md) for context limits, retries and status handling. Stop all managed workers before integration tests that seed queues in the local database. The synthetic live UI check used the actual Codex CLI twice; model output was validated but was not treated as proof of a game defect.

## AI Configuration verification

The Settings page stores owner-wide defaults and per-agent overrides in `ai_settings`. `ai_invocations` records each configured provider call without prompts or answers. Execution and message records have nullable `ai_configuration` metadata. Existing records retain their original content. Default selection remains inherited until the owner saves an override.

This change was checked with 81 automated tests against a temporary isolated database, a production build, a dependency audit, browser save/reload verification and a real Codex response using the resolved model and reasoning arguments. The browser check restored the original settings. These checks verify the AI configuration feature and do not constitute a product or device regression.

## Team workspaces in 0.17

Apply the additive `team_accounts` migration and rebuild both browser entry points. Restart the API and all four workers together after checking for active jobs. Restarting invalidates temporary sessions and invitations. Create a fresh list in **Settings → Team access** and share new invitations privately. See [team access](TEAM_ACCESS.md) for role defaults, account setup and tests. Services need the same OS account, local database and access to the per-login Unix sockets.
