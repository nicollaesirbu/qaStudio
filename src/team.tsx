import { TeamGoogleLogin } from "./TeamGoogleLogin";
import { App } from "./main";
import { installTeamChannel } from "./workspace";
import { CodexSignInGuide } from "./CodexSignIn";
import { useEffect, useState, useRef } from "react";
import { createRoot } from "react-dom/client";

import { teamConnection, type ChannelStatus } from "./team-channel";
import {
  EmailVerificationRequired,
  MissingSession,
  teamApi as httpsApi,
} from "./team-api";
import { Brand } from "./Icons";
import "./style.css";
import "./stories.css";
import "./team.css";

type Session = {
  email: string;
  workspace?: boolean;
  flow?: boolean;
  connected: boolean;
  pending: boolean;
  provider?: "codex" | "claude";
  code?: string;
  error: string;
};
const google = !!document.querySelector('meta[name="qa-google"]');
function Team() {
  const [channel, setChannel] = useState<ChannelStatus>("Connecting");
  const [teamApi] = useState(() =>
    google ? httpsApi : teamConnection(setChannel),
  );
  useEffect(
    () =>
      installTeamChannel(
        async (action, body) => {
          try {
            return await teamApi(action, body);
          } catch (e) {
            if (!google && e instanceof EmailVerificationRequired) {
              setVerify(true);
              setError(e.message);
            }
            if (e instanceof MissingSession) setSession(null);
            if (
              e instanceof Error &&
              /Join with a fresh invitation/.test(e.message)
            )
              setSession(null);
            throw e;
          }
        },
        (e) => setError(e.message),
      ),
    [teamApi],
  );
  const [session, setSession] = useState<Session | null>();
  const [verify, setVerify] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const last = useRef(0);
  async function checkAccess() {
    const n = ++last.current;
    try {
      const data = await teamApi("session");
      if (n !== last.current) return;
      setSession(data);
      setVerify(false);
      setError("");
    } catch (e) {
      if (n !== last.current) return;
      if (e instanceof MissingSession) {
        setSession(null);
        setVerify(false);
        setError("");
      } else {
        setVerify(!google);
        setError(
          e instanceof EmailVerificationRequired
            ? e.message
            : "Connection interrupted. Check the tunnel and try again.",
        );
      }
    }
  }
  useEffect(() => {
    if (busy || verify) return;
    if (session === undefined) void checkAccess();
    const timer = session?.pending ? setTimeout(checkAccess, 1300) : undefined;
    // Provider sessions are in memory. Reflect a service restart in open tabs too.
    const poll =
      google && session && !session.pending
        ? setInterval(async () => {
            const n = last.current;
            try {
              const update = await teamApi("session");
              if (
                n === last.current &&
                JSON.stringify(update) !== JSON.stringify(session)
              )
                setSession(update);
            } catch (e) {
              if (n === last.current && e instanceof MissingSession)
                setSession(null);
            }
          }, 10000)
        : undefined;
    return () => {
      clearInterval(poll);
      clearTimeout(timer);
      last.current++;
    };
  }, [busy, session, verify]);
  async function submit(path: string, body: object = {}) {
    last.current++;
    setBusy(true);
    setError("");
    try {
      const data = await teamApi(path, body);
      setSession(path === "logout" ? null : data);
    } catch (e: any) {
      setVerify(!google && e instanceof EmailVerificationRequired);
      if (e instanceof MissingSession) setSession(null);
      setError(
        e instanceof TypeError
          ? "Connection interrupted. Check the tunnel and try again."
          : e.message,
      );
    } finally {
      setBusy(false);
    }
  }
  if (google && session === null) return <TeamGoogleLogin />;
  if (google && !session)
    return (
      <main className="teamPage">
        <Brand />
        {error ? (
          <>
            <p role="alert">Could not check your session.</p>
            <button onClick={checkAccess}>Try again</button>
          </>
        ) : (
          <p role="status">Checking your session…</p>
        )}
      </main>
    );
  const panel = (
    <div className="teamPage">
      <div className="teamBar">
        {!session?.workspace && <Brand />}
        <small aria-label="Workspace connection">
          {google ? "Google Workspace" : channel}
        </small>
        {session && <span>{session.email}</span>}
      </div>
      <div className="teamPanel">
        <small>
          {google
            ? "TEAM ACCESS · GOOGLE WORKSPACE"
            : "TEAM ACCESS · TEMPORARY SESSION"}
        </small>
        {session?.workspace ? (
          <h2>Personal accounts</h2>
        ) : (
          <h1>QA Studio workspace</h1>
        )}
        <p>
          Use your own accounts. Your project history stays on the host after
          sign-out. Only join a host you trust.
        </p>
        {(error || session?.error) && (
          <p role="alert">{error || session?.error}</p>
        )}
        {verify && !session?.workspace && (
          <div className="teamBar">
            <a href="/" target="_blank" rel="noopener noreferrer">
              Verify email in a new tab
            </a>
            <button type="button" onClick={() => void checkAccess()}>
              Check access
            </button>
          </div>
        )}
        {session === null && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              void submit("join", {
                email: f.get("email"),
                code: f.get("code"),
              });
            }}
          >
            <label>
              Invited email
              <input type="email" name="email" required />
            </label>
            <label>
              QA Studio invitation code
              <input type="password" name="code" required autoComplete="off" />
            </label>
            <p>
              Use the one-time invitation from the owner after Cloudflare
              verifies your email.
            </p>
            <button disabled={busy || verify}>Join workspace</button>
          </form>
        )}
        {session && !session.provider && (
          <>
            <p>
              Choose your own account. Only connect on a trusted host. The Mac
              holds temporary login data until disconnect, sign-out or service
              shutdown.
            </p>
            <div className="teamChoices">
              <div>
                <h2>Codex</h2>
                <CodexSignInGuide />
                <button
                  disabled={busy || verify}
                  onClick={() => submit("connect", { provider: "codex" })}
                >
                  Connect Codex
                </button>
              </div>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const key = new FormData(e.currentTarget).get("key");
                  e.currentTarget.reset();
                  void submit("connect", { provider: "claude", key });
                }}
              >
                <h2>Claude API</h2>
                <p>
                  Sonnet 4.6 uses your own Anthropic API billing. Your key stays
                  in server memory for this connection.
                </p>
                <label>
                  Anthropic API key
                  <input
                    name="key"
                    type="password"
                    autoComplete="off"
                    required
                    placeholder="sk-ant-api…"
                  />
                </label>
                <button disabled={busy || verify}>Connect Claude</button>
              </form>
            </div>
          </>
        )}
        {session?.provider && (
          <>
            <div className="teamBar">
              <strong>
                {session.provider === "codex" ? "Codex" : "Claude API"} ·{" "}
                {session.connected ? "Connected" : "Connecting…"}
              </strong>
              <button
                disabled={busy || verify}
                onClick={() => submit("disconnect")}
              >
                {session.connected ? "Disconnect AI" : "Cancel"}
              </button>
            </div>
            {session.provider === "codex" &&
              !session.connected &&
              session.code && <CodexSignInGuide code={session.code} />}
          </>
        )}
        {session?.workspace && (
          <div className="teamChoices">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                const token = new FormData(e.currentTarget).get("flow");
                e.currentTarget.reset();
                void submit("flow", { token });
              }}
            >
              <h2>Flow {session.flow ? "· Connected" : ""}</h2>
              {session.flow ? (
                <>
                  <p>
                    Signed in as {session.email}. The CLI verifies this identity
                    before reading requirements.
                  </p>
                  <button
                    type="button"
                    disabled={busy || verify}
                    onClick={() => submit("flow", { token: null })}
                  >
                    Disconnect Flow
                  </button>
                </>
              ) : (
                <>
                  <p>
                    Create a{" "}
                    <a
                      target="_blank"
                      rel="noopener noreferrer"
                      href="https://intra-hub-dev.web.app/settings?section=api-tokens"
                    >
                      personal Flow API token
                    </a>{" "}
                    for {session.email}. The token stays in memory for this
                    session. Never paste it in chat.
                  </p>
                  <label>
                    Flow API token
                    <input
                      type="password"
                      name="flow"
                      required
                      autoComplete="off"
                    />
                  </label>
                  <button disabled={busy || verify}>Connect Flow</button>
                </>
              )}
            </form>
          </div>
        )}
      </div>
    </div>
  );
  if (!session?.workspace) return panel;
  return (
    <>
      <App
        team={{
          connections: panel,
          provider: session.provider,
          connected: session.connected,
          flow: !!session.flow,
          logout: () => void submit("logout"),
        }}
      />
      {(verify || error) && (
        <div className="teamWarning">
          <span>{error}</span>
          {verify ? (
            <>
              <a href="/" target="_blank" rel="noopener noreferrer">
                Verify email in a new tab
              </a>
              <button onClick={checkAccess}>Check access</button>
            </>
          ) : (
            <button onClick={() => setError("")}>Dismiss</button>
          )}
        </div>
      )}
    </>
  );
}
createRoot(document.getElementById("root")!).render(<Team />);
