# QA Studio

An English-language local QA workspace using the approved pale green design. Version 0.2 adds owner-only Codex CLI conversations to the application foundation. The full four-agent MVP remains in development.

## Run on this Mac

Open http://127.0.0.1:4310 and use the key in `.local/access-key.txt`. The key stays outside Git and logs.

Run `npm ci`, `npm run db:migrate`, `npm run build`, then `npm run local` from this directory. The launcher starts the dedicated PostgreSQL cluster on loopback port 55432 and the API and worker as separate processes. Logs and PID files are in `.local/`. Services survive closing the browser but do not automatically restart after reboot.

For a fresh installation, install PostgreSQL 17 and pgvector for that version, then run `npm run setup` before migration. On this Mac pgvector was compiled for PostgreSQL 17 because its Homebrew package targeted other versions. The dedicated database uses password authentication.

For development, stop the current API, set APP_ORIGIN to http://127.0.0.1:5173, run `npm run dev` and start `npm run worker` separately. Restore APP_ORIGIN to port 4310 for the built application.

## Implemented

- React/TypeScript UI for four agents, project navigation, connections and source/case management.
- Expiring local owner sessions, Google token-verification route, origin checks and server-side project roles.
- PostgreSQL persistence for messages, requests, events, source documents, case revisions and execution/approval schema.
- Transactional job creation with idempotency keys. A separate worker checks access again and records connection blockers.
- Personal Flow issue reads through the official CLI, verifying the owner identity before every read. Other users cannot inherit this connection.
- Local multilingual 384-dimensional embeddings and pgvector retrieval. Every indexed candidate is reread from Flow before search results are shown.
- Structured local case drafts, functional fingerprints and optimistic revision updates.
- Domain rules for verdict aggregation and automation eligibility.

## Configure Google

1. Create a dedicated Web OAuth client in a team-controlled Google Cloud project.
2. Register the exact JavaScript origin http://127.0.0.1:4310 for this local build.
3. Configure the consent screen and permitted test users.
4. Set the public Client ID as GOOGLE_CLIENT_ID in `.env`. The Google Identity Services button does not require a client secret.
5. Invite each account using `npx tsx scripts/invite.ts colleague@example.com FL tester` or the explicit project/role required.
6. Restart the API and verify sign-in. The server binds the verified Google subject to the invitation.

Google identifies the user. Flow and AI require separately authorized connections. Team access also requires an approved HTTPS deployment. The current server binds only to loopback.

Reference https://developers.google.com/identity/gsi/web/guides/verify-google-id-token

## Remaining integrations

| Capability            | Current state                   | Required next step                                                        |
| --------------------- | ------------------------------- | ------------------------------------------------------------------------- |
| AI chat               | Owner-only Codex CLI chat       | Authorized team access with user attribution and spending controls        |
| Flow Test Management  | Local drafts only               | Supported contract for cases, ordered steps, versions and writes          |
| Test Executor         | Advisory chat, no execution     | Versioned Flow cases and verified Playwright/AltTester execution adapters |
| Test Automation       | Eligibility rules only          | Execution evidence, business-coverage checks and repository adapter       |
| Regression Runner     | Lead-only page and request gate | Build/device adapters, scheduling, retries and result ingestion           |
| Approvals and reports | Schema prepared                 | Version-bound approval service, Flow publication and readback             |
| Team deployment       | Not enabled                     | Google client, invitations, personal connections and HTTPS                |
| RAG at scale          | Small catalog implementation    | Incremental sync and the retrieval benchmark at thousands of cases        |
| Operations            | Local launcher                  | Resource leases, recovery, backups, retention and launchd                 |

A blocked request is a connection status. It is never presented as an AI answer or a test verdict. This build does not run product tests, merge code or publish reports. Codex chat uses the signed-in local ChatGPT account and its configured allowance or credits.

## Verification

Run `npm test`, `npm run build` and `npm audit --omit=dev`. Tests create namespaced temporary local users/data and clean up only those records. Use a dedicated database in CI.

Coverage includes authentication, origin enforcement, roles, cross-user isolation, concurrent duplicate requests, access revocation and revision conflicts. Browser verification uses real local services and read-only Flow access.

## Secrets and deployment limits

`.env` and `.local/` remain outside Git, including the access key, database and model cache. Do not publish imported source content or raw conversations without review. The dedicated local database currently uses its schema owner. A restricted database runtime role and row-level security remain necessary before team rollout.

## Codex CLI integration

Set CODEX_LOCAL_ENABLED=true to enable the local owner's connection. CODEX_EXECUTABLE may override the installed CLI path. The process checks for ChatGPT login before each request. API billing credentials and application/database secrets are excluded from the child environment. The existing CLI authentication remains on the Mac.

Choose Auto or Codex CLI in any agent conversation. Only the owner account can use this connection. Each agent has separate project-scoped conversation history. Up to 20 recent messages, each bounded to 8,000 characters, are replayed into an ephemeral CLI turn. This is application-managed conversational context, not a shared CLI thread. Attach up to three imported Flow sources through the request API, or one through the UI. Sources are reread with the verified Flow identity before their content is sent to Codex. Exact intra-hub-dev.web.app/browse links in the current message are also resolved when they belong to the selected project.

The CLI runs with read-only sandboxing, shell/code-mode/browser/app and delegation features disabled, user configuration ignored and web search disabled. This increment provides advice and test-case drafting in chat. Execution, file changes and publication require the later adapters. Existing global CLI account settings still govern allowance and credits. The app does not set up an API key or buy credits.

The worker serializes requests, records running/completed/failed states, supports cancellation and enforces a three-minute timeout. Interrupted requests are never automatically replayed. Public events retain completion state, source revisions and numeric usage. Raw stderr, reasoning and tool payloads are not saved or returned. Responses use Markdown with tables and code blocks. Raw HTML and remote image rendering are disabled.

Verification includes 19 automated checks and live browser tests for real Codex responses, follow-up context and persistence. Live Flow-attached drafting and direct Flow links were verified in the browser. Google multi-user login and individual team provider connections remain pending.

References

- https://learn.chatgpt.com/docs/non-interactive-mode
- https://learn.chatgpt.com/docs/app-server
