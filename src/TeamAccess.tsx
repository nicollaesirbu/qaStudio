import { TeamMembers } from "./TeamMembers";
import { useEffect, useState } from "react";
import { api } from "./workspace";
import "./team.css";

type Sharing = {
  state: "off" | "starting" | "active" | "google";
  problem: string;
  url?: string;
  expires?: number;
  invitations: { email: string; code?: string; active: boolean }[];
};
export function TeamAccess() {
  const [share, setShare] = useState<Sharing>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [emails, setEmails] = useState("");
  useEffect(() => {
    if (busy) return;
    let live = true;
    const refresh = () =>
      api("/settings/team")
        .then((s) => {
          if (live) setShare(s);
        })
        .catch(() => {
          if (live) setError("Cannot check team access. Reload Settings.");
        });
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [busy]);
  async function change(start: boolean) {
    setBusy(true);
    setError("");
    try {
      setShare(
        await api(
          "/settings/team/" + (start ? "start" : "stop"),
          start ? { emails: emails.trim().split(/[\s,]+/) } : {},
        ),
      );
    } catch (e: any) {
      setError(
        e.message === "Invalid request"
          ? "Enter up to ten distinct email addresses."
          : e.message,
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="teamAccess">
      {share?.state === "google" ? (
        <>
          <small>GOOGLE WORKSPACE</small>
          <h2>Team access</h2>
          <p>
            Only approved @avantajprim.com accounts with a project role can sign
            in. Add a member below, then send them the team link. Each person
            connects their own AI and Flow accounts.
          </p>
          <label>
            Team URL
            <input
              readOnly
              value={share.url}
              onFocus={(e) => e.target.select()}
            />
          </label>
          <p>
            Signing in on a new browser replaces the previous session. Sessions
            last up to eight hours. Removing all project roles revokes access.
          </p>
        </>
      ) : (
        share && (
          <>
            <small>PRIVATE PILOT · CLOUDFLARE</small>
            <h2>Team access</h2>
            <p>
              Invite colleagues to the QA Studio workspace with personal AI and
              Flow accounts. Each member keeps a separate project history.
              Sharing ends after eight hours or when the API stops.
            </p>
            {share?.state === "off" && (
              <>
                <label>
                  Tester emails
                  <textarea
                    placeholder="One email per line, up to 10"
                    value={emails}
                    onChange={(e) => setEmails(e.target.value)}
                    rows={3}
                  />
                </label>
                <button
                  disabled={!emails.trim() || busy}
                  onClick={() => change(true)}
                >
                  {busy
                    ? "Checking DNS and email protection…"
                    : "Start private tunnel"}
                </button>
              </>
            )}
            {share?.state === "starting" && (
              <p>Checking DNS and email protection…</p>
            )}
            {share?.state === "active" && (
              <>
                <p>
                  Active until {new Date(share.expires!).toLocaleTimeString()}.
                  Send the URL and each tester’s own one-time invitation
                  privately. Cloudflare will also verify their email.
                </p>
                <label>
                  Team URL
                  <input
                    readOnly
                    value={share.url}
                    onFocus={(e) => e.target.select()}
                  />
                </label>
                {share.invitations.map((i) => (
                  <label key={i.email}>
                    {i.email}
                    {i.code ? (
                      <input
                        aria-label={"Invitation for " + i.email}
                        readOnly
                        value={i.code}
                        onFocus={(e) => e.target.select()}
                      />
                    ) : (
                      <span>{i.active ? "Signed in" : "Invitation used"}</span>
                    )}
                  </label>
                ))}
                <p>
                  Stop to revoke all sessions. Restart with a new list to change
                  access or issue fresh invitations.
                </p>
              </>
            )}
            {share && share.state !== "off" && (
              <button disabled={busy} onClick={() => change(false)}>
                Stop tunnel
              </button>
            )}
          </>
        )
      )}
      {(error || share?.problem) && (
        <p role="alert">{error || share?.problem}</p>
      )}
      <TeamMembers refresh={share?.url ?? ""} />
    </section>
  );
}
