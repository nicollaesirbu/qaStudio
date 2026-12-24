import { createContext, useContext } from "react";
import type { Feature } from "../team-policy";
export type Agent = "analysis" | "executor" | "automation" | "regression";
export const names: Record<Agent, string> = {
  analysis: "Test Analysis",
  executor: "Test Executor",
  automation: "Test Automation",
  regression: "Regression Runner",
};
export async function api(path: string, body?: unknown, method = "POST") {
  if (channel)
    return (
      await channel("workspace", {
        path,
        method: body === undefined ? "GET" : method,
        body,
      })
    ).result;
  const r = await fetch("/api" + path, {
    method: body === undefined ? "GET" : method,
    credentials: "same-origin",
    ...(body === undefined
      ? {}
      : {
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
  });
  const data = await r.json();
  if (!r.ok) {
    const error = Error(data.error || "Request failed");
    if (r.status === 429 && r.headers.get("x-ratelimit-remaining") === "0") {
      throw Object.assign(error, {
        studioRetryAfter: r.headers.get("retry-after"),
      });
    }
    throw error;
  }
  return data;
}

type Access = {
  role: string;
  permissions: Feature[];
  target?: string;
  provider?: string;
};
export const TeamContext = createContext<Access | undefined>(undefined);
export function useAccess() {
  const current = useContext(TeamContext);
  return {
    team: !!current,
    viewer: current?.role === "viewer",
    can: (permission: Feature) =>
      !current || current.permissions.includes(permission),
    target: current?.target,
    ai: !current
      ? "Codex"
      : current.provider === "claude"
        ? "Claude API"
        : current.provider === "codex"
          ? "Codex"
          : "your AI provider",
  };
}
type Channel = (action: string, body?: object) => Promise<any>;
let channel: Channel | undefined;
export function installTeamChannel(
  call: Channel,
  onFailure: (error: Error) => void,
) {
  channel = call;
  async function download(event: MouseEvent) {
    const link = (event.target as Element)?.closest("a");
    if (
      !link ||
      link.origin !== location.origin ||
      !link.pathname.startsWith("/api/")
    )
      return;
    event.preventDefault();
    try {
      const { result } = await call("workspace", {
        method: "GET",
        path: link.pathname.slice(4) + link.search,
        file: true,
      });
      const bytes = Uint8Array.from(atob(result.bytes), (c) => c.charCodeAt(0));
      const url = URL.createObjectURL(new Blob([bytes], { type: result.type }));
      const a = document.createElement("a");
      a.download = result.name;
      a.href = url;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    } catch (e) {
      onFailure(e as Error);
    }
  }
  document.addEventListener("click", download, true);
  return () => {
    channel = undefined;
    document.removeEventListener("click", download, true);
  };
}
