# QA Studio implementation requirements

## Application version

Increment the application version once for each new implementation, including
features, fixes, UI and backend changes, and refactors. Record the starting
version from `package.json`. When continuing an implementation, reuse its
increment through revisions, test runs and commits. Documentation-only edits
leave the application version unchanged.

Before the final build and tests, follow the [versioning steps](docs/LOCAL_DEVELOPMENT.md#application-version).
Use a minor increment for new functionality and a patch increment for fixes,
polish and refactors. Include both `package.json` and `package-lock.json` with
the implementation. Verify that the new version is higher than the starting
version and matches in both files, the UI and `/api/config`. Report the old
and new versions with the test results.

## Testing requirements

Every QA Studio implementation requires both automated unit tests and automated
end-to-end (E2E) tests. This includes features, bug fixes, UI and backend
changes, and refactors. Keep the tests in this repository alongside the change.
Extend existing coverage where needed. For unchanged behavior, identify and
rerun the tests that already cover it.

- **Unit tests** exercise the affected logic in isolation. Assert the expected
  behavior for the main case and relevant boundaries, validation or errors.
- **E2E tests** exercise QA Studio from the user's perspective. Use a real
  browser, perform the relevant actions through the UI and assert the visible
  outcome. For backend changes, follow the affected workflow through to the
  result the user sees. Check persistence after reopening or reloading when
  applicable. Cover relevant error and recovery paths.

For example, when changing AI Configuration, unit-test how an agent inherits
or overrides the global model. In the E2E test, open Settings, change one
agent's model, save, reload and verify that agent's selection and the
unchanged selection of another agent.

Use isolated test data and clean it up. API setup and controlled external
dependencies are allowed. Keep the behavior under test in the real QA Studio
flow. Manual checks, API assertions alone, temporary local scripts and tests
generated for other products cannot satisfy the automated E2E requirement.

Run both levels on the final code before marking the implementation complete.
Document how to rerun the tests and report the commands, scenarios and results
separately for unit and E2E coverage. If required coverage is missing or a
required test fails, is skipped or is blocked, report the gap and leave
verification incomplete until both levels pass.

## Automatic commit and push

The user authorizes automatic commit and push to `origin/main` after each
QA Studio implementation when all unit and E2E tests pass on the final code.
Complete publication in the same task without asking for another confirmation.
Work on `main` without a pull request unless the user changes the delivery target.

1. Complete the version increment and required checks. Run the full unit and
   E2E suites on the final implementation. Require successful commands and a
   passing result for every discovered test. Failed, skipped, blocked,
   interrupted or unexecuted tests leave automatic publication pending.
2. Fetch `origin/main` and verify the local branch is `main`. If the remote has
   advanced, integrate its changes while preserving unrelated work and rerun
   validation on the resulting code before publication. Use a normal push.
3. Review the diff and stage only this implementation's code, tests,
   documentation and version files. Exclude credentials, local state and
   unrelated edits. Commit with a descriptive message and run
   `git push origin main`.
4. Verify that the remote `main` points to the published commit. Report its SHA,
   link, application version and unit/E2E results. If a network result is
   uncertain, inspect remote state before retrying. If publication remains
   blocked, report the exact remaining step.

When resuming, check whether the implementation has already been committed
or pushed and complete only the remaining steps.
