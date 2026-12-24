import { FlowReadError } from "./personal-flow";
import { createServer, request } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { once } from "node:events";
import { query } from "./db";
import { isMember, memberGrant, permitted } from "./team-policy";
import type { Feature } from "../team-policy";

// Private local IPC only. The browser cannot call this listener or supply its messages.
// One unguessable socket per login, protected by a mode 0700 directory.
type Call =
  | { kind: "status" }
  | { kind: "answer"; prompt: string; images: string[]; provider?: string }
  | { kind: "flow"; key: string }
  | { kind: "fixtures" };
export async function listenPersonal(
  id: string,
  handle: (message: Call, signal: AbortSignal) => Promise<unknown>,
) {
  if (!isMember(id)) throw Error("Invalid account");
  const dir = await mkdtemp("/tmp/qa-personal-");
  const socket = dir + "/worker.sock";
  const server = createServer(async (req, res) => {
    const abort = new AbortController();
    res.on("close", () => abort.abort());
    try {
      let data = "";
      req.setEncoding("utf8");
      for await (const part of req) {
        data += part;
        if (data.length > 2e6) throw Error();
      }
      const out = await handle(JSON.parse(data), abort.signal);
      res.end(JSON.stringify(out));
    } catch (error) {
      res.statusCode = 409;
      res.end(error instanceof FlowReadError ? error.code : "");
    }
  });
  async function close() {
    server.close();
    server.closeAllConnections();
    await rm(dir, { recursive: true, force: true });
    await query(
      "UPDATE team_accounts SET socket_path=NULL WHERE user_id=$1 AND socket_path=$2",
      [id, socket],
    );
  }
  try {
    server.listen(socket);
    await once(server, "listening");
    await query(
      "UPDATE team_accounts SET socket_path=$2,connected_at=now() WHERE user_id=$1",
      [id, socket],
    );
    return close;
  } catch (e) {
    await close();
    throw e;
  }
}
export async function personalCall(
  id: string,
  message: Call,
  signal?: AbortSignal,
) {
  const unavailable =
    message.kind === "flow"
      ? new FlowReadError("unavailable")
      : Error(
          message.kind === "fixtures"
            ? "Connect your own Flow account in Connections and check issue access."
            : "Personal provider unavailable. Check Connections and try again.",
        );
  if (!isMember(id)) throw unavailable;
  const [row] = await query(
    "SELECT socket_path FROM team_accounts WHERE user_id=$1",
    [id],
  );
  const socketPath = row?.socket_path;
  if (
    !socketPath ||
    !/^\/tmp\/qa-personal-[a-zA-Z0-9]+\/worker\.sock$/.test(socketPath)
  )
    throw unavailable;
  return new Promise<any>((resolve, reject) => {
    const fail = () => reject(unavailable);
    const req = request(
      { socketPath, method: "POST", agent: false, signal, timeout: 210000 },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (part) => (data += part));
        res.on("error", fail);
        res.on("end", () => {
          try {
            if (res.statusCode !== 200) {
              if (message.kind === "flow")
                return reject(FlowReadError.decode(data));
              throw unavailable;
            }
            resolve(JSON.parse(data));
          } catch {
            fail();
          }
        });
      },
    );
    req.on("timeout", () => req.destroy(unavailable));
    req.on("error", fail);
    req.end(JSON.stringify(message));
  });
}
export async function jobAllowed(
  row: {
    user_id: string;
    project: string;
    created_at?: Date;
    updated_at?: Date;
  },
  feature: Feature | "write",
) {
  if (row.user_id === "owner") return true;
  if (
    !isMember(row.user_id) ||
    !permitted(await memberGrant(row.user_id, row.project), feature)
  )
    return false;
  try {
    const state = await personalCall(row.user_id, { kind: "status" });
    return (
      !!row.created_at &&
      new Date(row.updated_at ?? row.created_at).getTime() >= state.since
    );
  } catch {
    return false;
  }
}
