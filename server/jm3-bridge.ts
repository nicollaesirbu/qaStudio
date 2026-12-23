import { executePreparedNative } from "./native-bridge";
import { inspectRuntimeSettings } from "./mobile-runtime";
import { resolve } from "node:path";
import { writeSync } from "node:fs";
import {
  mobileConfig,
  preparationId,
  preparationView,
  safeMessage,
} from "./mobile-domain";
import { frameworkModule, checkMobileDevices } from "./mobile-devices";
const send = (type: string, data: unknown) =>
  writeSync(3, JSON.stringify({ protocol: "qa-jm3-v1", type, data }) + "\n");
async function main() {
  let input = "";
  for await (const part of process.stdin) {
    input += part;
    if (input.length > 4e6) throw Error("Bridge input too large.");
  }
  const request = JSON.parse(input),
    config = mobileConfig.parse(request.config);
  const root = resolve(config.localPath, "JM3Autotests");
  const stateModule = await frameworkModule(
    root,
    "regression-preparation/state",
  );
  const settingsModule = await frameworkModule(
    root,
    "regression-preparation/local-settings",
  );
  const layout = stateModule.preparationLayout(root);
  const environment = settingsModule.loadPreparationEnvironment(layout, {
    ...process.env,
    ...(config.unityPath
      ? { JM3_AUTOMATION_UNITY_PATH: config.unityPath }
      : {}),
    ...(config.iosHost
      ? { JM3_AUTOMATION_IOS_ALTTESTER_SERVER_HOST: config.iosHost }
      : {}),
    JM3_AUTOMATION_CONTENT_MODE: "Remote",
    JM3_AUTOMATION_ALTTESTER_PORT: String(config.altPort),
  });
  if (request.action === "execute") {
    send(
      "result",
      await executePreparedNative(root, layout, request, environment),
    );
    return;
  }
  if (request.action === "devices") {
    send("result", await checkMobileDevices(config, root, environment));
    return;
  }
  const orchestrator = await frameworkModule(
    root,
    "regression-preparation/orchestrator",
  );
  const options = {
    branch: request.branch,
    remote: config.remote,
    baseBranch: config.baseBranch,
    sourceBranch: config.sourceBranch,
    environment,
  };
  if (request.action === "preflight") {
    const result = await orchestrator.prepareRegression(layout, {
      ...options,
      dryRun: true,
    });
    const runtime = await inspectRuntimeSettings(root, environment);
    send("result", {
      ok: result.status === "preflight-passed" && runtime.ok,
      state: result.status,
      checks: [
        ...(result.prerequisites?.checks || []).map((c: any) => ({
          name: String(c.name),
          ok: c.ok === true,
          detail: safeMessage(c.detail),
        })),
        ...runtime.checks,
      ],
      note: "Preflight only: no fetch, build, content publication or device tests.",
    });
    return;
  }
  if (!["prepare", "resume"].includes(request.action))
    throw Error("Unsupported JM3 bridge action.");
  let id = request.preparationId
    ? preparationId.parse(request.preparationId)
    : "";
  const runtimeSettings = await inspectRuntimeSettings(root, environment);
  const view = (state: any) => ({ ...preparationView(state), runtimeSettings });
  let previousSnapshot = "";
  const snapshot = () => {
    if (!id) return;
    try {
      const projected = view(stateModule.readPreparation(layout, id));
      const serialized = JSON.stringify(projected);
      if (serialized !== previousSnapshot) {
        send("snapshot", projected);
        previousSnapshot = serialized;
      }
    } catch {}
  };
  const timer = setInterval(snapshot, 2000);
  try {
    const result = await orchestrator.prepareRegression(
      layout,
      request.action === "resume"
        ? { resume: id, environment, onPlatformReady: snapshot }
        : { ...options, onPlatformReady: snapshot },
      {
        createPreparation: (l: any, o: any) => {
          const state = stateModule.createPreparation(l, o);
          id = state.id;
          send("identity", { id, branch: state.branch });
          return state;
        },
      },
    );
    send("result", view(result));
  } catch (error) {
    snapshot();
    throw error;
  } finally {
    clearInterval(timer);
  }
}
main().catch((error) => {
  send("error", { reason: safeMessage(error) });
  process.exitCode = 1;
});
