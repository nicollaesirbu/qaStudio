# Test Automation — branch workflow (0.4)

The Test Automation panel turns the latest verified Passed browser execution into Playwright TypeScript tests. The destination repository is configurable per project for the local owner. **No Pull Request is created.** Committing, optional pushing and manual integration are separate actions.

## Workflow

1. Configure an absolute local repository path, its base branch and an optional HTTPS GitHub remote. An empty directory is initialized as a managed Playwright repository. Existing repositories must use the compatible `recorded-playwright-v1` adapter; arbitrary existing frameworks are rejected without modification.
2. Select a Passed execution and a functional category. The server checks current case identity/version, the latest attempt, every recorded action and assertion, and screenshot/DOM evidence on disk.
3. Codex recommends suitability, a functional category and risks. The test compiler—not the language model—copies the approved steps, data, assertions and locators into generated files. A recommendation does not authorize a business-rule change.
4. Review the source, data, coverage and recommendation. Confirm that the target and data support isolated repeated execution. Cases with shared server-side writes or unimplemented cleanup need a native fixture adapter before this confirmation is appropriate.
5. Validate generated TypeScript and run the selected case once independently and twice with two Playwright workers. Every result must pass without skips, retries or unexpected tests. This validates the generated selection, not a full product regression.
6. Commit the unchanged, validated files to the separate `automation/<job-id>` branch. The base branch is not changed.
7. Optionally review all generated source/data/provenance for publication and push only that branch to the configured GitHub remote. Remote branch readback must match the validated commit. No PR or merge is attempted.

## Generated structure

```text
tests/<functional-category>/<case-id>.spec.ts
src/test-data/<case-id>.ts
src/page_objects/recorded-page.ts
src/fixtures/test.ts
coverage/<case-id>.json
playwright.config.ts
package.json
package-lock.json
```

The spec contains the source step titles, business sequence and explicit assertion calls. Test data and recorded plans are separate from specs. Shared page objects own locators and browser operations. Fixtures provide fresh browser contexts and optional private authentication state. Coverage records source/execution/version identifiers, expected results, action/assertion counts and evidence digests. Original screenshots, DOM dumps, session state and raw conversations are not copied into Git.

Generated tests intentionally preserve the Executor plan rather than reinterpret natural-language requirements. The original plan's business coverage must have been reviewed; a Passed assertion does not independently prove that the source requirement was fully specified.

## Version and integrity gates

- Only a completed Passed browser execution with a matching Passed attempt for the current functional case version is eligible.
- A newer meaningful execution invalidates the older selection, even if that older result passed.
- Step count/order, expected text, performed actions, recorded locators and Passed assertions must match the approved plan.
- Required screenshot and DOM evidence must exist. DOM/assertion records must match saved results; file digests bind the job to the evidence used.
- Source/evidence eligibility is rechecked at workflow boundaries. Edited generated files or unexpected worktree changes block validation/commit; they are not silently accepted or repaired.
- An interrupted worker records an interrupted job and retains its worktree for inspection. It does not automatically replay Git or publication actions.
- Successful validation is tied to the exact generated file content. A Failed, skipped, retried, interrupted or empty run cannot unlock a commit.

## Repository configuration and isolation

The current adapter supports an empty destination or a compatible managed repository. It does not inject an additional framework into IntraHubAutomation or another existing project. Native repository adapters must preserve their own AGENTS.md, branch preparation, fixtures, category conventions, validation and cleanup requirements. IntraHubAutomation story changes require the established `start-story` workflow before any edits.

Generation creates a Git worktree under `.local/automation/worktrees/<job-id>` from the configured local base branch. Repository configuration is snapshotted per job; changing settings later does not retarget a previously approved job. No remote fetch or merge is silently performed. The user controls the base branch's integration state.

A new empty destination starts its own Git history. If an existing remote uses a different history, use a properly initialized compatible local checkout; do not assume the generated branch can be merged across unrelated roots. Push never forces an existing remote branch or changes the remote base branch.

All operations are owner-only for the current local pilot. Commands use fixed argument arrays rather than shell execution. Git hooks are disabled for managed operations, and database/application/API billing secrets are excluded from child environments. The existing owner's Git credentials are used only for an explicitly requested push.

## Local validation and artifacts

The application uses its installed Playwright/TypeScript tools for validation; a local ignored `node_modules` link makes the generated worktree runnable. The generated repository includes a lockfile and can be installed independently with `npm ci`.

Validation requires the exact Executor target and may reuse the owner's saved browser authentication for the same project/origin. Set `QA_TARGET_URL` and, when necessary, a private `QA_AUTH_STATE` when running the generated repository separately. The runtime configuration accepts `QA_SPEC` for a selected spec, `QA_REPORT_FILE` and `QA_OUTPUT_DIR` for attempt-specific output, and `EXECUTOR_BROWSER_CHANNEL` for Chrome.

Private JSON reports live under `.local/automation/artifacts/<job-id>/` and can be read through the authenticated panel links. This increment does not implement automatic server-resource provisioning/cleanup, generalized automatic repair, business-case updates, test deletion or regression-suite maintenance. Those remain separate adapters and approval policies.

## State machine

```mermaid
flowchart LR
    Queued --> Generating
    Generating --> Ready
    Ready -->|Review and authorize validation| Validating
    Validating --> Validated
    Validated -->|Commit| Committing
    Committing --> Committed
    Committed -->|Optional reviewed push| Pushing
    Pushing --> Pushed
```

Queue states also exist before validation, commit and push. Failures become Blocked; cancellation and worker interruption preserve local artifacts. During a Git commit or push, wait for the operation/readback before acting again, since an external effect may already have occurred.

## Verification recorded for 0.4

31 automated tests passed, including a real executor-to-generated-test integration. The UI was separately verified with a synthetic local form: real Codex planning and recommendation, three Passed executor steps, generated TypeScript, one independent Passed run, two Passed repeated parallel runs, a branch-only commit and persistence after reload. The base branch was unchanged. Synthetic verification resources were removed after exporting local evidence. No Pull Request was created. The optional generated-branch GitHub push path was not exercised against a target automation repository during this fixture check.
