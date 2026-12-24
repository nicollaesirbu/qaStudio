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
