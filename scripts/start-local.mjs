import { spawn, execFileSync } from "node:child_process";
import { openSync, readFileSync, existsSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { loadEnvFile } from "node:process";
loadEnvFile();
const root = resolve(".");
const pg = "/opt/homebrew/opt/postgresql@17/bin/pg_ctl";
try {
  execFileSync(pg, ["-D", root + "/.local/postgres", "status"], {
    stdio: "ignore",
  });
} catch {
  execFileSync(
    pg,
    [
      "-D",
      root + "/.local/postgres",
      "-l",
      root + "/.local/postgres.log",
      "start",
    ],
    { stdio: "inherit" },
  );
}
const pids = {};
for (const [name, file] of [
  ["api", "server/index.ts"],
  ["worker", "server/worker.ts"],
  ["regression", "server/regression-service.ts"],
  ["mobile", "server/mobile-service.ts"],
  ["native", "server/native-service.ts"],
]) {
  const path = root + "/.local/" + name + ".pid";
  if (existsSync(path)) {
    try {
      const pid = Number(readFileSync(path, "utf8"));
      process.kill(pid, 0);
      console.log(name + " already running");
      continue;
    } catch {}
  }
  const log = openSync(root + "/.local/" + name + ".log", "a", 0o600);
  const proc = spawn(process.execPath, ["--import", "tsx", file], {
    cwd: root,
    env: process.env,
    detached: true,
    stdio: ["ignore", log, log],
  });
  writeFileSync(path, String(proc.pid), { mode: 0o600 });
  proc.unref();
  pids[name] = proc.pid;
}
console.log("QA Studio available at " + process.env.APP_ORIGIN);
