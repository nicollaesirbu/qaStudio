import { randomBytes } from "node:crypto";
import { mkdir, writeFile, access, readFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
const bin = "/opt/homebrew/opt/postgresql@17/bin/";
const local = resolve(".local");
await mkdir(local, { recursive: true, mode: 0o700 });
try {
  await access(".env");
  console.log("Existing configuration preserved");
  process.exit(0);
} catch {}
let password;
try {
  password = await readFile(local + "/db-password", "utf8");
} catch {
  password = randomBytes(24).toString("hex");
}
const token = randomBytes(32).toString("hex");
await writeFile(local + "/db-password", password, { mode: 0o600 });
if (
  !(await access(local + "/postgres/PG_VERSION").then(
    () => true,
    () => false,
  ))
)
  execFileSync(
    bin + "initdb",
    [
      "-D",
      local + "/postgres",
      "-U",
      "qa_studio",
      "--auth=scram-sha-256",
      "--pwfile=" + local + "/db-password",
    ],
    { stdio: "ignore" },
  );
await writeFile(
  local + "/postgres/postgresql.conf",
  "listen_addresses = '127.0.0.1'\nport = 55432\nunix_socket_directories = ''\n",
  { flag: "a" },
);
execFileSync(
  bin + "pg_ctl",
  ["-D", local + "/postgres", "-l", local + "/postgres.log", "start"],
  { stdio: "inherit" },
);
execFileSync(
  bin + "createdb",
  ["-h", "127.0.0.1", "-p", "55432", "-U", "qa_studio", "qa_studio"],
  { env: { ...process.env, PGPASSWORD: password }, stdio: "inherit" },
);
await writeFile(
  ".env",
  `DATABASE_URL=postgresql://qa_studio:${password}@127.0.0.1:55432/qa_studio
APP_ORIGIN=http://127.0.0.1:4310
LOCAL_ACCESS_TOKEN=${token}
OWNER_EMAIL=${process.env.OWNER_EMAIL || "owner@example.test"}
FLOW_OWNER_UID=${process.env.FLOW_OWNER_UID || ""}
GOOGLE_CLIENT_ID=
TEAM_ORIGIN=
`,
  { mode: 0o600 },
);
await writeFile(local + "/access-key.txt", token, { mode: 0o600 });
console.log(
  "Local configuration created. Access key is in .local/access-key.txt",
);
