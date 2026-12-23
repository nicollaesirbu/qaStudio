import { readFile, access } from "node:fs/promises";
import { resolve } from "node:path";
import { frameworkModule } from "./mobile-devices";
import { capture } from "./mobile-process";
import { safeMessage } from "./mobile-domain";
export async function inspectRuntimeSettings(
  root: string,
  environment: NodeJS.ProcessEnv,
) {
  const checks: { name: string; ok: boolean; detail: string }[] = [];
  try {
    const file = resolve(root, "JM3Autotests/appsettings.local.json");
    const local = JSON.parse(await readFile(file, "utf8"));
    if (!local || Array.isArray(local) || typeof local !== "object")
      throw Error("Local runtime settings must be a JSON object.");
    const ignored = await capture(
      "git",
      ["check-ignore", "--quiet", file],
      root,
      environment,
    );
    if (ignored.exitCode !== 0)
      throw Error("Local runtime settings must remain Git-ignored.");
    const defaults = JSON.parse(
      await readFile(resolve(root, "JM3Autotests/appsettings.json"), "utf8"),
    );
    const property = (o: any, name: string): any =>
      Object.entries(o || {}).find(
        ([k]) => k.toLowerCase() === name.toLowerCase(),
      )?.[1];
    for (const [platform, key] of [
      ["android", "apkPath"],
      ["ios", "appPath"],
    ])
      if (
        property(property(local, platform), key) ||
        property(property(defaults, platform), key)
      )
        throw Error(
          "Remove artifact path overrides; prepared regression requires permanent build paths.",
        );
    checks.push({
      name: "local-runtime-settings",
      ok: true,
      detail: "Valid ignored local settings with permanent artifact paths.",
    });
  } catch (e) {
    checks.push({
      name: "local-runtime-settings",
      ok: false,
      detail: safeMessage(e),
    });
  }
  try {
    const mod = await frameworkModule(root, "jm3-runner/ios-native-alerts");
    const setup = mod.resolveIosNativeAlertSetup({
      projectDirectory: root,
      environment,
    });
    mod.validateIosNativeAlertSetup(
      { ...setup, deviceId: setup.deviceId || "configuration-only" },
      { environment },
    );
    if (setup.xcodeConfigFile) await access(setup.xcodeConfigFile);
    checks.push({
      name: "wda-configuration",
      ok: true,
      detail:
        "WDA base identifier and signing configuration validated. Device pairing, Developer Mode, trust and runtime WDA are not certified by this check.",
    });
  } catch (e) {
    checks.push({
      name: "wda-configuration",
      ok: false,
      detail: safeMessage(e),
    });
  }
  const ok = checks.every((c) => c.ok);
  return {
    ok,
    checks,
    platforms: {
      android: {
        ok:
          checks.find((c) => c.name === "local-runtime-settings")?.ok === true,
      },
      ios: { ok },
    },
  };
}
