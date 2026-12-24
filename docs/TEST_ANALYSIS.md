# Test Analysis

Open an imported Flow item in **Test Analysis**, choose **Excel workbook (.xlsx)** or **CSV**, then ask the agent to generate cases or review coverage. Both formats save local drafts. Both downloads remain available for existing cases. Flow Test Management publication is unavailable.

## Designing and reviewing cases

QA Studio reads the selected item again through the signed-in user's Flow connection. The agent receives the title, revision, up to 20,000 characters of the description and the current story conversation. For a structured analysis request it also receives saved case details, including ordered actions, inputs and outcomes. The worker scopes the query by user, project and story and checks case revisions before adding context. It includes up to 100 recent cases within 48,000 serialized characters, omits whole cases that do not fit and supplies an omission count. It redacts common credentials and email addresses in that case context. Keep credentials and private personal data out of cases, source material and messages.

Ask for one testable behavior per case. Name independent starting conditions, test roles and synthetic inputs. Keep business actions separate from setup. The agent should distinguish an unresolved expected result from an unavailable environment. **Needs clarification** excludes a case from story execution until a reviewer resolves the question. Editing a case or changing its flag does not manufacture a verdict.

The worker validates the response structure before saving any cases. It ignores exact repetitions of already saved steps in the same story, even when the title changes, and keeps the original case identity. Review paraphrases and substantive changes separately. Generated cases store the verified Flow revision, a matched source excerpt, any open decision and the original functional hash. A supplied excerpt that cannot be matched triggers clarification. Presence of an excerpt alone does not demonstrate adequate coverage.

## Confirm a criterion after a case edit

Changing steps or their data removes the original citation from current coverage. To restore a valid link, the local owner opens **Test Analysis**, expands the edited case, and compares the entire procedure with the original excerpt and the imported acceptance criterion. Select **Confirm criterion for v…** only if that revision still tests the quoted requirement. Reopening the case shows **Manually confirmed**. Closing the case, saving the edit, clearing a flag or running an agent never confirms a changed procedure.

The action appears only for a changed functional hash with no pending clarification and one exact occurrence of the original excerpt in a recognized acceptance list from the same imported source revision. A changed source, a quote from an example or a missing original citation requires a new analysis or a separate review. The action does not assign a new criterion. Any later edit to a confirmed case requires another review, even when the edited functional hash stays the same. Returning to the exact original procedure uses its original citation.

The local owner can also inspect `GET /api/projects/:project/cases/:id/criterion` and submit a `POST` to the same path after review. Send only `caseId`, `revision`, `functionalHash`, `sourceId`, `sourceRevision`, `criterion` from the returned review plus `confirm: true`. Ineligible cases return a null review. Stale confirmations fail with HTTP 409. The server locks the owned case and source, recomputes the step hash and verifies the exact excerpt. The audit entry records the actor, time, case ID, revision, original and current hashes, and a digest of the source and criterion. Repeating the same confirmation returns the existing receipt. No case, source, verdict or execution record changes. Team workspaces cannot access this action.

Review and Excel use the imported snapshot. Reimport if Flow has changed. Before including a manually confirmed citation in saved-case context, the worker also checks the freshly read Flow revision and the matching acceptance item. When the fresh source cannot corroborate the mapping, the agent still receives the saved procedure without the citation.

## Excel report

Choose **Download Excel** to export that user's current saved cases for the item. The download reflects one database snapshot. It does not reread Flow. Reimport a changed source before comparing revisions.

| Tab          | What to review                                                                                                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Coverage     | Scenario titles, design readiness, verified excerpts, open decisions and case and step totals                                                                                                |
| Steps        | Ordered actions, test data and expected outcomes, with one row per step                                                                                                                      |
| Traceability | Flow link and imported revision, the revision used to design each case, current case revision, full case ID, original and current functional hashes, and any manual confirmation time in UTC |
| Requirements | When the imported description contains a recognized flat HTML acceptance list, its criteria in source order and the cases quoting each one                                                   |

The short labels link the tabs. Use the full case ID and hash to join an execution report. Earlier or manually created drafts may show **Not captured**. When steps change, review the new version against the requirement before using an older citation. The Requirements tab links unchanged or explicitly confirmed cases only when the imported revision matches the recorded source revision and the excerpt matches a single list item. **Review mapping** indicates missing or ambiguous traceability. Review steps and related context, including examples outside the list, before concluding that a test is missing.

Excel uses the bundled Codex primary spreadsheet runtime. QA Studio builds and reopens the workbook in a private temporary directory, checks the saved rows and totals, and removes the temporary files. If Excel export is unavailable, download CSV or restore the runtime and retry. The execution report remains separate. To run eligible cases in the browser, see [Test Executor](TEST_EXECUTOR.md).

## Verification

Use a separate migrated database and run `npm run build` first. Run `npx tsx --test tests/analysis-report.test.ts tests/test-analysis.test.ts` for validation, scoping, mappings and CSV compatibility. Run `npx tsx --test tests/e2e/analysis-report.test.ts tests/e2e/test-analysis.test.ts tests/e2e/chat-context.test.ts` for browser coverage of generation, persistence, failed export recovery, duplicate handling, owner confirmation, stale revision rejection and conversation isolation. The browser tests use controlled Flow and model responses, real application services and disposable databases.
