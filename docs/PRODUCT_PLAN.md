# Product plan

QA Studio is a browser workspace where testers collaborate with specialized AI agents across analysis, execution, automation and regression. Its purpose is to preserve business coverage and traceability, not merely produce passing tests.

This document records the agreed direction. [Architecture](ARCHITECTURE.md) distinguishes today's implementation from the intended hybrid system; [roadmap](ROADMAP.md) defines the remaining delivery gates.

## Users and deployment

- Initial team: 2–3 testers, including a QA lead.
- Initial platform: a web UI served by the owner's Mac. Testers should not need to install a separate client on their own machines.
- Current release: a local owner workspace and optional [Google Workspace or temporary team access](TEAM_ACCESS.md). The owner API binds to loopback. Public hosting and live OAuth validation remain pending.
- Target: a hybrid deployment with a shared control plane and local execution workers for browsers, mobile devices, Unity builds and AltTester.
- Product coverage: Web and Mobile/Unity. Web browser execution is implemented first; JM3 Mobile/Unity build preparation and device checks are implemented in 0.6; native suite orchestration remains planned.

## Agent responsibilities and agreed policies

| Agent             | Responsibilities                                                                                                                                             | Agreed behavior                                                                                                                                                                                                                                                                                                          |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Test Analysis     | Analyze user stories and acceptance criteria; identify contradictions and unanswered questions; create cases with ordered actions, data and expected results | Configurable autonomy. Continue clear scenarios while unresolved decisions remain visible. Manage questions and answers through the app and Flow.                                                                                                                                                                        |
| Test Executor     | Execute cases in source order; record observations and evidence; classify each step and the complete case                                                    | Continue after failure only where the flow permits. Block dependent steps. Prepare defects automatically, with publication only after tester approval. Collect verified DOM locators for Passed cases.                                                                                                                   |
| Test Automation   | Convert eligible Passed cases into maintainable tests grouped by function                                                                                    | Preserve business assertions and the approved flow. Repair technical issues automatically when allowed; request approval for business changes or test removal. Project-specific permissions govern approval. Use a separate branch, optional reviewed push and manual integration; do not create Pull Requests.          |
| Regression Runner | Prepare source/build/device prerequisites, execute and monitor regression, rerun failures and explain results                                                | QA-lead-only access. For the configured Unity workflow, branch from `qaAutomation` and merge `pre-release` into that branch. Start each platform as soon as it is ready. Monitor every five minutes; rerun with a configured limit; analyze failures after reruns; publish the final Flow report after QA lead approval. |

These are product requirements, not a claim that all four execution adapters already exist.

## UI and interaction

The interface uses English labels, a very pale green background and a darker green navigation sidebar. Each agent has its own conversation and recent history. Users select a project and can inspect source requirements, saved cases and integration status.

The target Regression Runner dashboard includes run ID, build, environment, executed/passed/failed/blocked counts and the actions **Start regression**, **Re-run failed tests** and **Analyze failed tests**. For web regression, select the environment before execution. The 0.5 managed web adapter implements these controls with server-side QA lead permission checks, isolated branch preparation, preserved attempts and monitoring. The 0.6 JM3 adapter adds build preparation and device/AltTester checks; native test execution/result ingestion and approved Flow publication remain pending; see [Regression Runner](REGRESSION_RUNNER.md).

The current Test Executor adds target URL, environment, tested build, browser sign-in preparation, plan review, execution history, per-step evidence and a downloadable report. A review is required for every generated browser plan in this increment; configurable per-project autonomy is future work.

## Source of truth and RAG

The agreed storage model is **Flow + PostgreSQL + vector retrieval from the MVP onward**:

- Flow is the intended authoritative source for user stories and the dedicated Test Management module.
- PostgreSQL stores application state, operational snapshots, case versions, attempts, approvals and audit records.
- Vector retrieval helps find relevant requirements and cases; it does not define case identity, permissions, ordering, business truth or execution verdicts.
- Exact IDs and revisions retrieve the complete authoritative case before execution. Similarity is not a replacement for that operation.
- Functional changes require a new verified execution before automation. Editorial changes should not invalidate an otherwise matching functional version.

Today, Flow issue reads are implemented, but the installed connector does not provide the needed Test Management write contract. Cases are therefore local drafts. Case search and incremental synchronization at thousands of cases are not complete. The current small-catalog search revalidates imported sources during search; the target design needs incremental synchronization, authorization-aware retrieval and a relevance/freshness benchmark.

## AI providers and accounts

The desired experience is **Auto** with a manual provider override. Codex CLI is connected for the local owner. The separate team chat listener accepts personal Codex device sign-in or an Anthropic API key for Claude.

Google authentication identifies a QA Studio user; it does not authorize AI consumption. A ChatGPT subscription is not treated as an API key or an API credit allocation. The current local Codex integration uses the owner's existing CLI login and never shares that connection with another QA Studio user. It does not purchase credits or silently fall back to a different provider.

The original preference was individual subscriptions. Business subscriptions and API access were also accepted for evaluation. Team provider access remains a decision gate: verify supported integration, attribution, current terms, limits and costs before implementation. No assumption is made that a Business subscription includes general-purpose API credits. Record the selected provider policy per project and user, with explicit usage limits.

## Results, approvals and publication

- An AI response is not execution evidence. A completed browser action alone is not a Passed step.
- Expected results must stay attached to the source case. A technical repair must not weaken an assertion to make the test pass.
- Failed steps remain Failed even if later independent steps pass. Missing prerequisites and unsupported operations are Blocked.
- The approved reporting destination is **Flow**, not Jira. Legacy Jira requirements may be read when needed; do not mirror reports there.
- Test execution itself does not authorize publication. Defect drafts need tester approval; regression reports need QA lead approval. Future publication must read back created reports, links and attachments.
- Existing Flow item descriptions must be preserved. Approved updates should use the supported workflow without silently replacing source requirements.

## Explicit delivery boundaries

The local pilot does not promise unattended multi-user execution, production-grade isolation, automated cleanup of arbitrary application data, autonomous repository changes, mobile execution or published reports. Before team rollout, complete the operational and authorization gates in the roadmap. Review browser evidence before sharing: input masking does not remove every possible piece of sensitive page content.

## Latest Git policy

The user changed the automation delivery policy to **no Pull Request**. Automation uses a separate branch, a configurable repository, explicit optional push and manual integration. This supersedes earlier PR-based descriptions.
