# Native AI failure analysis

Version 0.8 analyzes Mobile/Unity regression failures with the local owner's existing Codex CLI connection. It uses persisted native results, imported log excerpts and supported screenshots. It does not execute a regression, edit assertions, repair tests or publish to Flow/Jira.

## Automatic and manual triggers

A terminal native execution with observed Failed history queues analysis after its final automatic rerun. This includes tests that recovered on rerun. A terminal infrastructure-blocked run can be analyzed when it contains an observed failure; clean Passed runs do not consume AI allowance. Cancelled/interrupted executions are not automatically analyzed, but their saved failures can be reviewed manually.

**Analyze failed tests** is available when execution and reruns have stopped and Failed history exists. It schedules a new analysis, using the same logic as automatic analysis. Repeated requests with the same request key are idempotent; an already queued/running analysis is reused. A completed analysis may be requested again explicitly, consuming a new CLI turn. Failed/unavailable analyses are never automatically retried.

The native service serializes AI work separately from its independent Android/iOS execution lanes. Closing the browser does not stop analysis. Cancellation and a 30-second stale-heartbeat recovery window apply to AI work only; device results remain unchanged. Provider requests retain the existing three-minute CLI timeout and no silent provider/API fallback.

## Inputs, images and limits

Every analysis freezes its run/platform/build identity, ordered attempts, observed results and evidence manifest. It is bound to the last attempt ordinal. Context includes up to 30 affected tests, prioritizing unresolved Failed cases over recovered cases. Each selected test retains its first failed observation and up to three recent observations; omitted history is counted. Result detail has a 65,000-character budget.

Evidence is resolved exclusively from the run's copied manifest under `.local/native-evidence`. Files outside the attempt directory, symlinks, missing files and unsupported content cannot be read. Logs are read with bounded head/tail windows and redacted before inclusion. Up to 8,000 characters per text file and 48,000 characters overall are included, retaining the end of long logs. These excerpts are shown in the UI and include a digest for traceability; the digest describes the supplied excerpt, not the complete source file.

Up to four valid PNG/JPEG screenshots are staged as private copies and attached using Codex CLI's `--image` option. Limits are 5 MiB/image and 10 MiB combined. Images are numbered and mapped to persisted evidence IDs. Image contents are not automatically redacted. Text redaction handles common credential/header formats but is best effort, not a general data-loss-prevention guarantee. Use test accounts and suitable QA evidence.

Video content is **not inspected**. Video references, rejected/missing files and budget exclusions are labeled explicitly. Up to 300 result/evidence source entries are listed; omitted references and tests are counted. The AI sees only the bounded supplied context and attached images, not the repository, devices or arbitrary local files.

## Output contract and evidence

Codex receives untrusted evidence as data and is instructed to separate facts from hypotheses, preserve business assertions and avoid claiming a confirmed defect without requirements. Tools, shell execution, browser access and web search remain disabled through the existing CLI adapter.

The final response must be JSON with a summary and one finding for each included test. Each finding contains a classification, confidence, observed facts, a possible cause, suggested checks and source references. Allowed classifications are suspected product issue, test automation, environment and insufficient evidence. No internal reasoning transcript or tool output is stored or displayed.

The server rejects malformed output, missing/duplicate/unrelated test identities, invented source IDs, references to evidence that was not supplied and findings without their own observed-result citation. Evidence URLs in the UI are constructed by the server's stored IDs; the model cannot supply arbitrary download paths. A valid citation proves the source exists and was supplied, not that the model's interpretation is correct.

The dashboard shows coverage, unavailable evidence, text excerpts, image references, usage and analysis history. Source downloads retain the native run's owner/project-lead checks. The JSON regression export also includes analysis history and bounded input context. All AI conclusions are advisory; regression counts, Passed/Failed verdicts and business requirements are never rewritten from the response.

## Revision, permissions and recovery

Only the local Mac owner's QA lead connection can request this analysis in the current pilot. The worker rechecks active user membership and revision before input collection, before invoking Codex, during the heartbeat and before saving the result. Credentials stay in the existing local CLI login; database/provider API credentials are not inherited by the process.

A newly requested rerun supersedes queued/running analysis. Late results cannot become the current analysis. Previously completed analyses remain visible with their attempt revision and are labeled outdated when a newer execution exists. Cancelling analysis only cancels the AI work; it does not cancel a device run or erase prior results.

Unavailable CLI access, provider failure, malformed output and interruption are explicit analysis states. No passing diagnosis is inferred on failure. Stale active analysis is marked Interrupted without replay. Temporary image copies are cleaned after normal success/failure; hard crashes may require operator cleanup of orphan staging directories.

## Verification

77 automated tests cover the full application, including new analysis scheduling after the final retry, recovered cases, no-op clean runs, manual idempotency, owner isolation, permission revocation, cancellation, stale recovery, rerun supersession, output-reference validation, image confinement, text redaction and bounded log tails.

A live synthetic UI regression used the actual JM3 TRX parser and two real Codex calls: one automatic and one from **Analyze failed tests**. Both received saved log excerpts and two imported screenshots, produced validated citations, persisted after reload and left the regression verdict Failed. The screenshots described the synthetic QA Studio fixture rather than gameplay; Codex correctly treated the available evidence as insufficient to confirm a product defect. No physical device reset/regression, code repair or external report publication occurred.
