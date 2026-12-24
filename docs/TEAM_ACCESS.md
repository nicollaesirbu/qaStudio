# Team access

QA Studio uses the same application for the local owner and invited testers. The owner API remains on loopback at 127.0.0.1:4310. Use a trusted host. The Google and temporary invitation modes are mutually exclusive.

## Google Workspace

Version 0.18 supports a separate team address with a single **Sign in with Google** button. Only approved members of the avantajprim.com organization can enter. Hosting and the Google Cloud client are separate setup steps.

1. Once an HTTPS address is approved, create a dedicated **Web application** OAuth client under [Google Auth Platform](https://console.cloud.google.com/auth/clients). Configure branding and audience for company users. Add the exact team origin to **Authorized JavaScript origins**. See [Google setup](https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid).
2. Set `TEAM_ORIGIN` to the exact HTTPS origin without a path or trailing slash and `GOOGLE_CLIENT_ID` to the public client ID in the private host environment. No client secret is needed. Leave `APP_ORIGIN` at the local owner origin. Leaving `TEAM_ORIGIN` empty keeps the temporary pilot available.
3. Apply `npm run db:migrate`, build and restart the API when idle. A new listener runs on `127.0.0.1:4311` for Google team traffic. Only this listener belongs behind the approved HTTPS endpoint, preserving the original Host and Origin. Never expose the owner API on port 4310. No public endpoint is provisioned by these steps.
4. On the Mac, use the local owner key, then **Settings → Team access → Roles and permissions**. Review existing grants before opening access. Save each authorized email with a role in at least one project. Existing approved team accounts retain their data and roles. Give colleagues the team URL. No invitation code is needed.
5. Test with an approved Google Workspace account and a denied account. Check the assigned projects and sign out. Google sign-in provides identity only. Connect Flow and one AI provider separately under **Connections**.

The server [verifies the Google ID token](https://developers.google.com/identity/gsi/web/guides/verify-google-id-token) against the configured client, checks a one-use browser challenge, requires verified email and the exact Workspace domain `avantajprim.com`, and pins the Google subject to the existing team account. The application keeps one active session per member. A new sign-in replaces the previous one. Each session expires eight hours after login. Sign-out or removing all project roles revokes it.

The Secure, HttpOnly browser cookie and its server-side digest allow a member to resume after an API restart on the same origin and client before expiry. The database stores no Google credential or provider key. Reconnect personal AI and Flow accounts after a restart. Unsent edits are local to the tab. A new API version can interrupt a running action.

Run `npx tsx --test tests/team-google.test.ts tests/e2e/team-google.test.ts` after preparing an isolated database and building. The tests use a controlled Google identity and a real browser. They cover rejection, owner approval, role restrictions, session recovery, expiry, sign-out and revocation. Live Google acceptance requires the registered client and origin.

## Roles and permissions

Open **Settings → Team access → Roles and permissions**. Select a member or enter their email. Choose a role for FL and JM3 separately and save. Saving roles does not send an invitation or change the Cloudflare list. Existing settings survive a new tunnel. New addresses start as Tester in both projects with host operations off.

| Role | Access |
| --- | --- |
| No access | Project is hidden. Choose this on both projects to block all project actions. |
| Viewer | Read personal project history, cases and existing browser results. |
| Tester | Viewer access plus story import, search, draft editing and agent conversations. |
| QA Lead | Tester access plus regression chat and eligibility for web and mobile regression. |

Browser execution and automation are separate opt-ins for testers and leads. Web regression and JM3 mobile operations require QA Lead and their own checkboxes. Access is checked on the server and by workers. Open tabs refresh permissions within a few seconds and clear unsent drafts on permission changes. Revocation cannot undo an operation already performed.

- Browser runs use the host-configured project target. Story tests may use dedicated QA actors. A tester's verified Flow identity provisions and removes owned fixtures. Existing browser sessions and interactive Mac login stay local.
- Automation uses an isolated generated repository for each user and project. In Test Automation, choose **Create personal repository**. Validate and commit the generated branch. In Regression Runner, save that branch as the regression base. Remote Git push and arbitrary filesystem paths are unavailable to guests.
- Mobile access can modify the host's configured checkout, publish Remote content, run signed builds and reset configured devices. Review these consequences before granting access. The owner configures the JM3 checkout and exact device IDs locally. Each tester uses preparations from their own history.
- Owner settings, tunnel management and the owner's AI model configuration stay local. Tester sessions use their own provider defaults. The same project name opens separate histories per user. Joining does not copy the owner's stories, credentials or evidence.

## Temporary invitation mode

1. Install cloudflared 2026.9.2 or newer on the host. Check that `cloudflared tunnel --help` includes `--allowed-mail`. Use the built application with the local API on 127.0.0.1. Keep the Mac awake and online.
2. Open **Settings → Team access** as the local owner. Enter one to ten individual tester emails and select **Start private tunnel**. Wildcards and duplicates are rejected. Cloudflare receives the allowlist. No invitations are sent by QA Studio.
3. Send the HTTPS address and each person's own invitation code privately. Do not send the local owner key. The code disappears from Settings once redeemed. Cloudflare checks that visitors control an allowed mailbox. QA Studio separately checks the invited email and its one-use code. The two checks are independent. Treat the code as a secret and do not forward it to another invited user.
4. Select **Stop tunnel** to revoke every invitation and session. Restart to change the list or reissue codes. Every start has a new URL. Sharing ends after eight hours, on connector exit or when the API stops. Closing the owner tab leaves the tunnel running.

Cloudflare [Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) have no uptime guarantee. DNS may take time to propagate. If startup fails, check the network, CLI version and outbound Cloudflare connectivity. Never remove email protection to troubleshoot. There is no public fallback. Leave the tunnel off when idle.

## Personal connections

In temporary mode, enter the invited email and QA Studio code after Cloudflare checks the email. In Google mode, use your approved company account. In **Connections**, choose one AI provider and connect Flow separately.

- **Codex** uses the [official device code flow](https://developers.openai.com/codex/auth/). Enable it in ChatGPT security settings or ask the workspace administrator. Select **Connect Codex**, follow the link to auth.openai.com and enter the code shown for this session. Never give the code to another person. The CLI uses its default model and your own allowance.
- **Claude API** uses a personal Anthropic Console API key with access to Claude Sonnet 4.6. QA Studio checks model access before sending a prompt. Messages incur separate API usage charges. A Claude.ai password, session token or subscription is not a key. See [Anthropic credential rules](https://code.claude.com/docs/en/legal-and-compliance).

The Codex card shows the setup steps in English. Expand **How to finish signing in** to preview the rest. Once the device code appears, the remaining steps and the OpenAI link appear automatically. Wait for **Codex · Connected** before sending a message.

For **Flow**, create a [personal API token](https://intra-hub-dev.web.app/settings?section=api-tokens) using the invited email and enter it only in **Connections → Flow**. The host runs the official CLI with an isolated environment. The identity must match the invitation and the verified UID. For imports, search and story prompts, QA Studio verifies the pinned UID and email with the official CLI before reading only the requested issue through the Flow Dev API. Supported QA fixture operations use the same personal identity. If Flow denies an issue, verify access with that account in Flow. Reconnect only when the token or account verification fails. Report publication remains unavailable.

Open **User stories → Add story** to import a Flow issue. Choose a testing stage or open an agent from the sidebar. **Clear Context** archives a conversation. **Disconnect AI** or **Disconnect Flow** ends that connection. **Sign out** ends the session. Temporary mode requires a fresh invitation. Saved project work, including messages, requirements, results and evidence, persists on the host across sign-outs. Remove sensitive information before submitting it.

### Temporary tunnel connection status

Version 0.16.2 opens a secure WebSocket on the email-protected team hostname as soon as the page loads. **Live connection** means that the channel is open. The invitation, provider and agent checks still apply. The page uses an HttpOnly, Secure, host-only cookie. A new browser has 15 minutes to redeem an invitation before it must reload. Each connection lasts up to four hours and closes when sharing stops. New connections require the Cloudflare handshake again. Sessions and sharing still end with the tunnel.

**HTTPS only** means the browser could not establish a WebSocket. The original email-protected HTTP routes remain available, but short-lived Cloudflare sessions may interrupt them. See [Cloudflare issue 1752](https://github.com/cloudflare/cloudflared/issues/1752) and [Cloudflare WebSockets](https://developers.cloudflare.com/network/websockets/). **Disconnected** means the channel closed. The next request attempts to reconnect. No in-flight message or login is automatically sent again.

### If Cloudflare asks for verification again

Keep the original tab open. Select **Verify email in a new tab** and complete any email challenge in the same browser profile with cookies enabled. Return to the original tab and select **Check access**. The browser retains the invitation fields in the open form. Select **Join workspace** once it becomes available. Verification checks only read session state and never replay a submission. If the application reports **Invalid or used invitation**, check the invited address and the QA Studio invitation code separately from the Cloudflare email PIN.

## Trust and verification

The host and Cloudflare handle the HTTPS request data. Use a trusted Mac. The host operator has operating-system access to credentials. The temporary Codex login uses a dedicated private directory under `.local/team-codex/api-<pid>` with a separate HOME and CODEX_HOME. The CLI runs in read-only mode with tools restricted. Claude keys, Flow tokens, temporary pilot sessions and invitation codes stay in memory. An execution worker can retain a personal Flow token temporarily to verify cleanup of owned fixtures. The API exposes a private Unix socket in a per-login directory for local workers. PostgreSQL stores the socket path and grants without provider credentials. Provider credentials are never sent to the owner UI. Disconnect, sign-out and normal shutdown abort active requests and remove temporary logins. After a crash, restart the API to clean up abandoned login directories. Exclude this directory from backups. Local cleanup does not revoke provider-side authorizations. Use the provider's account controls for revocation.

Run `npm run db:migrate` in an isolated test database before `npm run build`, `npm test` and `npm run test:e2e`. For focused coverage, run `npx tsx --test tests/team*.test.ts tests/e2e/team*.test.ts`. The browser tests use isolated databases, actual local workers, controlled providers and a local test target. They cover personal credentials, separate histories, source import, CSV export, execution, role changes, server denials, WebSocket access after HTTP expiry and tunnel shutdown. A live check additionally needs an invited mailbox and the tester's own provider consent. Verify the email challenge before entering the invitation, send a harmless message, disconnect, then stop sharing and check that the old URL no longer serves the workspace.
