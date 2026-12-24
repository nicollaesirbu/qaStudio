// A redirect to the email gate must be completed by top-level navigation.
// Never follow redirects with an invitation, API key or chat message.
export class EmailVerificationRequired extends Error {
  constructor() {
    super(
      "Cloudflare could not verify this browser. Open the workspace in a new tab, complete email verification if prompted, then return here and check access. Allow cookies for this site.",
    );
  }
}
export class MissingSession extends Error {}

export async function teamApi(path: string, body?: object, request = fetch) {
  const response = await request("/api/" + path, {
    method: body === undefined ? "GET" : "POST",
    credentials: "same-origin",
    referrer: "/",
    referrerPolicy: "same-origin",
    redirect: "manual",
    cache: "no-store",
    headers: {
      Accept: "application/json",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const isJson =
    response.headers.get("content-type")?.split(";")[0].trim().toLowerCase() ===
    "application/json";
  if (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400) ||
    (!isJson &&
      ([401, 403].includes(response.status) ||
        (response.status === 200 &&
          response.headers.get("content-type")?.includes("text/html"))))
  ) {
    throw new EmailVerificationRequired();
  }
  const data = isJson ? await response.json().catch(() => null) : null;
  if (!data || typeof data !== "object" || Array.isArray(data))
    throw Error(
      "The workspace did not return a valid response. Check the tunnel connection and try again.",
    );
  if (!response.ok) {
    if (response.status === 401 && data.error === "Sign in with Google.")
      throw new MissingSession(data.error);
    if (
      response.status === 401 &&
      path === "session" &&
      data.error === "Join with a fresh invitation."
    )
      throw new MissingSession(data.error);
    throw Error(
      typeof data.error === "string" ? data.error : "Workspace request failed.",
    );
  }
  return data;
}
