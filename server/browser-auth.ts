import { mkdir, stat, chmod, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { functionalHash } from "./domain";
import { openBrowser } from "./browser-executor";
const pending = new Map<
  string,
  {
    session: Awaited<ReturnType<typeof openBrowser>>;
    timer: ReturnType<typeof setTimeout>;
  }
>();
const key = (user: string, project: string, target: string) =>
  functionalHash([user, project, new URL(target).origin]);
const path = (k: string) => resolve(".local/browser-auth", k + ".json");
export async function savedBrowserAuth(
  user: string,
  project: string,
  target: string,
) {
  const p = path(key(user, project, target));
  try {
    const s = await stat(p);
    if (Date.now() - s.mtimeMs < 12 * 60 * 60 * 1000) return p;
  } catch {}
  return undefined;
}
export async function loginBrowser(
  user: string,
  project: string,
  target: string,
) {
  const k = key(user, project, target);
  if (pending.has(k))
    throw Error("A login window is already open for this target.");
  // Reserve before launching to avoid duplicate concurrent windows.
  pending.set(k, null as any);
  try {
    const session = await openBrowser(target, new AbortController().signal, {
      login: true,
    });
    try {
      await session.page.goto(target, { waitUntil: "domcontentloaded" });
    } catch {
      await session.close();
      throw Error("Could not open target.");
    }
    const timer = setTimeout(
      () => {
        pending.delete(k);
        void session.close();
      },
      10 * 60 * 1000,
    );
    timer.unref();
    pending.set(k, { session, timer });
  } catch (e) {
    pending.delete(k);
    throw e;
  }
}
export async function saveBrowserAuth(
  user: string,
  project: string,
  target: string,
) {
  const k = key(user, project, target),
    entry = pending.get(k);
  if (!entry) throw Error("Open the login browser first.");
  if (new URL(entry.session.page.url()).origin !== new URL(target).origin)
    throw Error("Return to the target application before saving the session.");
  await mkdir(resolve(".local/browser-auth"), { recursive: true, mode: 0o700 });
  // Auth material remains private; it is never returned through the API or included in evidence.
  await entry.session.context.storageState({ path: path(k), indexedDB: true });
  await chmod(path(k), 0o600);
  clearTimeout(entry.timer);
  pending.delete(k);
  await entry.session.close();
}
export async function clearBrowserAuth(
  user: string,
  project: string,
  target: string,
) {
  const k = key(user, project, target),
    entry = pending.get(k);
  if (entry) {
    clearTimeout(entry.timer);
    pending.delete(k);
    await entry.session.close();
  }
  await rm(path(k), { force: true });
}
export async function closeLoginBrowsers() {
  for (const entry of pending.values())
    if (entry) {
      clearTimeout(entry.timer);
      await entry.session.close();
    }
  pending.clear();
}
