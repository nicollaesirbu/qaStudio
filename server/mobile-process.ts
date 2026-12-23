import { spawn } from "node:child_process";
import { childEnv } from "./codex";
// Preparation credentials stay in the repository's ignored files. Only supported
// machine overrides are inherited; app/DB/provider credentials are never passed.
export function mobileEnvironment(source = process.env) {
  const env = childEnv();
  for (const [key, value] of Object.entries(source))
    if (
      /^JM3_AUTOMATION_(UNITY_PATH|IOS_(ALTTESTER_SERVER_HOST|DEVELOPMENT_TEAM|PROVISIONING_PROFILE|PROVISIONING_PROFILE_ID|CODE_SIGN_IDENTITY|POD_PATH|WDA_BUNDLE_ID|WDA_XCODE_CONFIG_FILE|USE_PREINSTALLED_WDA)|ALTTESTER_PORT|R2_CREDENTIALS_FILE)$/.test(
        key,
      )
    )
      env[key] = value;
  if (source.ALTTESTER_EXECUTABLE)
    env.ALTTESTER_EXECUTABLE = source.ALTTESTER_EXECUTABLE;
  env.JM3_AUTOMATION_CONTENT_MODE = "Remote";
  return env;
}
export function capture(
  program: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs = 30000,
) {
  return new Promise<{ exitCode: number; stdout: string; stderr: string }>(
    (resolve, reject) => {
      const child = spawn(program, args, {
        cwd,
        env,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
      });
      let stdout = "",
        stderr = "",
        limit = false,
        timedOut = false;
      const stop = () => {
        child.kill("SIGTERM");
        escalation = setTimeout(() => child.kill("SIGKILL"), 1000);
      };
      let escalation: NodeJS.Timeout | undefined;
      const timer = setTimeout(() => {
        timedOut = true;
        stop();
      }, timeoutMs);
      child.stdout.on("data", (b) => {
        stdout += b.toString();
        if (stdout.length > 2e6 && !limit) {
          limit = true;
          stop();
        }
      });
      child.stderr.on("data", (b) => {
        stderr = (stderr + b.toString()).slice(-8000);
      });
      child.once("error", () => {
        clearTimeout(timer);
        reject(Error("Required local executable could not start: " + program));
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        clearTimeout(escalation);
        if (timedOut || limit)
          reject(
            Error(
              timedOut
                ? "Local check timed out."
                : "Local check output exceeded limit.",
            ),
          );
        else resolve({ exitCode: code ?? 1, stdout, stderr });
      });
    },
  );
}
