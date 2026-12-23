import { spawn } from "node:child_process";
import { readFile, realpath, access } from "node:fs/promises";
import { resolve, isAbsolute } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { mobileEnvironment, capture } from "./mobile-process";
import { mobileConfig, type MobileConfig } from "./mobile-domain";
export async function verifyMobileRepository(input: MobileConfig) {
  const config = mobileConfig.parse(input);
  if (
    !isAbsolute(config.localPath) ||
    (config.unityPath && !isAbsolute(config.unityPath))
  )
    throw Error("Repository and Unity executable paths must be absolute.");
  config.localPath = await realpath(config.localPath);
  const root = resolve(config.localPath, "JM3Autotests");
  const pkg = JSON.parse(await readFile(resolve(root, "package.json"), "utf8"));
  if (
    pkg.scripts?.["prepare:regression"] !==
      "node ./scripts/prepare-regression.mjs" ||
    pkg.scripts?.["test:prepared-regression"] !==
      "node ./scripts/run-prepared-regression.mjs"
  )
    throw Error(
      "The JM3 regression orchestrator is not available in this checkout.",
    );
  for (const p of [
    "regression-preparation/orchestrator.mjs",
    "regression-preparation/state.mjs",
    "regression-preparation/local-settings.mjs",
    "jm3-runner/android-device-selection.mjs",
    "jm3-runner/ios-device-selection.mjs",
    "jm3-runner/ios-native-alerts.mjs",
  ])
    await access(resolve(root, "scripts", p));
  const git = await capture(
    "git",
    ["rev-parse", "--show-toplevel"],
    config.localPath,
    mobileEnvironment(),
  );
  if (git.exitCode !== 0 || git.stdout.trim() !== config.localPath)
    throw Error("Select the jb-match3 repository root.");
  return config;
}
export type MobileBridgeEvent = {
  protocol: "qa-jm3-v1";
  type: "identity" | "snapshot" | "result" | "error";
  data: any;
};
export async function runMobileBridge(
  request: {
    config: MobileConfig;
    action: string;
    branch: string;
    preparationId?: string;
    execution?: unknown;
  },
  signal: AbortSignal,
  onEvent: (event: MobileBridgeEvent) => Promise<void>,
  onProcess: (pid: number) => Promise<void>,
  bridge = resolve("server/jm3-bridge.ts"),
) {
  if (signal.aborted) throw Error("Mobile operation cancelled.");
  return new Promise<{ exitCode: number | null; result: any }>((yes, no) => {
    const child = spawn(
      process.execPath,
      ["--import", resolve("node_modules/tsx/dist/loader.mjs"), bridge],
      {
        cwd: resolve(request.config.localPath, "JM3Autotests"),
        env: mobileEnvironment(),
        detached: true,
        stdio: ["pipe", "ignore", "ignore", "pipe"],
      },
    );
    let chain = Promise.resolve(),
      pending = "",
      bytes = 0,
      result: any,
      error: Error | undefined,
      stopped = false;
    const decoder = new StringDecoder("utf8");
    // Signal only the bridge. The repository orchestrator owns detached Unity,
    // signing and publication groups and must finish its restoration/lease cleanup.
    const stop = () => {
      stopped = true;
      child.kill("SIGTERM");
    };
    signal.addEventListener("abort", stop, { once: true });
    const deadline = setTimeout(
      stop,
      request.action === "execute"
        ? 12 * 3600000 + 60000
        : ["prepare", "resume"].includes(request.action)
          ? 8 * 3600000
          : 5 * 60000,
    );
    child.once("spawn", () => {
      chain = chain
        .then(async () => {
          await onProcess(child.pid!);
          if (signal.aborted) stop();
          else child.stdin!.end(JSON.stringify(request));
        })
        .catch((e) => {
          error = e;
          stop();
        });
      if (signal.aborted) stop();
    });
    child.stdin!.on("error", () => {});
    const stream = child.stdio[3] as NodeJS.ReadableStream;
    stream.on("data", (b: Buffer) => {
      bytes += b.length;
      if (bytes > 100e6 || pending.length > 32e6) {
        error = Error("Mobile report stream exceeded limit.");
        stop();
        return;
      }
      pending += decoder.write(b);
      let index;
      while ((index = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, index);
        pending = pending.slice(index + 1);
        chain = chain
          .then(async () => {
            const event = JSON.parse(line);
            if (
              event.protocol !== "qa-jm3-v1" ||
              !["identity", "snapshot", "result", "error"].includes(event.type)
            )
              throw Error("Invalid JM3 bridge report.");
            await onEvent(event);
            if (event.type === "result") result = event.data;
          })
          .catch((e) => {
            error = e;
            stop();
          });
      }
    });
    const cleanup = () => {
      clearTimeout(deadline);
      signal.removeEventListener("abort", stop);
    };
    child.once("error", () => {
      cleanup();
      no(Error("The JM3 bridge could not start."));
    });
    child.once("close", async (code) => {
      cleanup();
      await chain;
      if (error) no(error);
      else if (stopped || signal.aborted)
        no(
          Error(
            "Mobile operation cancelled or timed out. Inspect the preparation checkpoint before resume.",
          ),
        );
      else yes({ exitCode: code, result });
    });
  });
}
