import { randomBytes } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { denied, isMember, saveMember } from "./team-policy";
import { listenPersonal } from "./team-link";
import {
  readPersonalIssue,
  FlowReadError,
  flowToken,
  personalFlow,
  type FlowAccount,
} from "./personal-flow";
import type { Tester } from "./team-portal";
import { headlessTarget } from "./headless-target";
import { query } from "./db";
import { appVersion } from "../version";

// This capability is only passed between the portal and the local router, never to a client.
const actors = new Map<string, { id: string; email: string; name: string }>();
export const internalActor = (value: unknown) =>
  typeof value === "string" ? actors.get(value) : undefined;
const request = z.strictObject({
  method: z.enum(["GET", "POST", "PATCH"]),
  path: z.string().max(512),
  body: z.record(z.string(), z.unknown()).optional(),
  file: z.boolean().optional(),
});
const project =
  /^\/projects\/(FL|JM3)\/(stories(?:\/[A-Z][A-Z0-9]*-\d+\/(cases\.csv|analysis\.xlsx|browser-runs))?|cases(?:\/[0-9a-f-]+\/(steps|clarification))?|sources|search|messages(?:\/clear)?|runs|executions|automations|automation-repository|regressions|regression-config|mobile-config|mobile-jobs|native-runs)$/;
const resource =
  /^\/(runs|cases|executions|automations|regressions|mobile-jobs|native-runs)\/[0-9a-f-]+(?:\/(cancel|start|validate|commit|rerun|resume|analyze|report|validation\/[a-z-]+|run-report\/(json|xlsx)|evidence\/[a-zA-Z0-9_-]+(?:\.[a-z]+|\/[a-zA-Z0-9_-]+)|analyses\/[a-f0-9-]+\/cancel|attempts\/\d+))?$/;
const previousValidation =
  /^\/automations\/([0-9a-f-]+)\/validation\/(?:independent|repeat-parallel)\?(?:run=([0-9a-f-]+)|legacy=true)$/;
const uuid = z.string().uuid();
export function allowedRoute(path: string, method: string) {
  // Only the two read-only validation report paths accept a history selector.
  const report = previousValidation.exec(path);
  if (report)
    return (
      method === "GET" &&
      uuid.safeParse(report[1]).success &&
      (report[2] === undefined || uuid.safeParse(report[2]).success)
    );

  if (
    !/^\/[A-Za-z0-9_./-]+(?:\?(?:storyId|agent)=[A-Za-z0-9-]+(?:&(?:storyId|agent)=[A-Za-z0-9-]+)?)?$/.test(
      path,
    )
  )
    return false;
  const base = path.split("?")[0];
  if (method !== "GET" && base.endsWith("/analysis.xlsx")) return false;
  if (method !== "GET" && base.endsWith("/mobile-config")) return false;
  return project.test(base) || resource.test(base);
}
export class TeamWorkspace {
  private flow?: FlowAccount;
  private stop?: () => Promise<void>;
  private closed = false;
  private since = Date.now();
  private connecting = false;
  private actor?: { id: string; email: string; name: string };
  constructor(
    private app: FastifyInstance,
    private tester: Tester,
    private flowRequest = fetch,
  ) {}
  async open(approvedId?: string) {
    const email = this.tester.email;
    const id = approvedId ?? (await saveMember(email)).id;
    if (!isMember(id)) throw denied();
    this.actor = { id, email, name: email.split("@")[0] };
    this.stop = await listenPersonal(id, async (message, signal) => {
      if (this.closed) throw denied();
      switch (message.kind) {
        case "status":
          return { since: this.since, provider: this.tester.currentProvider() };
        case "answer":
          return this.tester.answer(
            message.prompt,
            signal,
            message.images,
            message.provider,
          );
        case "flow": {
          const account = this.flow;
          const issue = await readPersonalIssue(
            account,
            message.key,
            signal,
            this.flowRequest,
          );
          if (this.closed || this.flow !== account)
            throw new FlowReadError("disconnected");
          return issue;
        }
        // Only the trusted execution worker needs a scoped copy to finish owned fixture cleanup after disconnect.
        case "fixtures":
          if (!this.flow) throw denied();
          return this.flow;
      }
    });
  }
  async close() {
    this.closed = true;
    this.flow = undefined;
    await this.stop?.();
  }
  get connected() {
    return !!this.flow;
  }
  async connect(input: unknown) {
    const { token } = z
      .strictObject({ token: flowToken.nullable() })
      .parse(input);
    if (this.connecting || this.closed) throw denied();
    if (!token) {
      this.flow = undefined;
      return;
    }
    this.connecting = true;
    try {
      const account = { email: this.tester.email, token, uid: "" };
      const me = await personalFlow(account, ["whoami"]);
      if (this.closed) throw denied();
      this.flow = { ...account, uid: me.uid };
    } finally {
      this.connecting = false;
    }
  }
  async dispatch(input: unknown) {
    if (!this.actor || this.closed) throw denied();
    const { method, path, body, file } = request.parse(input);
    if (method === "GET" && path === "/config") return { version: appVersion };
    const provider = this.tester.currentProvider();
    if (method === "GET" && path === "/integrations")
      return { codex: { available: !!provider, provider }, items: [] };
    if (method === "GET" && path === "/me") {
      const projects = await query(
        "SELECT m.project, t.grants->m.project->>'role' AS role,t.grants->m.project->'permissions' AS permissions FROM team_accounts t JOIN memberships m ON t.user_id=m.user_id JOIN users u ON u.id=m.user_id WHERE u.active AND m.user_id=$1 AND t.socket_path IS NOT NULL ORDER BY m.project",
        [this.actor.id],
      );
      return {
        user: this.actor,
        projects: projects.map((p) => {
          try {
            if (
              !p.permissions.some((feature: string) =>
                ["execute", "regress"].includes(feature),
              )
            )
              return p;
            return { ...p, target: headlessTarget(p.project) };
          } catch {
            return p;
          }
        }),
      };
    }
    if (!allowedRoute(path, method) || (file && method !== "GET"))
      throw denied();
    const capability = randomBytes(32).toString("hex");
    actors.set(capability, this.actor);
    try {
      const result = await this.app.inject({
        method,
        url: "/api" + path,
        headers: {
          "x-studio-internal": capability,
          origin: process.env.APP_ORIGIN || "http://127.0.0.1:5173",
        },
        ...(method === "GET" ? {} : { payload: body ?? {} }),
      });
      if (result.statusCode >= 400) {
        const message = result.headers["content-type"]?.includes(
          "application/json",
        )
          ? result.json().error
          : "Action unavailable.";
        throw Object.assign(Error(message), { statusCode: result.statusCode });
      }
      if (file) {
        const name = String(result.headers["content-disposition"] ?? "").match(
          /filename="?([A-Za-z0-9_.-]+)/,
        )?.[1];
        return {
          bytes: result.rawPayload.toString("base64"),
          type: result.headers["content-type"],
          name: name ?? path.split("?")[0].split("/").at(-1),
        };
      }
      return result.json();
    } finally {
      actors.delete(capability);
    }
  }
}
