import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import {
  defaults,
  resolveSelection,
  settingsSchema,
  listModels,
  aiSettingsRoutes,
} from "../server/ai-settings";
import { runCodex } from "../server/codex";
import { db, query } from "../server/db";
import Fastify from "fastify";
const models = [
  {
    id: "first",
    name: "First",
    efforts: ["low", "high"],
    defaultEffort: "low",
    isDefault: true,
  },
  {
    id: "second",
    name: "Second",
    efforts: ["medium"],
    defaultEffort: "medium",
    isDefault: false,
  },
];
after(() => db.end());
test("global defaults, individual overrides and supported reasoning are resolved independently", () => {
  const config = defaults();
  assert.deepEqual(resolveSelection(config, "analysis", models), {
    model: "first",
    effort: "low",
  });
  config.global = { model: "first", effort: "high" };
  assert.equal(resolveSelection(config, "executor", models).effort, "high");
  config.agents.executor = { model: "second", effort: "medium" };
  assert.deepEqual(resolveSelection(config, "executor", models), {
    model: "second",
    effort: "medium",
  });
  assert.equal(resolveSelection(config, "analysis", models).model, "first");
  config.agents.executor.effort = null;
  assert.throws(
    () => resolveSelection(config, "executor", models),
    /unsupported/,
  );
  config.global.model = "removed";
  assert.throws(
    () => resolveSelection(config, "analysis", models),
    /unavailable/,
  );
  assert.equal(
    settingsSchema.safeParse({ ...defaults(), secret: "no" }).success,
    false,
  );
});
test("catalog pagination and explicit model and reasoning reach the CLI", async () => {
  const dir = await mkdtemp(tmpdir() + "/qa-ai-");
  const fake = dir + "/codex";
  try {
    await writeFile(
      fake,
      `#!/usr/bin/env node
const readline = require('node:readline');
if (process.argv.includes('app-server')) {
 readline.createInterface({input:process.stdin}).on('line', line => {
  const m=JSON.parse(line);
  if(m.method==='initialize') console.log(JSON.stringify({id:m.id,result:{}}));
  if(m.method==='model/list') console.log(JSON.stringify({id:m.id,result:{data:[{model:m.params.cursor?'second':'first',displayName:'Model',supportedReasoningEfforts:[{reasoningEffort:'high'}],defaultReasoningEffort:'high',isDefault:!m.params.cursor}],nextCursor:m.params.cursor?null:'page2'}}));
 });
} else { process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(process.argv.slice(2))}}))); }
`,
      { mode: 0o700 },
    );
    assert.equal((await listModels(fake)).length, 2);
    const result = await runCodex(
      "test",
      new AbortController().signal,
      fake,
      [],
      { model: "second", effort: "medium" },
    );
    const args = JSON.parse(result.text);
    assert.equal(args[args.indexOf("--model") + 1], "second");
    assert.equal(args[args.indexOf("--effort") + 1], "medium");
    assert.ok(args.includes("--ignore-user-config"));
    const app = Fastify();
    app.addHook("onRequest", async (req) => {
      req.actor = {
        id: req.headers["x-owner"] === "yes" ? "owner" : "tester",
        name: "Test",
        email: "test@example.test",
      };
    });
    aiSettingsRoutes(app);
    assert.equal(
      (await app.inject({ url: "/api/settings/ai" })).statusCode,
      403,
    );
    const [previousSettings] = await query(
      "SELECT config FROM ai_settings WHERE user_id='owner'",
    );
    const oldCommand = process.env.CODEX_EXECUTABLE;
    const oldEnabled = process.env.CODEX_LOCAL_ENABLED;
    // The test provider exposes only catalog metadata and a login status.
    const content = await import("node:fs/promises").then((fs) =>
      fs.readFile(fake, "utf8"),
    );
    await writeFile(
      fake,
      content.replace(
        "const readline",
        "if(process.argv.includes('login')) { console.log('Logged in using ChatGPT'); process.exit(0); }\nconst readline",
      ),
    );
    process.env.CODEX_EXECUTABLE = fake;
    process.env.CODEX_LOCAL_ENABLED = "true";
    try {
      const config = defaults();
      config.global = { model: "first", effort: "high" };
      config.agents.automation = { model: "second", effort: "high" };
      assert.equal(
        (
          await app.inject({
            method: "PUT",
            url: "/api/settings/ai",
            headers: { "x-owner": "yes" },
            payload: config,
          })
        ).statusCode,
        200,
      );
      assert.deepEqual(
        (
          await app.inject({
            url: "/api/settings/ai",
            headers: { "x-owner": "yes" },
          })
        ).json().config,
        config,
      );
      config.agents.analysis.effort = "invalid";
      assert.equal(
        (
          await app.inject({
            method: "PUT",
            url: "/api/settings/ai",
            headers: { "x-owner": "yes" },
            payload: config,
          })
        ).statusCode,
        400,
      );
    } finally {
      if (oldCommand === undefined) delete process.env.CODEX_EXECUTABLE;
      else process.env.CODEX_EXECUTABLE = oldCommand;
      if (oldEnabled === undefined) delete process.env.CODEX_LOCAL_ENABLED;
      else process.env.CODEX_LOCAL_ENABLED = oldEnabled;
      if (previousSettings)
        await query("UPDATE ai_settings SET config=$1 WHERE user_id='owner'", [
          previousSettings.config,
        ]);
      else await query("DELETE FROM ai_settings WHERE user_id='owner'");
      await app.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
