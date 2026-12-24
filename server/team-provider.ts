import { spawn } from "node:child_process";
import { readFile, mkdir, mkdtemp, rm, stat, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { stripVTControlCharacters } from "node:util";
import { z } from "zod";
import { executable, runCodex, testerEnv } from "./codex";

export const deviceUrl = "https://auth.openai.com/codex/device";
const model = "claude-sonnet-4-6";

export function deviceCode(output: string) {
  const clean = stripVTControlCharacters(output);
  if (!clean.split(/\r?\n/).some((line) => line.trim() === deviceUrl)) return;
  return clean.match(/^\s*([A-Z0-9]{4,6}-[A-Z0-9]{4,6})[ \t]*\r?$/m)?.[1];
}

export async function login(
  home: string,
  signal: AbortSignal,
  show: (code: string) => void,
  command = executable(),
) {
  signal.throwIfAborted();
  await new Promise<void>((done, fail) => {
    const child = spawn(
      command,
      ["login", "--device-auth", "-c", 'cli_auth_credentials_store="file"'],
      {
        env: testerEnv(home),
        cwd: home,
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 15 * 60_000,
        signal,
      },
    );
    let output = "",
      shown = false;
    function collect(chunk: Buffer) {
      if (shown) return;
      output = (output + chunk.toString()).slice(-8192);
      const code = deviceCode(output.slice(0, output.lastIndexOf("\n") + 1));
      if (code) {
        shown = true;
        show(code);
      }
    }
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    child.once("error", () => child.kill());
    child.once("close", (code) =>
      code === 0 && shown && !signal.aborted
        ? done()
        : fail(Error("Device authorization failed")),
    );
  });
  if (!(await stat(resolve(home, "auth.json"))).isFile())
    throw Error("No isolated login");
}

export async function anthropic(
  key: string,
  signal: AbortSignal,
  prompt?: string,
  request = fetch,
  images: string[] = [],
) {
  const response = await request(
    "https://api.anthropic.com/v1/" + (prompt ? "messages" : "models/" + model),
    {
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(prompt ? 180000 : 15000),
      ]),
      redirect: "error",
      headers: {
        "x-api-key": key,
        "anthropic-version": "2023-06-01",
        "content-type": "application/json",
      },
      method: prompt ? "POST" : "GET",
      body: prompt
        ? JSON.stringify({
            model,
            max_tokens: 4096,
            messages: [
              {
                role: "user",
                content: images.length
                  ? [
                      ...(await Promise.all(
                        images.map(async (path) => {
                          const bytes = await readFile(path);
                          const media_type =
                            bytes[0] === 137
                              ? "image/png"
                              : bytes[0] === 255
                                ? "image/jpeg"
                                : "image/webp";
                          return {
                            type: "image",
                            source: {
                              type: "base64",
                              media_type,
                              data: bytes.toString("base64"),
                            },
                          };
                        }),
                      )),
                      { type: "text", text: prompt },
                    ]
                  : prompt,
              },
            ],
          })
        : undefined,
    },
  );
  if (!response.ok) {
    await response.body?.cancel();
    throw Error("Claude unavailable");
  }
  const data = await response.json();
  if (!prompt) return z.object({ id: z.literal(model) }).parse(data).id;
  const reply = z
    .object({
      stop_reason: z.literal("end_turn"),
      content: z.array(
        z.object({ type: z.string(), text: z.string().optional() }),
      ),
    })
    .parse(data);
  const answer = reply.content
    .filter((c) => c.type === "text")
    .map((c) => c.text)
    .join("\n")
    .trim();
  if (!answer) throw Error("Empty reply");
  return answer;
}

export type PersonalProvider = {
  connect: (signal: AbortSignal, show: (code: string) => void) => Promise<void>;
  answer: (
    prompt: string,
    signal: AbortSignal,
    images?: string[],
  ) => Promise<string>;
  dispose: () => Promise<void>;
};
export type ProviderFactory = (
  credentials: { provider: "codex" } | { provider: "claude"; key: string },
) => PersonalProvider;

const root = resolve(".local/team-codex");
// Delete only our own abandoned per-process directories after an unclean shutdown.
export async function cleanAbandonedLogins(base = root) {
  await mkdir(base, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(base, { withFileTypes: true })) {
    const pid = entry.name.match(/^api-([1-9][0-9]*)$/)?.[1];
    if (!entry.isDirectory() || !pid) continue;
    try {
      process.kill(Number(pid), 0);
    } catch (e: any) {
      if (e.code === "ESRCH")
        await rm(resolve(base, entry.name), {
          recursive: true,
          force: true,
          maxRetries: 3,
        });
    }
  }
}

export const personalProvider: ProviderFactory = (credentials) => {
  if (credentials.provider === "claude") {
    return {
      async connect(signal) {
        await anthropic(credentials.key, signal);
      },
      answer: (prompt, signal, images) =>
        anthropic(credentials.key, signal, prompt, fetch, images),
      async dispose() {
        credentials.key = "";
      },
    };
  }
  let home: string | undefined;
  return {
    async connect(signal, show) {
      const base = resolve(root, "api-" + process.pid);
      await mkdir(base, { recursive: true, mode: 0o700 });
      home = await mkdtemp(resolve(base, "login-"));
      await login(home, signal, show);
    },
    async answer(prompt, signal, images = []) {
      if (!home || !(await stat(resolve(home, "auth.json"))).isFile())
        throw Error("Missing login");
      return (
        await runCodex(prompt, signal, executable(), images, undefined, home)
      ).text;
    },
    async dispose() {
      if (home) await rm(home, { recursive: true, force: true, maxRetries: 3 });
      home = undefined;
    },
  };
};
