import { spawn } from "node:child_process";
import {
  mkdir,
  readFile,
  writeFile,
  symlink,
  lstat,
  realpath,
  readdir,
} from "node:fs/promises";
import { resolve, dirname, isAbsolute, sep } from "node:path";
import { childEnv } from "./codex";
import { digest, canonical } from "./automation-contract";
import { scaffold } from "./automation-generator";
export const appRoot = resolve(".");
export const automationRoot = () => resolve(".local/automation");
export const repositoryPath = (user: string, project: string) =>
  resolve(automationRoot(), "repositories", digest(canonical([user, project])));
export const worktreePath = (id: string) =>
  resolve(automationRoot(), "worktrees", id);
export async function command(
  executable: string,
  args: string[],
  cwd: string,
  signal: AbortSignal,
  extra: NodeJS.ProcessEnv = {},
  timeoutMs = 180000,
) {
  if (signal.aborted) throw Error("Operation cancelled.");
  return new Promise<string>((yes, no) => {
    const p = spawn(executable, args, {
      cwd,
      env: { ...childEnv(), ...extra },
      stdio: ["ignore", "pipe", "pipe"],
      detached: true,
    });
    let output = "",
      bytes = 0,
      failed = false;
    let escalation: NodeJS.Timeout | undefined;
    const stop = () => {
      try {
        process.kill(-p.pid!, "SIGTERM");
        escalation = setTimeout(() => {
          try {
            process.kill(-p.pid!, "SIGKILL");
          } catch {}
        }, 1500);
        escalation.unref();
      } catch {}
    };
    const timeout = setTimeout(() => {
      failed = true;
      stop();
    }, timeoutMs);
    timeout.unref();
    signal.addEventListener("abort", stop, { once: true });
    p.stdout.on("data", (b) => {
      bytes += b.length;
      if (bytes > 2e6) {
        failed = true;
        stop();
      } else output += b.toString();
    });
    p.stderr.resume();
    const clean = () => {
      clearTimeout(timeout);
      if (escalation) clearTimeout(escalation);
      signal.removeEventListener("abort", stop);
    };
    p.on("error", () => {
      clean();
      no(Error("Required local tool is unavailable."));
    });
    p.on("close", (code) => {
      clean();
      if (code !== 0 || failed || signal.aborted)
        no(
          Error(
            signal.aborted
              ? "Operation cancelled."
              : "Local command failed. Review the validation summary or local tool configuration.",
          ),
        );
      else yes(output.trim());
    });
  });
}
export const git = (cwd: string, args: string[], signal: AbortSignal) =>
  command(
    "git",
    ["-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", ...args],
    cwd,
    signal,
  );
