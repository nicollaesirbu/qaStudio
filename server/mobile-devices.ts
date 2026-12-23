import { access } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { randomUUID } from "node:crypto";
import { capture } from "./mobile-process";
import { safeMessage, text, type MobileConfig } from "./mobile-domain";
export async function frameworkModule(root: string, name: string) {
  return import(pathToFileURL(resolve(root, "scripts", name + ".mjs")).href);
}
export function registeredApps(data: any) {
  if (data?.success !== true)
    throw Error(
      "AltTester server query failed. Start Desktop and verify host/port/TLS.",
    );
  const list =
    data.apps ??
    data.data?.apps ??
    (Array.isArray(data.data) ? data.data : undefined);
  if (!Array.isArray(list))
    throw Error(
      "Unsupported AltTester app inventory response; no app identity was inferred.",
    );
  return list.map((a: any) => {
    const id = String(a.app_id ?? a.id ?? a.appId ?? "");
    if (!/^[A-Za-z0-9_.:-]{1,200}$/.test(id))
      throw Error("Invalid AltTester registration ID.");
    return {
      id,
      name: text(a.app_name ?? a.name ?? a.appName, 200),
      platform: text(a.platform, 30),
      deviceInstanceId: text(a.device_instance_id ?? a.deviceInstanceId, 200),
    };
  });
}
export async function checkAltTester(
  config: MobileConfig,
  root: string,
  env: NodeJS.ProcessEnv,
  run = capture,
) {
  const executable =
    process.env.ALTTESTER_EXECUTABLE ||
    resolve(process.env.HOME || "", ".alttester/CLI/alttester");
  const common = [
    "--host",
    config.altHost,
    "--port",
    String(config.altPort),
    "--output-mode",
    "json",
  ];
  const query = async (args: string[]) => {
    const r = await run(executable, [...args, ...common], root, env, 20000);
    let data;
    try {
      data = JSON.parse(r.stdout);
    } catch {
      throw Error("AltTester did not return a valid JSON response.");
    }
    if (r.exitCode !== 0 || data.success !== true)
      throw Error(
        "AltTester command failed: " +
          safeMessage(
            data.error || data.message || "server or license unavailable",
          ),
      );
    return data;
  };
  const result: any = {
    serverReachable: false,
    apps: [],
    probes: {},
    ok: false,
    checkedAt: new Date().toISOString(),
  };
  try {
    const data = await query([
      "apps",
      "--timeout",
      "5",
      ...(config.altSecure ? ["--use-secure"] : []),
    ]);
    result.apps = registeredApps(data);
    result.serverReachable = true;
    // Sequential, unique owned sessions: never disconnect an existing Inspector/runner.
    for (const [platform, id] of [
      ["android", config.androidAppId],
      ["ios", config.iosAppId],
    ]) {
      const app = result.apps.find(
        (a: any) => a.id === id && a.platform.toLowerCase() === platform,
      );
      if (!id || !app) {
        result.probes[platform] = {
          ok: false,
          reason:
            "Select a current registration ID for this platform. Registration alone is not a live driver check.",
        };
        continue;
      }
      const session = "qa-studio-" + randomUUID();
      const probe: any = {
        ok: false,
        appId: id,
        deviceInstanceId: app.deviceInstanceId,
        session,
      };
      try {
        await query([
          "connect",
          "--app-id",
          id,
          "--platform",
          platform === "ios" ? "iOS" : "Android",
          "--session",
          session,
          "--timeout",
          "5",
          "--idle-timeout",
          "30",
          ...(config.altSecure ? ["--use-secure"] : []),
        ]);
        const scene = await query(["scene", "--session", session]);
        probe.ok = true;
        probe.scene = text(
          scene.scene ??
            scene.scene_name ??
            scene.data?.scene ??
            scene.data?.sceneName ??
            "Scene query succeeded",
          200,
        );
      } catch (e) {
        probe.reason = safeMessage(e);
      } finally {
        try {
          await query(["disconnect", "--session", session]);
          probe.cleanedUp = true;
        } catch {
          probe.cleanedUp = false;
          probe.ok = false;
          probe.reason =
            "Owned probe session cleanup could not be verified; its idle timeout is 30 seconds. Inspect this session only.";
        }
      }
      result.probes[platform] = probe;
    }
    result.ok = ["android", "ios"].every((p) => result.probes[p]?.ok);
  } catch (e) {
    result.reason = safeMessage(e);
  }
  return result;
}
export async function checkMobileDevices(
  config: MobileConfig,
  root: string,
  env: NodeJS.ProcessEnv,
) {
  const report: any = {
    ok: false,
    checkedAt: new Date().toISOString(),
    android: { ok: false, inventory: [] },
    ios: { ok: false, inventory: [] },
  };
  const environment = {
    ...env,
    ...(config.androidDeviceId
      ? { JM3_AUTOMATION_ANDROID_DEVICE_ID: config.androidDeviceId }
      : {}),
    ...(config.iosDeviceId
      ? { JM3_AUTOMATION_IOS_DEVICE_ID: config.iosDeviceId }
      : {}),
  };
  const run = async (program: string, args: string[]) => {
    const r = await capture(program, args, root, environment);
    if (args[0] === "devices") {
      const core = await frameworkModule(root, "jm3-runner/core");
      report.android.inventory = core.parseAdbDeviceRows(r.stdout);
    }
    if (args[0] === "devicectl" && args[1] === "list") {
      try {
        report.ios.inventory = JSON.parse(r.stdout).result.devices.map(
          (d: any) => ({
            id: text(
              d.hardwareProperties?.udid ?? d.properties?.hardware?.udid,
            ),
            name: text(d.deviceProperties?.name ?? d.name),
            state: text(d.connectionProperties?.tunnelState),
          }),
        );
      } catch {}
    }
    return r;
  };
  try {
    const mod = await frameworkModule(
      root,
      "jm3-runner/android-device-selection",
    );
    report.android.selectedDeviceId = await mod.chooseAndroidDevice({
      projectDirectory: root,
      environment,
      run,
      interactive: false,
      requirePhysical: true,
      log: () => {},
    });
    report.android.ok = true;
  } catch (e) {
    report.android.reason = safeMessage(e);
  }
  try {
    const mod = await frameworkModule(root, "jm3-runner/ios-device-selection");
    report.ios.selectedDeviceId = await mod.chooseIosDevice({
      projectDirectory: root,
      environment,
      run,
      interactive: false,
      openTerminal: () => null,
      log: () => {},
    });
    report.ios.ok = true;
    report.ios.usbVerified = true;
  } catch (e) {
    report.ios.reason = safeMessage(e);
  }
  try {
    const mod = await frameworkModule(root, "jm3-runner/ios-native-alerts");
    const setup = mod.resolveIosNativeAlertSetup({
      projectDirectory: root,
      environment,
    });
    mod.validateIosNativeAlertSetup(
      {
        ...setup,
        deviceId:
          report.ios.selectedDeviceId ||
          config.iosDeviceId ||
          "configuration-check-only",
      },
      { environment },
    );
    if (setup.xcodeConfigFile) await access(setup.xcodeConfigFile);
    report.ios.wda = {
      configured: true,
      usePreinstalledWda: setup.usePreinstalledWda,
      runtimeVerified: false,
    };
  } catch (e) {
    report.ios.wda = {
      configured: false,
      reason: safeMessage(e),
      runtimeVerified: false,
    };
  }
  report.alttester = await checkAltTester(config, root, environment);
  report.ok =
    report.android.ok &&
    report.ios.ok &&
    report.ios.wda.configured &&
    report.alttester.ok;
  report.note =
    "Read-only checks and temporary AltTester scene probes. No install, launch, uninstall, ADB reverse, WDA session or device test. Select registration IDs that belong to the intended devices; the probe does not infer that association.";
  return report;
}
