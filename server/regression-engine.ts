import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { git, verifyScaffold, appRoot, command } from "./automation-git";
import { childEnv } from "./codex";
import {
  assertInventory,
  type RegressionCase,
  type RegressionResult,
} from "./regression-domain";
export const regressionRoot = () => resolve(".local/regression");
export const regressionWorktree = (id: string) =>
  resolve(regressionRoot(), "worktrees", id);
export async function prepareRegression(
  id: string,
  config: any,
  signal: AbortSignal,
  onPin: (pin: any) => Promise<void>,
) {
  await verifyScaffold(config.localPath);
  if (await git(config.localPath, ["status", "--porcelain"], signal))
    throw Error("Regression source repository has local changes.");
  const base = await git(
    config.localPath,
    ["rev-parse", "refs/heads/" + config.baseBranch],
    signal,
  );
  const merge = config.mergeBranch
    ? await git(
        config.localPath,
        ["rev-parse", "refs/heads/" + config.mergeBranch],
        signal,
      )
    : null;
  const path = regressionWorktree(id),
    branch = "regression/" + id;
  await onPin({ branch, base, merge });
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await git(
    config.localPath,
    ["worktree", "add", "-b", branch, path, base],
    signal,
  );
  if (merge) {
    try {
      await git(path, ["merge", "--no-ff", "--no-edit", merge], signal);
    } catch {
      const files = await git(
        path,
        ["diff", "--name-only", "--diff-filter=U"],
        AbortSignal.timeout(10000),
      ).catch(() => "");
      await git(path, ["merge", "--abort"], AbortSignal.timeout(10000)).catch(
        () => {},
      );
      const dir = resolve(regressionRoot(), "artifacts", id);
      await mkdir(dir, { recursive: true, mode: 0o700 });
      await writeFile(
        resolve(dir, "merge-conflicts.json"),
        JSON.stringify({ files: files.split("\n").filter(Boolean) }, null, 2),
        { mode: 0o600 },
      );
      throw Error(
        files
          ? "Merge conflicts blocked preparation; the source branches were preserved."
          : "Regression branch merge failed; inspect the isolated worktree.",
      );
    }
  }
  await verifyScaffold(path);
  await symlink(
    resolve(appRoot, "node_modules"),
    resolve(path, "node_modules"),
    "dir",
  );
  await command(
    process.execPath,
    [
      resolve(appRoot, "node_modules/typescript/bin/tsc"),
      "--noEmit",
      "--project",
      resolve(path, "tsconfig.json"),
    ],
    path,
    signal,
  );
  return {
    branch,
    base,
    merge,
    head: await git(path, ["rev-parse", "HEAD"], signal),
  };
}
export async function runRegressionAttempt(opts: {
  id: string;
  ordinal: number;
  path: string;
  target: string;
  workers: number;
  timeoutMs: number;
  signal: AbortSignal;
  storageState?: string;
  selection?: RegressionCase[];
  onProgress: (
    inventory: RegressionCase[],
    results: RegressionResult[],
  ) => Promise<void>;
}) {
  const dir = resolve(regressionRoot(), "artifacts", opts.id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const args = [
    resolve(appRoot, "node_modules/@playwright/test/cli.js"),
    "test",
    "--workers=" + opts.workers,
    "--retries=0",
    "--reporter=" + resolve(appRoot, "server/regression-reporter.ts"),
  ];
  for (const t of opts.selection || [])
    args.push(t.file.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + ":" + t.line);
  const result = await new Promise<{
    inventory: RegressionCase[];
    results: RegressionResult[];
    errors: string[];
    exitCode: number | null;
    complete: boolean;
    endStatus: string;
    timedOut: boolean;
  }>((yes, no) => {
    if (opts.signal.aborted) {
      no(Error("Regression cancelled."));
      return;
    }
    const child = spawn(process.execPath, args, {
      cwd: opts.path,
      env: {
        ...childEnv(),
        QA_TARGET_URL: opts.target,
        QA_OUTPUT_DIR: resolve(dir, "attempt-" + opts.ordinal),
        ...(opts.storageState ? { QA_AUTH_STATE: opts.storageState } : {}),
        EXECUTOR_BROWSER_CHANNEL:
          process.env.EXECUTOR_BROWSER_CHANNEL || "chrome",
      },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let pending = "",
      bytes = 0,
      inventory: RegressionCase[] = [],
      results: RegressionResult[] = [],
      errors: string[] = [],
      complete = false,
      endStatus = "",
      timedOut = false,
      chain = Promise.resolve();
    let escalation: NodeJS.Timeout | undefined;
    const stop = () => {
      try {
        process.kill(-child.pid!, "SIGTERM");
        escalation ??= setTimeout(() => {
          try {
            process.kill(-child.pid!, "SIGKILL");
          } catch {}
        }, 1500);
        escalation.unref();
      } catch {}
    };
    const timeout = setTimeout(() => {
      timedOut = true;
      stop();
    }, opts.timeoutMs);
    timeout.unref();
    opts.signal.addEventListener("abort", stop, { once: true });
    const decoder = new StringDecoder("utf8");
    child.stdout.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 20e6) {
        errors.push("Runner output exceeded limit.");
        stop();
        return;
      }
      pending += decoder.write(chunk);
      let i;
      while ((i = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, i);
        pending = pending.slice(i + 1);
        chain = chain
          .then(async () => {
            let event;
            try {
              event = JSON.parse(line);
            } catch {
              throw Error("Invalid regression reporter output.");
            }
            if (event.protocol !== "qa-regression-v1")
              throw Error("Unknown regression reporter protocol.");
            if (event.type === "begin") {
              if (inventory.length) throw Error("Duplicate discovery event.");
              assertInventory(event.tests, opts.selection);
              inventory = event.tests;
              await opts.onProgress(inventory, results);
            } else if (event.type === "test") {
              const r = event.result;
              if (
                !inventory.some(
                  (t) =>
                    t.id === r.id && t.file === r.file && t.line === r.line,
                ) ||
                results.some((t) => t.id === r.id) ||
                !["Passed", "Failed", "Blocked"].includes(r.status)
              )
                throw Error("Unexpected or repeated test result.");
              results.push(r);
              await opts.onProgress(inventory, [...results]);
            } else if (event.type === "error") {
              errors.push(String(event.message).slice(0, 4000));
            } else if (event.type === "end") {
              complete = true;
              endStatus = event.status;
            }
          })
          .catch((e) => {
            errors.push(e.message);
            stop();
          });
      }
    });
    child.stderr.resume();
    const clean = () => {
      clearTimeout(timeout);
      if (escalation) clearTimeout(escalation);
      opts.signal.removeEventListener("abort", stop);
    };
    child.on("error", () => {
      clean();
      no(Error("Playwright runner could not start."));
    });
    child.on("close", async (code) => {
      clean();
      await chain;
      yes({
        inventory,
        results,
        errors,
        exitCode: code,
        complete,
        endStatus,
        timedOut,
      });
    });
  });
  if (result.results.length !== result.inventory.length)
    result.errors.push("Some discovered tests did not produce a result.");
  if (!result.complete)
    result.errors.push("The runner did not finish its report.");
  if (result.timedOut) result.errors.push("Regression attempt timed out.");
  if (
    result.exitCode !== 0 &&
    !result.results.some((t) => t.status === "Failed")
  )
    result.errors.push("Runner failed outside a test assertion.");
  if (result.endStatus === "interrupted" || result.endStatus === "timedout")
    result.errors.push("Runner was interrupted or timed out.");
  await writeFile(
    resolve(dir, "attempt-" + opts.ordinal + ".json"),
    JSON.stringify(result, null, 2),
    { mode: 0o600 },
  );
  return result;
}
