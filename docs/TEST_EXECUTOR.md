# Test Executor in story chat

Open an imported story, choose **Test Executor** and send `Execute the tests`, `Rulează testele` or `/run`. The command starts the current saved cases immediately. Cases marked **Needs clarification** remain excluded. Other chat messages request advice. When the story is idle, **Run this case again** creates an independent attempt for that unchanged case with fresh data and a reference to the earlier report. A case that has changed or needs clarification is ineligible for this shortcut. The separate reviewed-plan panel continues to execute exactly the plan the tester approved.

## How the worker acts

1. Verify owner access, project membership, target, case revision and functional fingerprint. Start a new browser context and capture the target build when available.
2. Recognize supported Wiki instructions using the saved action, data, expected outcome and previously completed events. The host can map an exact match directly to Playwright. For other steps Codex receives the current DOM, masked screenshot, original step, recent context, completed operations and diagnostics. The temporary viewport file is removed after each call. Avoid sensitive sites and data. Visible text can include personal information even when input values are masked.
3. Compile one action or up to eight actions at a time. Only the fixed Playwright operation names and numeric positions become JavaScript. The host holds the validated parameters, browser and credentials. Codex cannot supply JavaScript, shell commands, arbitrary API requests, file paths or credential values. Scripts exist in memory and end with the turn.
4. Check each target before dispatch. A label shared with a hidden list can be repaired when a single visible, editable role matches the same field. A rendered heading can be located by its exact text if the accessible name differs and the case does not require the accessibility semantics. Obstructed or ambiguous actions prompt a new observation and up to two corrections. The worker never replays a potentially completed write after an uncertain response. Successful actions remain recorded. Each step has a limit of 15 ordinary actions and 20 decision turns. The case deadline is ten minutes.
5. Ask for an independent coverage review of adaptive instructions against the original source step. A supported Wiki mapping checks the complete expected outcome against its known operation and assertion contract. An extra clause, mismatched literal or different completed event returns control to the adaptive reviewer. Both paths retain the original expected text and use the same execution permissions, browser checks and evidence capture. Only browser assertions and verified fixture operations supply observations. The model cannot award a verdict.
6. Inspect **Results and evidence** after the run. The JSON report contains the original case, plan, step observations, script counts, role actions, inventory and cleanup result. Review failed assertions and the corresponding screenshot before reporting a product defect. Preparation errors and inconclusive actions are Blocked. A test with a failed assertion remains Failed even if cleanup also fails. No external issue publication is performed.

## Reports

Open **Results and evidence** and choose **Download Excel** or **Run data (JSON)**. The two exports use the same records for test results, step results and Playwright mapping. The workbook requires the local Codex primary runtime with the spreadsheet package. The API runs its bundled Node executable in a private temporary directory and removes the files after generation. The JSON export works independently. Evidence references are authenticated paths on this QA Studio instance. Individual case downloads include the raw observations. Earlier runs may lack the identities of excluded cases or browser metadata. A rerun has a separate report and points back to the original execution. A dependent step that was never attempted displays as **Not run** while the raw record retains its dependency reason.

## Flow and Atlas Dev

The fixture adapter is limited to the local owner, project `FL` and the exact Flow Dev home URL. Configure the official Flow executable, the expected `FLOW_OWNER_UID` and dedicated QA accounts `QA_A` (editor) and `DEV_B` (reader) in the existing Intra-Hub environment. Never copy their secrets into a case. The owner connection provisions the isolated project. The QA actors perform the product actions in different browser contexts. Atlas sign-in follows the Flow Apps menu and accepts the expected confirmation only on Atlas Dev for that actor.

The first step can request setup using **Prepare**, **Set up**, **Provision** or **Create isolated**, a task or fixtures and aliases such as `T` or `T-EXAMPLE`. Specify literal page titles, optional section names, optional page contents, reader permissions and any existing manual or mention relationships. The validated proposal supports up to four tasks and eight pages. Unsupported setup remains a blocker. Other web projects use the ordinary adaptive browser loop without Flow access.

- Each case requiring a Flow project gets a unique one. If creation returns an uncertain response the worker checks the generated key, name and owner again without repeating the write. The worker checks the project identity, membership, task keys and the binding through the CLI. No description of an existing Flow item is changed.
- The Atlas adapter uses the QA session in memory to create owned spaces, parent pages for sections and child pages. It checks access as both users. A separate private space holds restricted pages. Since Flow binds a single space, absence of a private page alone cannot prove permission filtering.
- The worker can switch roles and open the Flow panel or full page, an Atlas page or its task links. It can insert a task chip through Edit and Update, verify persistence and inspect the automatic relationship. For a Tasks table it saves a single key through List of keys and checks the exact source after reload. For a relationship-only requirement on an initially unrelated page the worker also requires exactly one automatic link back to that task. If Atlas cannot display a row, the worker retains its warning. Any requirement to display or resolve a row still requires the actual task row. A generic manual relationship is prepared in Atlas and checked after reload. The generic operation is unavailable when the scenario calls for the Flow panel or full task view. Opening a Flow task records exact visible page links by task, role and view. The executor checks reader access again after saving a relationship. A setup action cannot replace the requested UI action in a business step.
- The worker records ownership in `.local/evidence/<execution-id>/inventory.json` before provisioning and updates it during cleanup. It checks the exact project, owner and trash identity before permanent removal and verifies project and issue absence. Atlas space deletion requires the matching ID, key, name and creator and is checked against the owner's membership query. Cleanup runs after success, failure, cancellation and partial setup. A failed cleanup prevents a Passed result. After a hard shutdown inspect that execution's inventory and current server state before any manual recovery. Never delete resources by prefix.
- A completed Passed run with verified cleanup can provide a [Test Automation](TEST_AUTOMATION.md) receipt. The report records the validated setup and the order of role operations and ordinary actions. Replay provisions fresh identities and checks the original assertions. An old recording that lacks this information requires a new execution.

