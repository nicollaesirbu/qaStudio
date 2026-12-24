# Temporary team access

QA Studio 0.16 adds an invitation-only workspace for agent conversations. The owner application and its API remain on 127.0.0.1:4310. Only the separate team listener connects to Cloudflare. Use this pilot with trusted testers and a trusted host.

## Start and stop

1. Install cloudflared 2026.9.2 or newer on the host. Check that `cloudflared tunnel --help` includes `--allowed-mail`. Use the built application with the local API on 127.0.0.1. Keep the Mac awake and online.
2. Open **Settings → Team access** as the local owner. Enter one to ten individual tester emails and select **Start private tunnel**. Wildcards and duplicates are rejected. Cloudflare receives the allowlist. No invitations are sent by QA Studio.
3. Send the HTTPS address and each person's own invitation code privately. Do not send the local owner key. The code disappears from Settings once redeemed. Cloudflare checks that visitors control an allowed mailbox. QA Studio separately checks the invited email and its one-use code. The two checks are independent. Treat the code as a secret and do not forward it to another invited user.
4. Select **Stop tunnel** to revoke every invitation and session. Restart to change the list or reissue codes. Every start has a new URL. Sharing ends after eight hours, on connector exit or when the API stops. Closing the owner tab leaves the tunnel running.

Cloudflare [Quick Tunnels](https://developers.cloudflare.com/tunnel/get-started/quick-tunnels/) have no uptime guarantee. DNS may take time to propagate. If startup fails, check the network, CLI version and outbound Cloudflare connectivity. Never remove email protection to troubleshoot. There is no public fallback. Leave the tunnel off when idle.

## Join from a browser

After the Cloudflare email check, enter the invited email and QA Studio code. Choose one provider.

- **Codex** uses the [official device code flow](https://developers.openai.com/codex/auth/). Enable it in ChatGPT security settings or ask the workspace administrator. Select **Connect Codex**, follow the link to auth.openai.com and enter the code shown for this session. Never give the code to another person. The CLI uses its default model and your own allowance.
- **Claude API** uses a personal Anthropic Console API key with access to Claude Sonnet 4.6. QA Studio checks model access before sending a prompt. Messages incur separate API usage charges. A Claude.ai password, session token or subscription is not a key. See [Anthropic credential rules](https://code.claude.com/docs/en/legal-and-compliance).

The Codex card shows the setup steps in English. Expand **How to finish signing in** to preview the rest. Once the device code appears, the remaining steps and the OpenAI link appear automatically. Wait for **Codex · Connected** before sending a message.

Select Test Analysis, Test Executor, Test Automation, Regression Runner or Failure Analysis. Supply the text to review. Keep credentials and private data out of prompts. Replies are advisory. This listener cannot import Flow data, open saved stories, execute tests, access files, launch builds, or publish results. Conversations are separate per session and agent. The last ten exchanges are displayed and up to four previous exchanges are included in each prompt. Reloading preserves the session. **Clear context** erases one conversation. **Disconnect and erase chats** removes all conversations and lets you switch provider. **Sign out** ends access and requires a fresh invitation to return.

### Connection status

Version 0.16.2 opens a secure WebSocket on the email-protected team hostname as soon as the page loads. **Live connection** means that the channel is open. The invitation, provider and agent checks still apply. The page uses an HttpOnly, Secure, host-only cookie. A new browser has 15 minutes to redeem an invitation before it must reload. Each connection lasts up to four hours and closes when sharing stops. New connections require the Cloudflare handshake again. Sessions and sharing still end with the tunnel.

**HTTPS only** means the browser could not establish a WebSocket. The original email-protected HTTP routes remain available, but short-lived Cloudflare sessions may interrupt them. See [Cloudflare issue 1752](https://github.com/cloudflare/cloudflared/issues/1752) and [Cloudflare WebSockets](https://developers.cloudflare.com/network/websockets/). **Disconnected** means the channel closed. The next request attempts to reconnect. No in-flight message or login is automatically sent again.

### If Cloudflare asks for verification again

Keep the original tab open. Select **Verify email in a new tab** and complete any email challenge in the same browser profile with cookies enabled. Return to the original tab and select **Check access**. The browser retains the invitation fields in the open form. Select **Join workspace** once it becomes available. Verification checks only read session state and never replay a submission. If the application reports **Invalid or used invitation**, check the invited address and the QA Studio invitation code separately from the Cloudflare email PIN.

## Trust and verification

The host and Cloudflare handle the HTTPS request data. Use a trusted Mac. The host operator has operating-system access to credentials. The temporary Codex login uses a dedicated private directory under `.local/team-codex/api-<pid>` with a separate HOME and CODEX_HOME. The CLI runs in read-only mode with tools restricted. Claude keys, chats, sessions and invitations are held in API memory. Provider credentials are never sent to the owner UI. Disconnect, sign-out and normal shutdown abort active requests and remove temporary logins. After a crash, restart the API to clean up abandoned login directories. Exclude this directory from backups. Local cleanup does not revoke provider-side authorizations. Use the provider's account controls for revocation.

Run `npm run build`, `npm test` and `npm run test:e2e` with an isolated, migrated test database. To verify the Codex sign-in guide, run `npx tsx --test tests/codex-sign-in.test.ts tests/e2e/team.test.ts` after building. The browser test checks both viewport sizes, the pending code after reload and removal of the code after authorization. Focused checks are `npx tsx --test tests/team.test.ts` and `npx tsx --test tests/e2e/team.test.ts`. Run `npx tsx --test tests/team-channel.test.ts tests/e2e/team-channel.test.ts` to check handshake rejection, revocation and chat through a local TLS connection while subsequent HTTP requests are rejected. The TLS fixture uses OpenSSL and a disposable certificate. The browser test uses the real owner and team servers, with a controlled edge and provider responses. It covers invitation errors, two browser contexts, agent separation, reload, disconnect, sign-out and shutdown. A live check additionally needs an invited mailbox and the tester's own provider consent. Verify the email challenge before entering the invitation, send a harmless message, disconnect, then stop sharing and check that the old URL no longer serves the workspace.
