# Mobile / Unity preparation (0.6)

QA Studio integrates the existing JM3 regression-preparation orchestrator rather than replacing Unity, signing, Remote publication or AltTester safety checks. The integration was inspected against `avantajgames/jb-match3` branch `qaAutomation`, commit `456053f903a1ba232115a7c0e3e09b338c53b823`. The framework checkout is an external dependency; its game sources and tests are not copied into QA Studio or modified by this increment.

Source contracts: [preparation orchestrator](https://github.com/avantajgames/jb-match3/blob/456053f903a1ba232115a7c0e3e09b338c53b823/JM3Autotests/scripts/regression-preparation/orchestrator.mjs), [build guide](https://github.com/avantajgames/jb-match3/blob/456053f903a1ba232115a7c0e3e09b338c53b823/JM3Autotests/ALTTESTER_BUILD_GUIDE.md), [test authoring and device rules](https://github.com/avantajgames/jb-match3/blob/456053f903a1ba232115a7c0e3e09b338c53b823/JM3Autotests/ALTTESTER_TEST_AUTHORING.md). Access to that private repository is required.

## Configure and inspect

Open **Regression Runner → Mobile / Unity** as the local owner with the project's QA lead role. Save a trusted, dedicated local `jb-match3` checkout root, remote, base branch and source branch. Defaults are `origin`, `qaAutomation` and `pre-release`. The selected checkout must contain the supported `JM3Autotests` scripts, installed npm dependencies, .NET 8 and its pinned Unity version with Android/iOS modules. The current framework requires Node 24 and macOS/Xcode.

Optional UI overrides select the Unity executable and the current Mac LAN host embedded in iOS builds. Empty overrides retain existing framework configuration. The framework validates that host against the active LAN before building and publishing; a stale host blocks readiness. The AltTester port is shared with build configuration; Android's standard loopback plus ADB reverse policy remains unchanged.

Machine settings stay in the framework's ignored files:

- `JM3Autotests/.codex-build/regression-preparation/local-settings.json`: supported Unity, host and signing overrides.
- `JM3Autotests/JM3Autotests/appsettings.local.json`: runtime/device/WDA configuration.
- `JM3Autotests/JM3Autotests/remote.env`: Cloudflare credentials, or the existing supported credentials-file override.

Do not enter credentials into QA Studio. It accepts configuration paths and non-secret selections, not signing secrets or R2 keys. An allowlisted child environment excludes application/database/provider credentials and forces standard **Remote** content. Existing supported `JM3_AUTOMATION_*` machine overrides are passed through. `ALTTESTER_EXECUTABLE` optionally selects the installed CLI; it otherwise resolves from the local owner's `.alttester/CLI/alttester` installation.

**Check build prerequisites** invokes the real orchestrator in dry-run mode. It checks checkout/submodules, Unity version/modules, Android tooling, .NET, Xcode, CocoaPods, signing identity availability, disk space and iOS LAN host. QA Studio also validates the ignored runtime JSON, permanent build-path policy and WDA base identifier/signing configuration. This checks configuration, not whether a provisioning profile will successfully sign a new app. It fetches nothing and starts no Unity build, publication or device test.

## Prepare Android and signed iOS

Review the checkbox describing the concrete effects, then choose **Prepare Android and iOS builds**. The operation:

1. Queues an immutable owner/project configuration and request.
2. Uses the framework to fetch remote refs, record exact input SHAs and switch the selected dedicated checkout to `qa-studio/mobile-<job-id>` with the requested merge. This differs from the web adapter's isolated worktree: the configured native checkout's current branch changes. Source branch pointers remain intact.
3. Preserves the framework's complete .NET, Unit, Contract and Node gates. Conflicts and failed gates remain blockers; QA Studio does not resolve them with blanket choices or weaken tests.
4. Delegates Android and signed iOS builds to the framework's separate persistent clones. The existing source/dependency identity checks, production-symbol safeguards, host gates, signing verification and build-mutation policy remain authoritative.
5. Delegates matching Cloudflare publication/CDN verification, scoped retention and permanent artifact placement to the framework. Each validated platform is reported independently, without waiting for its peer.
6. Saves the preparation ID, Git pins, checks, gate counts, platform state, version/revision, build token, content identity and artifact paths. A failed peer does not erase an already released platform; framework invalidation is reflected in subsequent snapshots.

Standard artifact locations are relative to the selected checkout:

| Platform | Permanent artifact                                                                         |
| -------- | ------------------------------------------------------------------------------------------ |
| Android  | `JollyMatch/Builds/Autotests/AltTester-Level1Start.apk`                                    |
| iOS      | `JollyMatch/Builds/Autotests/iOS/DerivedData/Build/Products/Debug-iphoneos/JollyMatch.app` |

An Xcode export alone is never marked ready. iOS readiness requires the signed receipt and the framework's artifact/publication checks. Legacy Baked artifacts cannot satisfy this adapter's ready state. The operation neither pushes branches nor creates Pull Requests.

## Device and AltTester checks

**Check devices and AltTester** uses the repository's device-selection code with interactive prompts disabled:

- Android: records ADB inventory, selects the configured/sole healthy device, and verifies physical-device status. Disconnected, unauthorized, offline, ambiguous or emulator selections block the check.
- iOS: intersects physical CoreDevice inventory with usbmuxd USB presence, verifies device details and rechecks the selected UDID. Network-only, simulator and ambiguous selections are not silently accepted. Enter an explicit UDID when multiple devices are attached.
- WDA: validates configuration only. This action does not start Appium/WDA, provision a profile, certify Developer Mode or accept trust/permission dialogs.
- AltTester: calls `alttester apps` against the configured host/port/TLS. Server reachability and app registration are distinct from a live driver connection. Select current registration IDs that belong to the intended devices; IDs may change after a game restart.
- For a selected registration with the matching platform, the adapter creates a unique temporary CLI session, connects to that exact app ID, reads its current scene and disconnects only its own session. Android/iOS probes are sequential. A failed cleanup blocks probe success; the session has a 30-second idle timeout. Existing Inspector/runner sessions are never disconnected.

These checks do not install, uninstall, launch the game, change ADB reverse mappings, load scenes or mutate gameplay. A hardware selection and a selected app registration are reported separately; QA Studio does not infer their physical association. No registered game means the driver probe remains Blocked even when the AltTester server is reachable. Probe results are snapshots at the recorded time, not an ongoing connection guarantee.

## Dashboard, monitoring and recovery

Mobile and web have separate panels. Mobile build readiness is not included in web Passed/Failed counters and is not a test execution verdict. Android and iOS cards show their independent states and verified artifact metadata. Check results, blockers, monitor events and a JSON export persist across reloads. Recent mobile observations are also available to the Codex regression conversation.

A separate `mobile-service.ts` process runs one build workflow and one check operation concurrently. Database locks serialize claims in each lane. The repository retains its own cross-process preparation/artifact/platform leases; the application does not bypass them. One-second heartbeats and persisted five-minute observations are separate from the UI's 2.5-second refresh. A 15-second timer processes due monitoring deadlines. Monitoring intervals are not hard real-time guarantees.

Cancellation signals the bridge and allows the framework to stop its owned process groups, restore build state and release leases. QA Studio does not kill unrelated Unity processes or remove uncertain locks. Cleanup can take time; the UI stays Cancelling until the bridge returns. A lost worker becomes Interrupted after the 30-second heartbeat window and is never replayed automatically. Framework checkpoints/leases remain authoritative if descendants survived a crash.

**Resume recorded preparation** requires the review checkbox again and passes the same preparation ID and saved configuration to the orchestrator. It revalidates frozen inputs and retries only what the framework permits. For conflicts, use the framework's documented resolution file and resume workflow in the dedicated checkout; the UI does not author conflict resolutions. Source repairs require a new preparation. An interrupted owned build may need the framework's explicit recovery procedure before resume; never delete its journals to force readiness.

## Handoff and current boundaries

After a platform is released and runtime/WDA configuration passes, its card displays the verified `test:prepared-regression` command. Run it from that checkout's `JM3Autotests` directory after confirming the target device and accepting FreshRun's app uninstall/local-data reset. Android and iOS commands can be started separately using the framework's platform leases; the shared-backend TeamOffer lease remains intact. The iOS-only omission rules remain the framework's responsibility.

Version 0.7 adds **Start mobile regression**, native result/evidence ingestion and Failed-fixture reruns directly in this panel. See [Native regression](NATIVE_REGRESSION.md) for selection, FreshRun review, per-attempt history and recovery. Version 0.8 adds [native AI failure analysis](NATIVE_FAILURE_ANALYSIS.md) after reruns and from the dashboard. Existing web execution/reruns remain operational. No Flow or Jira reports are published.

## Verification

The 0.6 preparation increment was verified with 49 automated tests. Added tests cover review/input validation, environment isolation, independent platform projection, refusal of unsigned/Legacy readiness, exact AltTester sessions and cleanup failure, real child-process protocol/cancellation, worker checkpoint/resume behavior, permission revocation, report isolation and persisted 300-second monitoring. Build pipeline success/failure tests use synthetic adapter fixtures; they do not claim successful Unity or signed player builds.

Live verification against the inspected JM3 checkout exercised the real prerequisite and device code through the UI: all 27 build/runtime configuration checks passed after selecting the installed Unity and verified LAN host; a physical USB iPhone and WDA configuration were found, Android was unavailable, and the AltTester server had zero registered games. The UI correctly retained a Blocked device check. Report download, reload persistence, the build review gate, web/mobile switching and unchanged framework HEAD/branch were checked. No Unity build, signing, Cloudflare publication, app reset or device regression was performed for this implementation verification.
