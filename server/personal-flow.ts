import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { homedir } from "node:os";
import { join } from "node:path";
import { mkdtemp, rm } from "node:fs/promises";
import { z } from "zod";
const exec = promisify(execFile);
export const flowToken = z
  .string()
  .trim()
  .min(12)
  .max(2048)
  .regex(/^[!-~]+$/);
export type FlowAccount = { email: string; token: string; uid: string };
export async function personalFlow(
  account: FlowAccount,
  args: string[],
  signal?: AbortSignal,
) {
  const home = await mkdtemp("/tmp/qa-flow-");
  try {
    const env = {
      PATH: process.env.PATH,
      HOME: home,
      XDG_CONFIG_HOME: home,
      AP_CREDENTIALS: join(home, "empty"),
      AP_TOKEN: flowToken.parse(account.token),
    };
    const run = async (parts: string[]) =>
      JSON.parse(
        (
          await exec(
            process.env.FLOW_EXECUTABLE ||
              join(homedir(), ".local", "bin", "flow"),
            [...parts, "--project-id", "intra-hub-dev", "--json"],
            { env, cwd: home, timeout: 20000, signal, maxBuffer: 8e6 },
          )
        ).stdout,
      );
    const me = await run(["whoami"]);
    if (
      !me.uid ||
      me.email?.toLowerCase() !== account.email ||
      me.uid === process.env.FLOW_OWNER_UID ||
      (account.uid && account.uid !== me.uid)
    )
      throw Error();
    if (args[0] === "whoami") return { uid: me.uid, email: account.email };
    return await run(args);
  } catch {
    throw Error(
      "Could not verify personal Flow access. Use a token for the invited email.",
    );
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

const messages = {
  disconnected:
    "Connect your Flow account in Connections before importing a story.",
  identity:
    "Could not verify personal Flow identity. Check the connection and reconnect with a token for the invited email.",
  rejected:
    "Flow rejected this token. Reconnect Flow in Connections with a valid personal token.",
  forbidden:
    "Flow denied access to this issue. Check your Flow project membership and issue permissions.",
  missing:
    "Flow could not find this issue for your account. Check the key and its visibility in Flow.",
  key: "Use a Flow issue key such as FL-25.",
  invalid:
    "Flow returned incomplete or mismatched issue data. Nothing was imported.",
  unavailable: "Flow is temporarily unavailable. Retry the import shortly.",
} as const;

// Only these fixed codes cross the worker channel. Never forward CLI output,
// raw API errors, headers or arbitrary exception text to the browser.
export class FlowReadError extends Error {
  constructor(readonly code: keyof typeof messages) {
    super(messages[code]);
  }
  static decode(value: string) {
    return new FlowReadError(
      Object.hasOwn(messages, value)
        ? (value as keyof typeof messages)
        : "unavailable",
    );
  }
}

const issueFields = z.object({
  key: z.string(),
  projectKey: z.string(),
  title: z.string().min(1),
  type: z.string().optional(),
  description: z.string().nullish(),
  updatedAt: z.union([z.string(), z.number()]).nullish(),
});

// The CLI's issue show also queries all issues in the project for rollups.
// A source import needs access to the requested record only.
export async function readPersonalIssue(
  account: FlowAccount | undefined,
  key: string,
  signal: AbortSignal,
  request = fetch,
) {
  if (!account) throw new FlowReadError("disconnected");
  if (!/^[A-Z][A-Z0-9]*-\d+$/.test(key) || key.length > 60)
    throw new FlowReadError("key");
  if (!account.uid) throw new FlowReadError("identity");
  try {
    await personalFlow(account, ["whoami"], signal);
  } catch {
    throw new FlowReadError("identity");
  }
  try {
    const response = await request(
      "https://intra-hub-dev.web.app/api/v1/issues/" + encodeURIComponent(key),
      {
        method: "GET",
        redirect: "error",
        cache: "no-store",
        signal: AbortSignal.any([signal, AbortSignal.timeout(20000)]),
        headers: {
          Authorization: "Bearer " + account.token,
          Accept: "application/json",
        },
      },
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new FlowReadError(
        response.status === 401
          ? "rejected"
          : response.status === 403
            ? "forbidden"
            : response.status === 404
              ? "missing"
              : "unavailable",
      );
    }
    const body = await response.json();
    const result = issueFields.safeParse(body?.issue ?? body?.data ?? body);
    if (
      !result.success ||
      result.data.key !== key ||
      result.data.projectKey !== key.split("-")[0]
    )
      throw new FlowReadError("invalid");
    return result.data;
  } catch (error) {
    if (error instanceof FlowReadError) throw error;
    throw new FlowReadError(
      error instanceof SyntaxError ? "invalid" : "unavailable",
    );
  }
}
