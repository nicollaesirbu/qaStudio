import { teamApi, EmailVerificationRequired } from "./team-api";

// Start while the verified page loads. A new connection always requires a
// fresh handshake through Cloudflare. Never replay an interrupted write.
export type ChannelStatus =
  "Connecting" | "Live connection" | "HTTPS only" | "Disconnected";
export function teamConnection(report: (state: ChannelStatus) => void) {
  let opening: Promise<WebSocket | null> | undefined;
  const waiting = new Map<
    number,
    { done: (res: Response) => void; fail: () => void }
  >();
  let sequence = 0;
  function open() {
    return (opening ??= new Promise<WebSocket | null>((resolve) => {
      report("Connecting");
      let opened = false;
      const socket = new WebSocket(
        "wss://" + location.host + "/api/team-channel",
      );
      const deadline = setTimeout(() => socket.close(), 8000);
      socket.onopen = () => {
        clearTimeout(deadline);
        opened = true;
        report("Live connection");
        resolve(socket);
      };
      socket.onclose = () => {
        clearTimeout(deadline);
        for (const item of waiting.values()) item.fail();
        waiting.clear();
        report(opened ? "Disconnected" : "HTTPS only");
        opening = undefined;
        resolve(null);
      };
      socket.onmessage = (event) => {
        try {
          const { id, status, data } = JSON.parse(event.data);
          const response = Response.json(data, { status });
          waiting.get(id)?.done(response);
          waiting.delete(id);
        } catch {
          socket.close();
        }
      };
    }));
  }
  return async (action: string, body?: object) => {
    const socket = await open();
    // Browsers that cannot open a channel still use the protected HTTP routes.
    if (!socket) return teamApi(action, body);
    if (socket.readyState !== WebSocket.OPEN)
      throw new EmailVerificationRequired();
    return teamApi(
      action,
      body,
      async () =>
        new Promise<Response>((resolve, reject) => {
          const id = ++sequence;
          const timer = setTimeout(
            () => {
              socket.close();
              waiting.get(id)?.fail();
              waiting.delete(id);
            },
            action === "workspace" ? 200000 : action === "flow" ? 30000 : 20000,
          );
          waiting.set(id, {
            done: (response) => {
              clearTimeout(timer);
              resolve(response);
            },
            fail: () => {
              clearTimeout(timer);
              reject(new EmailVerificationRequired());
            },
          });
          socket.send(JSON.stringify({ id, action, body }));
        }),
    );
  };
}
