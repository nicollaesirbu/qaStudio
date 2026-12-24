import { useEffect, useState, useRef } from "react";
import { createRoot } from "react-dom/client";
import { names } from "./workspace";
import { teamConnection, type ChannelStatus } from "./team-channel";
import { EmailVerificationRequired, MissingSession } from "./team-api";
import { Brand } from "./Icons";
import "./style.css";
import "./stories.css";
import "./team.css";

const roles = { ...names, failure: "Failure Analysis" };
type Role = keyof typeof roles;
type Session = {
  email: string;
  connected: boolean;
  pending: boolean;
  provider?: "codex" | "claude";
  code?: string;
  error: string;
  conversations: Partial<Record<Role, { role: string; body: string }[]>>;
};
function Team() {
  const [channel, setChannel] = useState<ChannelStatus>("Connecting");
  const [teamApi] = useState(() => teamConnection(setChannel));
  const [session, setSession] = useState<Session | null>();
  const [verify, setVerify] = useState(false);
  const [error, setError] = useState("");
  const [agent, setAgent] = useState<Role>("analysis");
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const last = useRef(0);
  const end = useRef<HTMLDivElement>(null);
  const messages = session?.conversations[agent];
  useEffect(() => {
    end.current?.scrollIntoView({ block: "nearest" });
  }, [messages?.length, agent, session?.pending]);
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
        setDraft("");
      } else {
        setVerify(true);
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
    return () => {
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
      if (["logout", "disconnect", "chat"].includes(path)) setDraft("");
    } catch (e: any) {
      setVerify(e instanceof EmailVerificationRequired);
      setError(
        e instanceof TypeError
          ? "Connection interrupted. Check the tunnel and try again."
          : e.message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="teamPage">
      <div className="teamBar">
        <Brand />
        <small aria-label="Workspace connection">{channel}</small>
        {session && (
          <>
            <span>{session.email}</span>
            <button disabled={busy || verify} onClick={() => submit("logout")}>
              Sign out
            </button>
          </>
        )}
      </div>
      <div className="teamPanel">
        <small>TEAM ACCESS · TEMPORARY SESSION</small>
        <h1>{session?.connected ? roles[agent] : "QA agent workspace"}</h1>
        <p>
          Chat only. Paste the details you want to review. Project data, Flow
          and device controls stay on the owner’s Mac.
        </p>
        {(error || session?.error) && (
          <p role="alert">{error || session?.error}</p>
        )}
        {verify && (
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
              holds temporary login data until disconnect, sign-out or tunnel
              shutdown.
            </p>
            <div className="teamChoices">
              <div>
                <h2>Codex</h2>
                <p>
                  Sign in with ChatGPT using a device code. Enable device code
                  login in your account security settings first.
                </p>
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
                {session.connected ? "Disconnect and erase chats" : "Cancel"}
              </button>
            </div>
            {session.code && (
              <p>
                Open{" "}
                <a
                  href="https://auth.openai.com/codex/device"
                  target="_blank"
                  rel="noreferrer"
                >
                  OpenAI device sign-in
                </a>{" "}
                and enter <strong>{session.code}</strong>. Never share this
                code.
              </p>
            )}
          </>
        )}
        {session?.connected && (
          <>
            <div className="teamRoles">
              {(Object.keys(roles) as Role[]).map((role) => (
                <button
                  key={role}
                  disabled={busy || verify || session.pending}
                  aria-pressed={agent === role}
                  onClick={() => {
                    setAgent(role);
                    setDraft("");
                  }}
                >
                  {roles[role]}
                </button>
              ))}
            </div>
            <div className="teamChat" aria-live="polite">
              {messages?.map((m, i) => (
                <div key={i}>
                  <small>{m.role === "user" ? "YOU" : roles[agent]}</small>
                  <p>{m.body}</p>
                </div>
              ))}
              {session.pending && <p>Waiting for a reply…</p>}
              <div ref={end} />
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit("chat", { agent, message: draft });
              }}
            >
              <label>
                Message
                <textarea
                  rows={4}
                  maxLength={8000}
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Describe a scenario. Leave out credentials and personal data."
                />
              </label>
              <div className="teamBar">
                <button
                  disabled={busy || verify || session.pending || !draft.trim()}
                >
                  Send message
                </button>
                <button
                  type="button"
                  disabled={
                    busy || verify || session.pending || !messages?.length
                  }
                  onClick={() => submit("clear", { agent })}
                >
                  Clear context
                </button>
              </div>
            </form>
          </>
        )}
      </div>
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<Team />);
