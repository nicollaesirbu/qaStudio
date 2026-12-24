import { useState, useEffect } from "react";
import {
  eligibleFeature,
  features,
  initialGrants,
  teamProjects,
  type Grants,
  type Grant,
  type Feature,
} from "../team-policy";
import { api } from "./workspace";
type Member = { email: string; grants: Grants };
export function TeamMembers({ refresh }: { refresh: string }) {
  const [users, setUsers] = useState<Member[]>([]);
  const [email, setEmail] = useState("");
  const [draft, setDraft] = useState<Grants>(initialGrants);
  const [saved, setSaved] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api("/settings/team/members")
      .then((rows: Member[]) => {
        if (!active) return;
        setUsers(rows);
        if (rows.length && !email) {
          setEmail(rows[0].email);
          setDraft(rows[0].grants);
        }
      })
      .catch(() => {
        if (active) setError("Could not load project roles.");
      });
    return () => {
      active = false;
    };
  }, [refresh]);
  function select(next: string) {
    setEmail(next);
    setDraft(
      users.find((u) => u.email === next.trim().toLowerCase())?.grants ??
        initialGrants(),
    );
    setSaved("");
    setError("");
  }
  return (
    <form
      className="members"
      onSubmit={async (e) => {
        e.preventDefault();
        setBusy(true);
        setError("");
        setSaved("");
        try {
          const address = email.trim().toLowerCase();
          const updated: Member[] = await api("/settings/team/members", {
            email: address,
            grants: draft,
          });
          setUsers(updated);
          setEmail(address);
          setDraft(updated.find((m) => m.email === address)!.grants);
          setSaved("Permissions saved for " + address + ".");
        } catch (e: any) {
          setError(e.message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <h3>Roles and permissions</h3>
      <p>
        Save access before inviting someone or change it during a session.
        Viewers can review their saved work. Testers can import stories, edit
        cases and use agents. QA leads also have regression chat. New
        invitations default to Tester on both projects.
      </p>
      <label>
        Member email
        <input
          list="teamMembers"
          type="email"
          autoComplete="off"
          required
          value={email}
          onChange={(e) => select(e.target.value)}
        />
      </label>
      <datalist id="teamMembers">
        {users.map((u) => (
          <option key={u.email} value={u.email} />
        ))}
      </datalist>
      {users.length > 0 && (
        <div className="memberList">
          {users.map((u) => (
            <button
              type="button"
              className="secondary"
              aria-pressed={email === u.email}
              key={u.email}
              onClick={() => select(u.email)}
            >
              {u.email}
            </button>
          ))}
        </div>
      )}
      <div className="teamChoices">
        {teamProjects.map((project) => {
          const { role, permissions } = draft[project];
          function update(next: Grant) {
            setDraft({ ...draft, [project]: next });
            setSaved("");
          }
          return (
            <fieldset key={project}>
              <legend>
                {project === "FL" ? "Intra-Hub / Web" : "JM3 / Unity"}
              </legend>
              <label>
                {project} role
                <select
                  value={role}
                  onChange={(e) => {
                    const next = e.target.value as Grant["role"];
                    update({
                      role: next,
                      permissions: permissions.filter((f) =>
                        eligibleFeature(f, next, project),
                      ),
                    });
                  }}
                >
                  <option value="none">No access</option>
                  <option value="viewer">Viewer</option>
                  <option value="tester">Tester</option>
                  <option value="lead">QA Lead</option>
                </select>
              </label>
              {(Object.keys(features) as Feature[])
                .filter((f) => eligibleFeature(f, role, project))
                .map((f) => (
                  <label key={f} className="teamCheck">
                    <input
                      type="checkbox"
                      checked={permissions.includes(f)}
                      onChange={(e) =>
                        update({
                          role,
                          permissions: e.target.checked
                            ? [...permissions, f]
                            : permissions.filter((item) => item !== f),
                        })
                      }
                    />
                    {features[f]}
                  </label>
                ))}
            </fieldset>
          );
        })}
      </div>
      <p>
        Only enable host operations for trusted colleagues. Browser tests can
        use configured QA accounts and create temporary data. Mobile preparation
        can modify the configured checkout, publish builds and reset a device.
        No access on both projects blocks workspace actions.
      </p>
      <button disabled={busy || !email.trim()}>Save permissions</button>
      {saved && <p role="status">{saved}</p>}
      {error && <p role="alert">{error}</p>}
    </form>
  );
}
