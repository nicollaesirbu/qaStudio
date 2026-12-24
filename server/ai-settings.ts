import { providerCapacity } from "./provider-capacity";
import type { CodexAnswer } from "./codex";
import { personalCall } from "./team-link";
import { appVersion } from "../version";
import { z } from "zod";
import { query } from "./db";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { executable, childEnv, codexStatus, runCodex } from "./codex";
import type { FastifyInstance } from "fastify";

export const agentKeys = [
  "analysis",
  "executor",
  "automation",
  "regression",
  "failure",
] as const;
export type AIAgent = (typeof agentKeys)[number];
const selection = z
  .object({
    model: z.string().max(160).nullable(),
    effort: z.string().max(30).nullable(),
  })
  .strict();
export const settingsSchema = z
  .object({
    global: selection,
    agents: z
      .object({
        analysis: selection,
        executor: selection,
        automation: selection,
        regression: selection,
        failure: selection,
      })
      .strict(),
  })
  .strict();
export type AISettings = z.infer<typeof settingsSchema>;
export type Model = {
  id: string;
  name: string;
  efforts: string[];
  defaultEffort: string;
  isDefault: boolean;
};
export const defaults = (): AISettings => ({
  global: { model: null, effort: null },
  agents: Object.fromEntries(
    agentKeys.map((k) => [k, { model: null, effort: null }]),
  ) as AISettings["agents"],
});
export function resolveSelection(
  settings: AISettings,
  agent: AIAgent,
  models: Model[],
) {
  const item = settings.agents[agent];
  const model =
    models.find((m) => m.id === (item.model ?? settings.global.model)) ??
    (!(item.model ?? settings.global.model)
      ? models.find((m) => m.isDefault)
      : undefined);
  if (!model)
    throw Error("The selected model is unavailable. Review AI Configuration.");
  const effort = item.effort ?? settings.global.effort ?? model.defaultEffort;
  if (!model.efforts.includes(effort))
    throw Error(
      "The reasoning level is unsupported for " +
        model.name +
        ". Review AI Configuration.",
    );
  return { model: model.id, effort };
}
export function listModels(command = executable()): Promise<Model[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, ["app-server", "--stdio"], {
      env: childEnv(),
      stdio: ["pipe", "pipe", "pipe"],
    });
    const lines = createInterface({ input: child.stdout });
    let done = false,
      bytes = 0,
      page = 1;
    const models: Model[] = [];
    const finish = (error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      lines.close();
      child.stdin.end();
      child.kill();
      const kill = setTimeout(() => child.kill("SIGKILL"), 2000);
      kill.unref();
      child.once("close", () => clearTimeout(kill));
      error ? reject(error) : resolve(models);
    };
    const timer = setTimeout(
      () =>
        finish(
          Error(
            "Model discovery timed out. Check the Codex connection and retry.",
          ),
        ),
      20000,
    );
    const send = (message: unknown) =>
      child.stdin.write(JSON.stringify(message) + "\n");
    child.stdin.on("error", () =>
      finish(Error("Model discovery connection closed.")),
    );
    child.stderr.resume();
    child.on("error", () =>
      finish(Error("Codex model discovery could not start.")),
    );
    child.on("close", () => {
      if (!done)
        finish(Error("Codex model discovery ended before completion."));
    });
    lines.on("line", (line) => {
      if (done) return;
      bytes += line.length;
      if (bytes > 2e6)
        return finish(Error("Model discovery exceeded its response limit."));
      try {
        const message = JSON.parse(line);
        if (message.error)
          return finish(Error("Codex could not list available models."));
        if (message.id === 0) {
          send({ method: "initialized", params: {} });
          send({ id: page, method: "model/list", params: { limit: 100 } });
        } else if (message.id === page && message.result) {
          for (const m of message.result.data)
            if (!m.hidden)
              models.push({
                id: m.model,
                name: m.displayName,
                efforts: m.supportedReasoningEfforts.map(
                  (e: any) => e.reasoningEffort,
                ),
                defaultEffort: m.defaultReasoningEffort,
                isDefault: m.isDefault,
              });
          if (message.result.nextCursor && page < 20)
            send({
              id: ++page,
              method: "model/list",
              params: { limit: 100, cursor: message.result.nextCursor },
            });
          else
            finish(
              models.length
                ? undefined
                : Error("No models are available for this connection."),
            );
        }
      } catch {
        finish(Error("Codex returned an unsupported model catalog."));
      }
    });
    send({
      id: 0,
      method: "initialize",
      params: { clientInfo: { name: "qa_studio", version: appVersion } },
    });
  });
}
export async function readSettings() {
  const [row] = await query(
    "SELECT config FROM ai_settings WHERE user_id='owner'",
  );
  return row ? settingsSchema.parse(row.config) : defaults();
}
const requestSlot = providerCapacity(3);
export async function runConfigured(
  userId: string,
  prompt: string,
  signal: AbortSignal,
  agent: AIAgent,
  images: string[] = [],
  provider?: string,
): Promise<CodexAnswer> {
  if (userId !== "owner")
    return personalCall(
      userId,
      { kind: "answer", prompt, images, provider },
      signal,
    );
  return requestSlot(signal, async () => {
    const status = await codexStatus("owner");
    if (!status.available) throw Error(status.reason);
    const choice = resolveSelection(
      await readSettings(),
      agent,
      await listModels(),
    );
    if (signal.aborted) throw Error("Codex request cancelled.");
    const [record] = await query(
      "INSERT INTO ai_invocations(agent,model,effort) VALUES($1,$2,$3) RETURNING id",
      [agent, choice.model, choice.effort],
    );
    try {
      const answer = await runCodex(prompt, signal, undefined, images, choice);
      await query(
        "UPDATE ai_invocations SET state='completed',finished_at=now() WHERE id=$1",
        [record.id],
      );
      return { ...answer, configuration: choice };
    } catch (error) {
      await query(
        "UPDATE ai_invocations SET state='failed',finished_at=now() WHERE id=$1",
        [record.id],
      );
      throw error;
    }
  });
}
export function aiSettingsRoutes(app: FastifyInstance) {
  const owner = (req: any) => {
    if (req.actor.id !== "owner")
      throw Object.assign(
        Error("AI Configuration is available to the local owner."),
        { statusCode: 403 },
      );
  };
  app.get("/api/settings/ai", async (req) => {
    owner(req);
    let models: Model[] = [],
      error = "";
    try {
      const status = await codexStatus(req.actor.id);
      if (!status.available) throw Error(status.reason);
      models = await listModels();
    } catch (e: any) {
      error = e.message;
    }
    return {
      config: await readSettings(),
      models,
      error,
      history: await query(
        "SELECT * FROM ai_invocations ORDER BY id DESC LIMIT 30",
      ),
    };
  });
  app.put("/api/settings/ai", async (req) => {
    owner(req);
    const config = settingsSchema.parse(req.body);
    const status = await codexStatus(req.actor.id);
    if (!status.available)
      throw Object.assign(Error(status.reason), { statusCode: 409 });
    const models = await listModels();
    try {
      resolveSelection(
        { ...config, agents: defaults().agents },
        "analysis",
        models,
      );
      for (const agent of agentKeys) resolveSelection(config, agent, models);
    } catch (error: any) {
      throw Object.assign(error, { statusCode: 400 });
    }
    await query(
      "INSERT INTO ai_settings(user_id,config) VALUES('owner',$1) ON CONFLICT(user_id) DO UPDATE SET config=$1,updated_at=now()",
      [config],
    );
    return { config: await readSettings() };
  });
}
