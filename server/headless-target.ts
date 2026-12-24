import { homedir } from "node:os";
import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { parseEnv } from "node:util";
import type { Page } from "playwright";
import { targetURL } from "./execution-plan";

export const flowDev = "https://intra-hub-dev.web.app/";
export function headlessTarget(
  project: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const address =
    env["QA_STUDIO_" + project + "_WEB_TARGET"] ||
    (project === "FL" ? flowDev : undefined);
  if (!address)
    throw Object.assign(
      Error("Blocked — no web target is known for this project."),
      { statusCode: 409 },
    );
  try {
    return targetURL(address);
  } catch {
    throw Object.assign(Error("Blocked — the project web target is invalid."), {
      statusCode: 409,
    });
  }
}

export async function qaAccounts() {
  return parseEnv(
    await readFile(
      join(homedir(), "QAAgent", "playwright-regression", ".env"),
      "utf8",
    ),
  );
}

// Never send the local test login to a target supplied by a message or page.
export async function prepareTarget(
  page: Page,
  project: string,
  target: string,
  signal: AbortSignal,
  loadAccount = qaAccounts,
  role: "editor" | "reader" = "editor",
) {
  const raw = await page
    .locator('meta[name="app-version"]')
    .evaluateAll((els) => els[0]?.getAttribute("content"));
  const build =
    raw && /^[a-z0-9._+ -]{1,120}$/i.test(raw) ? raw : "Not captured";
  if (project === "FL" && target === flowDev) {
    const verify = () => {
      signal.throwIfAborted();
      if (new URL(page.url()).origin !== new URL(flowDev).origin)
        throw Error("Unexpected origin");
    };
    verify();
    const login = page.getByRole("button", {
      name: "Sign in with password",
      exact: true,
    });
    await login.waitFor({ state: "visible", timeout: 15000 });
    verify();
    const config: Record<string, string | undefined> = await loadAccount();
    const account = role === "reader" ? "DEV_B" : "QA_A";
    const email = config[account + "_LOGIN"],
      password = config[account + "_PASSWORD"];
    if (
      !email ||
      !password ||
      new URL(config.INTRA_BASE_URL!).origin !== new URL(flowDev).origin
    )
      throw Error("Missing QA identity");
    verify();
    await page.getByRole("textbox", { name: "Email", exact: true }).fill(email);
    verify();
    await page.locator("input[type=password]").fill(password);
    verify();
    await login.click();
    await login.waitFor({ state: "hidden", timeout: 15000 });
    await page
      .locator("nav, [role=navigation], aside")
      .first()
      .waitFor({ state: "visible", timeout: 15000 });
    verify();
  }
  return build;
}
