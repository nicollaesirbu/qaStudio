export type Agent = "analysis" | "executor" | "automation" | "regression";
export const names: Record<Agent, string> = {
  analysis: "Test Analysis",
  executor: "Test Executor",
  automation: "Test Automation",
  regression: "Regression Runner",
};
export async function api(path: string, body?: unknown, method = "POST") {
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
  if (!r.ok) throw Error(data.error || "Request failed");
  return data;
}
