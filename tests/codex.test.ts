import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { resolve } from "node:path";
import {
  consumeEvent,
  childEnv,
  codexStatus,
  runCodex,
  promptFor,
} from "../server/codex";
test("only agent message and numeric usage pass through", () => {
  const state = { text: "", usage: null };
  consumeEvent(
    { type: "item.completed", item: { type: "reasoning", text: "private" } },
    state,
  );
  consumeEvent(
    {
      type: "item.completed",
      item: { type: "command_execution", text: "secret" },
    },
    state,
  );
  assert.equal(state.text, "");
  consumeEvent(
    {
      type: "item.completed",
      item: { type: "agent_message", text: "Final answer" },
    },
    state,
  );
  consumeEvent(
    { type: "turn.completed", usage: { input_tokens: 10, secret: "hidden" } },
    state,
  );
  assert.deepEqual(state, {
    text: "Final answer",
    usage: { input_tokens: 10 },
  });
});
test("child does not inherit database secrets or API billing credentials", () => {
  process.env.CODEX_API_KEY = "test-sensitive";
  process.env.OPENAI_API_KEY = "test-sensitive";
  const env = childEnv();
  assert.equal(env.CODEX_API_KEY, undefined);
  assert.equal(env.OPENAI_API_KEY, undefined);
  assert.equal(env.DATABASE_URL, undefined);
  assert.equal(env.LOCAL_ACCESS_TOKEN, undefined);
  delete process.env.CODEX_API_KEY;
  delete process.env.OPENAI_API_KEY;
});
test("other users never inherit owner CLI authentication", async () => {
  assert.equal((await codexStatus("tester")).available, false);
});
test("role prompt retains supplied conversation as data", () => {
  const s = promptFor("analysis", [
    { role: "user", body: "rewards are 50 coins" },
  ]);
  assert.match(s, /50 coins/);
  assert.match(s, /Do not invent missing business rules/);
});
test("JSONL chunks, stderr redaction, process failure and cancellation", async () => {
  const dir = await mkdtemp(resolve(".local/codex-test-"));
  const fake = dir + "/fake";
  async function script(body: string) {
    await writeFile(fake, "#!/usr/bin/env node\n" + body, { mode: 0o700 });
  }
  try {
    await script(
      "process.stdin.resume();process.stdin.on('end',()=>{console.error('SECRET');process.stdout.write(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'hello'}})+'\\n');process.stdout.write(JSON.stringify({type:'turn.completed',usage:{output_tokens:1}})+'\\n')})",
    );
    // Actual line delimiters, not escaped literals in the fake process.
    let content = await import("node:fs/promises").then((fs) =>
      fs.readFile(fake, "utf8"),
    );
    content = content.replaceAll("'\\\\n'", "'\\n'");
    await writeFile(fake, content, { mode: 0o700 });
    const answer = await runCodex("prompt", new AbortController().signal, fake);
    assert.equal(answer.text, "hello");
    await script("process.stderr.write('SECRET');process.exit(2)");
    await assert.rejects(
      runCodex("prompt", new AbortController().signal, fake),
      (e) => e instanceof Error && !e.message.includes("SECRET"),
    );
    await script("setInterval(()=>{},1000)");
    await assert.rejects(
      runCodex("prompt", AbortSignal.timeout(100), fake),
      /cancelled/,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("only exact Flow links from the selected project become context", async () => {
  const { linkedFlowSources } = await import("../server/codex");
  assert.deepEqual(
    linkedFlowSources(
      "Read https://intra-hub-dev.web.app/browse/FL-26 and https://intra-hub-dev.web.app/browse/JM3-1",
      "FL",
    ),
    ["FL-26"],
  );
  assert.deepEqual(
    linkedFlowSources(
      "https://intra-hub-dev.web.app.evil.test/browse/FL-26",
      "FL",
    ),
    [],
  );
});