### Isolated setup receipts

QA Studio verifies the exact member and role sets on each fresh Atlas space
and checks the returned watcher fields before adding a page. A receipt for
this check says `QA-only membership verified`. It establishes the initial
space membership only. It supplies no evidence about a mail server or
global notification configuration. When a test requires notification
suppression, a private space alone is insufficient and the case is blocked.
The isolated workflow can also block without launching Chromium if the
adapter lacks required data, actors, a deployment or an import environment.
These results retain a reason and the unexecuted dependent steps.

## Wiki fixtures and business steps

For a standalone case, begin with **Prepare isolated Wiki fixtures**. A numeric step prefix is supported. Use `Empty Atlas space` for an empty tree, or specify a page such as `Page "Review" with body "Initial notes" and no comments.` Name the editor, reader and required access in the setup. The local owner uses two distinct QA browser contexts. An ordinary page is published before the business steps. Request an unpublished draft explicitly when testing the first publication. To prepare a history, supply the exact first, second and third bodies in the setup and identify them as existing isolated versions. The host publishes each through the UI and verifies its revision number and body. A precondition requiring an unopened page uses a separate seeding session. The acting editor starts in the owned space and must follow the verified title link.

| Operation | What the executor verifies |
| --- | --- |
| Choose a template and create a page | Available options, exact selection, proposed title where applicable, editable title, registered page identity and persisted title after reopening. An empty document and named heading sections have separate checks. |
| Apply a starter structure | For a declared linked project, verify the project binding, administrator session and zero pages before inspecting the space controls. If no applicable command can be identified, the report records the menus inspected and a Blocked result. Manually creating individual pages cannot establish that the starter action worked. |
| Edit, publish, inspect and restore | Exact paragraphs in Edit, unchanged publication count for drafts, one new revision per Update, the body after reload, version checkboxes and the selected read-only body. Restoring the first version verifies the source text before confirmation and the resulting history after reload. |
| Comment on a page or fragment | Explicit unsent drafts, exact paragraph selection, quoted text and an editable composer, persistent comment links, author and displayed time. A highlighted quote must point to the saved comment after reload. Reply checks verify the parent and order. A side panel alone cannot establish a requirement for placement beneath the page. |
| Review synthetic markers | Match only explicitly supplied inert literals to exact, owned page titles and UI bodies. This operation cannot establish historical migration readiness. |
| Page and task index | Verify the owned task identity, both directions of the saved relationship, and the requested change in cardinality after publication. A stored reference does not prove chip rendering. |
| Task table | Reopen the published configuration with a fresh page and check its exact key selection. A rendered row test separately requires real rows and excludes control tasks. |
| Two editors | Explicit second-editor permission in the owned space, separate sessions, peer cursors and the complete text in each session after literal simultaneous insertions. |

For mixed Flow and Wiki cases, `Task T, title "Sample"` preserves the specified task title. A page with `one existing published mention of T` starts with that exact verified relationship. Keep later actions out of the setup. Missing deployment records, real recipient notifications, operational migrations and team sign-off cannot be inferred from synthetic fixture results.

## Session-specific Wiki connection checks

The connection adapter recognizes the isolated Author A and Colleague B setups in `tests/support/wiki-connection.ts`. It verifies separate QA sessions on the same owned page, the exact starting text and the declared permissions. A healthy browser connection alone cannot establish a visible online indicator. The offline check changes only the Playwright context for A and requires a visible loss-of-connection message while B remains online. Cleanup restores connectivity even on cancellation.

The one-minute example requires explicit editing rights for B and two different literal paragraphs. The executor records the separate texts and network states after each edit and at 5, 15, 30, 45 and 59 seconds. It requests reconnection in the 60th elapsed second and verifies both complete documents and peer cursors. Ambiguous timing, missing controls and unrecognized prerequisites stay Blocked. A normal page reload checks the published view. The executor does not press Update or reopen Edit to satisfy a reload check. Independent local persistence, a forced merge failure and a deliberately held reconnecting state require additional controls.

## Diagnosing Wiki relationships

For paired panel and full-page runs, name each task and its page in the setup and assign each one explicitly to its target view. The executor checks the same editor's Atlas controls, inspects the related pages area, hovers the existing link for removal, and opens the Add and More actions menus in each Flow view. It checks what the Link work item dialog accepts and closes it without submitting. When both the permission and the known Flow controls are verified, the report records a missing required action as a failed check with its task and view. Unknown layouts require further inspection. The executor never uses the Atlas control to replace a required Flow action.

If a reader was verified on the selected Flow tasks, and the exact published
key list shows the empty-result warning with zero rows, the required rows
failed to appear. The message alone cannot establish whether permissions or
lookup caused the problem. An unresolved loading state stays blocked.

Relative URL checks use the verified active Flow or Atlas origin. This does not grant navigation to another host.

The reader check compares restricted link destinations with an editor in the same Flow task view. If neither can see a private link, its absence cannot establish permission filtering. The scenario remains inconclusive unless another assertion already failed.

## Verification

Use a separate migrated PostgreSQL database for validation. Run `npm run build`, `npm test` and `npm run test:e2e`. The focused checks are `npx tsx --test tests/wiki-*.test.ts tests/adaptive.test.ts tests/live-browser.test.ts tests/executor.test.ts` and `npx tsx --test tests/e2e/wiki-*.test.ts tests/e2e/browser-chat.test.ts tests/e2e/executor-evidence.test.ts`. They cover script boundaries, role and ownership checks, cleanup failures, recovery, evidence, reload and outcome history. The browser tests use controlled targets. A live Dev check requires the configured owner and QA identities.