export async function writeFiles(root: string, files: Record<string, string>) {
  for (const [name, content] of Object.entries(files)) {
    if (name.includes("..") || name.startsWith("/") || name.includes("\\"))
      throw Error("Invalid generated file path.");
    await mkdir(dirname(resolve(root, name)), { recursive: true, mode: 0o700 });
    const actualRoot = await realpath(root),
      parent = await realpath(dirname(resolve(root, name)));
    if (parent !== actualRoot && !parent.startsWith(actualRoot + sep))
      throw Error("Generated path escapes repository.");
    try {
      await writeFile(resolve(root, name), content, {
        mode: 0o600,
        flag: "wx",
      });
    } catch (error: any) {
      // Reuse the identical compiler-owned shared adapter after integration.
      if (
        error.code !== "EEXIST" ||
        ![
          "src/fixtures/flow-atlas.ts",
          "src/fixtures/flow-atlas-contract.ts",
          "docs/flow-atlas-replay.md",
        ].includes(name) ||
        (await lstat(resolve(root, name))).isSymbolicLink() ||
        (await readFile(resolve(root, name), "utf8")) !== content
      )
        throw error;
    }
  }
}
export async function initializeRepository(
  user: string,
  project: string,
  signal: AbortSignal,
  requestedPath?: string,
) {
  if (requestedPath && !isAbsolute(requestedPath))
    throw Error("Use an absolute local repository path.");
  const repo = requestedPath
    ? resolve(requestedPath)
    : repositoryPath(user, project);
  await mkdir(repo, { recursive: true, mode: 0o700 });
  const contents = await readdir(repo);
  if (contents.length) {
    await verifyScaffold(repo);
    if (
      (await git(repo, ["rev-parse", "--show-toplevel"], signal)) !==
      (await realpath(repo))
    )
      throw Error("Select the repository root.");
    return repo;
  }
  const files = await scaffold();
  await writeFiles(repo, files);
  await git(repo, ["init", "-b", "main"], signal);
  const name = user.startsWith("team-")
      ? "QA Studio tester"
      : await git(appRoot, ["config", "user.name"], signal),
    email = user.startsWith("team-")
      ? user + "@qa.invalid"
      : await git(appRoot, ["config", "user.email"], signal);
  await git(repo, ["config", "user.name", name], signal);
  await git(repo, ["config", "user.email", email], signal);
  await command(
    "npm",
    [
      "install",
      "--package-lock-only",
      "--ignore-scripts",
      "--no-audit",
      "--no-fund",
    ],
    repo,
    signal,
  );
  await git(
    repo,
    ["add", "--", ...Object.keys(files), "package-lock.json"],
    signal,
  );
  await git(
    repo,
    ["commit", "-m", "Initialize managed Playwright automation repository"],
    signal,
  );
  return repo;
}
export async function verifyScaffold(repo: string) {
  const files = await scaffold();
  for (const [name, expected] of Object.entries(files)) {
    const path = resolve(repo, name);
    if (
      (await realpath(path)) !== path ||
      (await readFile(path, "utf8")) !== expected
    )
      throw Error(
        "Repository needs the supported QA Studio adapter; existing project conventions must be integrated explicitly.",
      );
  }
}
export async function createWorktree(
  repo: string,
  id: string,
  signal: AbortSignal,
  baseBranch = "main",
) {
  const path = worktreePath(id),
    branch = "automation/" + id;
  await verifyScaffold(repo);
  if (!/^[A-Za-z0-9][A-Za-z0-9_/-]*$/.test(baseBranch))
    throw Error("Invalid base branch");
  const marker = JSON.parse(
    await readFile(resolve(repo, ".qa-studio.json"), "utf8"),
  );
  if (marker.adapter !== "recorded-playwright-v1")
    throw Error("Unsupported automation repository adapter.");
  if (await git(repo, ["status", "--porcelain"], signal))
    throw Error("Automation base repository has local changes.");
  const base = await git(
    repo,
    ["rev-parse", "refs/heads/" + baseBranch],
    signal,
  );
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await git(repo, ["worktree", "add", "-b", branch, path, base], signal);
  await symlink(
    resolve(appRoot, "node_modules"),
    resolve(path, "node_modules"),
    "dir",
  );
  return { path, branch, base };
}
export async function verifyGenerated(
  path: string,
  files: Record<string, string>,
  signal: AbortSignal,
) {
  for (const [name, expected] of Object.entries(files)) {
    const p = resolve(path, name);
    if ((await lstat(p)).isSymbolicLink())
      throw Error("Generated files cannot be symlinks.");
    if ((await readFile(p, "utf8")) !== expected)
      throw Error(
        "Generated files changed after preparation. Regenerate and validate again.",
      );
  }
  const status = await git(
    path,
    ["status", "--porcelain", "--untracked-files=all"],
    signal,
  );
  const changed = status
    .split("\n")
    .filter(Boolean)
    .map((line) => line.slice(3).replace(/^"|"$/g, ""));
  if (changed.some((name) => !(name in files)))
    throw Error("Unexpected changes in the automation worktree.");
}
export async function commitGenerated(
  path: string,
  branch: string,
  base: string,
  files: Record<string, string>,
  signal: AbortSignal,
) {
  if (
    (await git(path, ["branch", "--show-current"], signal)) !== branch ||
    (await git(path, ["rev-parse", "HEAD"], signal)) !== base
  )
    throw Error("Automation branch moved. Review before continuing.");
  await verifyGenerated(path, files, signal);
  await git(path, ["add", "--", ...Object.keys(files)], signal);
  await git(
    path,
    [
      "commit",
      "-m",
      "Automate verified Passed case without changing business assertions",
    ],
    signal,
  );
  return git(path, ["rev-parse", "HEAD"], signal);
}
export function githubRemote(raw: string) {
  const match =
    /^https:\/\/github\.com\/([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(
      raw,
    );
  if (!match || match[2] === "." || match[2] === "..")
    throw Error("Use an HTTPS GitHub repository URL without credentials.");
  return `https://github.com/${match[1]}/${match[2]}.git`;
}
export async function pushGenerated(
  path: string,
  branch: string,
  commit: string,
  remote: string,
  signal: AbortSignal,
) {
  if (
    (await git(path, ["branch", "--show-current"], signal)) !== branch ||
    (await git(path, ["rev-parse", "HEAD"], signal)) !== commit ||
    (await git(path, ["status", "--porcelain"], signal))
  )
    throw Error("Only the unchanged validated commit may be pushed.");
  const url = githubRemote(remote);
  const refs = await git(
    path,
    ["ls-remote", url, "refs/heads/" + branch],
    signal,
  );
  if (refs && refs.split(/\s/)[0] !== commit)
    throw Error("Remote branch already points to a different commit.");
  await git(path, ["push", url, `${commit}:refs/heads/${branch}`], signal);
  const confirmed = await git(
    path,
    ["ls-remote", url, "refs/heads/" + branch],
    signal,
  );
  if (confirmed.split(/\s/)[0] !== commit)
    throw Error("Remote branch verification failed.");
  return url.replace(/\.git$/, "") + "/tree/" + branch;
}
