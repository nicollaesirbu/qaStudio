import { isMember } from "./team-policy";
import { personalCall } from "./team-link";
import { homedir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
const exec = promisify(execFile);
export async function flowRead(userId: string, key: string) {
  if (isMember(userId)) return personalCall(userId, { kind: "flow", key });
  if (userId !== "owner")
    throw Error("A personal Flow connection is required for this user");
  if (!/^[A-Z][A-Z0-9]*-\d+$/.test(key))
    throw Error("Use a Flow issue key such as FL-123");
  const cli =
    process.env.FLOW_EXECUTABLE || join(homedir(), ".local", "bin", "flow");
  const run = async (args: string[]) =>
    JSON.parse(
      (
        await exec(cli, [...args, "--project-id", "intra-hub-dev", "--json"], {
          timeout: 20000,
          maxBuffer: 2e6,
        })
      ).stdout,
    );
  const identity = await run(["whoami"]);
  if (
    !process.env.FLOW_OWNER_UID ||
    identity.uid !== process.env.FLOW_OWNER_UID
  )
    throw Error("Flow identity does not match the configured owner");
  return run(["issue", "show", key]);
}
