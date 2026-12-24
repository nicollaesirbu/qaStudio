import type { FastifyInstance } from "fastify";
import { WebSocket, WebSocketServer } from "ws";
import { z } from "zod";

// Keep exactly the same origin, session, input, rate and permission checks as
// the team HTTP routes. Workspace requests use a separate, validated route list. Headers and cookies are server controlled.
const frame = z.strictObject({
  id: z.number().int().positive(),
  action: z.enum([
    "workspace",
    "flow",
    "session",
    "join",
    "connect",

    "disconnect",
    "logout",
  ]),
  body: z.record(z.string(), z.unknown()).optional(),
});

export function registerTeamChannel(
  app: FastifyInstance,
  origin: () => string,
  cookieName: string,
  known: (token: string) => boolean,
) {
  const sockets = new WebSocketServer({
    noServer: true,
    maxPayload: 72000,
    perMessageDeflate: false,
  });
  const asleep = new Set<WebSocket>();
  const heartbeat = setInterval(() => {
    for (const socket of sockets.clients) {
      if (asleep.has(socket)) {
        socket.terminate();
        continue;
      }
      if (socket.readyState === WebSocket.OPEN) {
        asleep.add(socket);
        socket.ping();
      }
    }
  }, 30000).unref();
  app.server.on("upgrade", (req, stream, head) => {
    const site = origin();
    const token = app.parseCookie(req.headers.cookie || "")[cookieName];
    if (
      !site ||
      req.url !== "/api/team-channel" ||
      req.headers.host !== new URL(site).host ||
      req.headers.origin !== site ||
      !token ||
      !known(token) ||
      sockets.clients.size >= 40
    ) {
      stream.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return;
    }
    sockets.handleUpgrade(req, stream, head, (socket) => {
      const expire = setTimeout(() => socket.terminate(), 4 * 3600000).unref();
      socket.on("pong", () => asleep.delete(socket));
      socket.on("error", () => socket.terminate());
      socket.on("close", () => {
        asleep.delete(socket);
        clearTimeout(expire);
      });
      let working = 0;
      socket.on("message", async (raw, binary) => {
        if (binary || working >= 16 || !known(token) || site !== origin()) {
          socket.close(1008);
          return;
        }
        working++;
        try {
          const { id, action, body } = frame.parse(JSON.parse(raw.toString()));
          const reply = await app.inject({
            url: "/api/" + action,
            method: action === "session" ? "GET" : "POST",
            headers: {
              host: req.headers.host!,
              origin: site,
              cookie: cookieName + "=" + token,
            },
            ...(action === "session" ? {} : { payload: body ?? {} }),
          });
          if (socket.readyState === WebSocket.OPEN && site === origin()) {
            socket.send(
              JSON.stringify({
                id,
                status: reply.statusCode,
                data: reply.json(),
              }),
            );
            if (action === "logout") socket.close(1000);
          }
        } catch {
          socket.close(1008);
        } finally {
          working--;
        }
      });
    });
  });
  app.addHook("preClose", async () => {
    clearInterval(heartbeat);
    for (const socket of sockets.clients) socket.terminate();
    sockets.close();
  });
}
