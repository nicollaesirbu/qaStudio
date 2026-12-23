import { readdir, lstat, realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { frameworkModule } from "./mobile-devices";
import { preparationId, safeMessage } from "./mobile-domain";
import { nativeFilter } from "./native-domain";
import { readNativeReport } from "./native-report";
export const nativeExecution = z
  .object({
    attemptId: z.string().uuid(),
    platform: z.enum(["Android", "IOS"]),
    deviceId: z.string().regex(/^[A-Za-z0-9_.:-]{1,200}$/),
    candidateSha: z.string().regex(/^[a-f0-9]{40}$/),
    buildToken: z.string().min(1).max(1000),
    fixtures: z.array(z.string()).max(2000),
    expected: z.array(z.string()).max(20000),
  })
  .strict();
export function pinnedInvocation(
  launch: any,
  payload: z.infer<typeof nativeExecution>,
  runName: string,
) {
  return (layout: any, state: any, options: any, environment: any) => {
    const artifact = (state.artifacts || state.published)?.[
      payload.platform.toLowerCase()
    ];
    if (
      state.candidateSha !== payload.candidateSha ||
      artifact?.buildToken !== payload.buildToken
    )
      throw Error(
        "Prepared build changed since review. Start a newly reviewed run.",
      );
    const invocation = launch.regressionInvocation(
      layout,
      state,
      options,
      environment,
    );
    const args = [...invocation.args];
    for (const [flag, value] of [
      ["--run-name", runName],
      ["--filter", nativeFilter(payload.fixtures)],
    ]) {
      const index = args.indexOf(flag);
      if (index < 0) throw Error("Unsupported prepared runner invocation.");
      args[index + 1] = value;
    }
    return {
      ...invocation,
      args,
      env: {
        ...invocation.env,
        [payload.platform === "Android"
          ? "JM3_AUTOMATION_ANDROID_DEVICE_ID"
          : "JM3_AUTOMATION_IOS_DEVICE_ID"]: payload.deviceId,
      },
    };
  };
}
export async function executePreparedNative(
  root: string,
  layout: any,
  request: any,
  environment: any,
) {
  const payload = nativeExecution.parse(request.execution),
    id = preparationId.parse(request.preparationId);
  const runName = "qastudio-" + payload.attemptId;
  const launch = await frameworkModule(root, "regression-preparation/launch");
  const trx = await frameworkModule(root, "jm3-runner/trx");
  const parent = resolve(root, "TestResults/Regression");
  const locate = async () => {
    const names = (await readdir(parent).catch(() => [])).filter((n) =>
      new RegExp("^\\d{8}-\\d{6}__" + runName + "(?:__\\d+)?$").test(n),
    );
    if (names.length !== 1)
      throw Error("Unique attempt report directory missing or ambiguous.");
    const directory = resolve(parent, names[0]);
    if (
      (await lstat(directory)).isSymbolicLink() ||
      (await realpath(directory)) !== directory
    )
      throw Error("Report directory must not be a symlink.");
    return directory;
  };
  let outcome: any,
    executionError = "";
  try {
    outcome = await launch.runPreparedRegression(
      layout,
      {
        platform: payload.platform,
        preparation: id,
        environment,
        recordVideoOnFailure: true,
        openReport: false,
        console: "compact",
      },
      { regressionInvocation: pinnedInvocation(launch, payload, runName) },
    );
  } catch (error) {
    executionError = safeMessage(error);
  }
  let directory: string;
  try {
    directory = await locate();
  } catch (error) {
    throw Error(executionError || safeMessage(error));
  }
  try {
    const report = await readNativeReport(
      directory,
      runName,
      payload.platform,
      outcome?.code ?? null,
      trx.readTrx,
      payload.expected,
    );
    if (executionError) report.problems.push(executionError);
    return { ...report, directory, exitCode: outcome?.code ?? null };
  } catch {
    return {
      directory,
      exitCode: outcome?.code ?? null,
      results: [],
      problems: [
        executionError ||
          "Incomplete or invalid native report; no passing result inferred.",
      ],
      evidence: [
        "console.log",
        "runner.log",
        "results.trx",
        "execution-summary.json",
      ].map((p) => ({ path: resolve(directory, p) })),
      runName,
    };
  }
}
