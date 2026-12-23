import { db } from "./db";
import { blockers, mayRun } from "./domain";
export async function tick() {
  const c = await db.connect();
  try {
    await c.query("BEGIN");
    const {
      rows: [r],
    } = await c.query(
      "SELECT * FROM runs WHERE state='queued' ORDER BY created_at FOR UPDATE SKIP LOCKED LIMIT 1",
    );
    if (!r) {
      await c.query("COMMIT");
      return false;
    }
    const {
      rows: [m],
    } = await c.query(
      "SELECT m.role FROM memberships m JOIN users u ON u.id=m.user_id WHERE u.active AND m.user_id=$1 AND m.project=$2",
      [r.user_id, r.project],
    );
    const reason =
      !m || !mayRun(m.role, r.agent)
        ? "Access was revoked before execution."
        : blockers[r.agent];
    await c.query(
      "UPDATE runs SET state='blocked',reason=$2,updated_at=now() WHERE id=$1",
      [r.id, reason],
    );
    await c.query("INSERT INTO events(run_id,body) VALUES($1,$2)", [
      r.id,
      JSON.stringify({ state: "blocked", reason }),
    ]);
    await c.query(
      "INSERT INTO messages(user_id,project,agent,role,body) VALUES($1,$2,$3,'system',$4)",
      [r.user_id, r.project, r.agent, reason],
    );
    await c.query("COMMIT");
    return true;
  } catch (e) {
    await c.query("ROLLBACK");
    throw e;
  } finally {
    c.release();
  }
}
if (process.argv[1]?.endsWith("worker.ts")) {
  const timer = setInterval(
    () => tick().catch(() => console.error("Worker failed to process a job")),
    1000,
  );
  const stop = async () => {
    clearInterval(timer);
    await db.end();
    process.exit(0);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
  console.log("QA Studio worker started");
}
