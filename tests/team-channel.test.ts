import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { WebSocket } from "ws";
import { portal } from "../server/team-portal";

test("Team channels require a verified page cookie and matching origin, restrict actions and close on revocation", async () => {
  const host = "team.example.test",
    site = "https://" + host,
    email = "member@example.test";
  const { app, list } = await portal([email], () => site);
  const url =
    (await app.listen({ host: "127.0.0.1", port: 0 })).replace("http:", "ws:") +
    "/api/team-channel";
  const clients: WebSocket[] = [];
  const open = (cookie: string, origin = site) => {
    const channel = new WebSocket(url, { origin, headers: { host, cookie } });
    clients.push(channel);
    return channel;
  };
  try {
    const page = await app.inject({
      url: "/",
      headers: { host, cookie: "__Host-qa-team=chosen" },
    });
    const cookie = String(page.headers["set-cookie"]).split(";")[0];
    assert.ok(page.cookies[0].httpOnly && page.cookies[0].secure);
    assert.notEqual(cookie, "__Host-qa-team=chosen");
    for (const bad of [
      () => open(""),
      () => open("__Host-qa-team=chosen"),
      () => open(cookie, "https://wrong.test"),
    ]) {
      await assert.rejects(once(bad(), "open"), /403/);
    }
    const denied = open(cookie);
    await once(denied, "open");
    denied.send(JSON.stringify({ id: 1, action: "settings/team/start" }));
    assert.equal((await once(denied, "close"))[0], 1008);
    const member = open(cookie);
    await once(member, "open");
    let count = 0;
    async function send(action: string, body?: object) {
      member.send(JSON.stringify({ id: ++count, action, body }));
      const result = JSON.parse(String((await once(member, "message"))[0]));
      assert.equal(result.id, count);
      return result;
    }
    assert.equal(
      (
        await send("workspace", {
          path: "/projects/FL/runs",
          method: "POST",
          body: { agent: "analysis", message: "hi" },
        })
      ).status,
      401,
    );
    assert.equal(
      (await send("join", { email, code: list()[0].code })).status,
      200,
    );
    assert.equal((await send("session")).data.email, email);
    assert.equal((await send("connect", { provider: "owner" })).status, 400);
    const closed = once(member, "close");
    await app.close();
    await closed;
    assert.equal(list()[0].active, false);
  } finally {
    for (const client of clients) client.terminate();
    await app.close();
  }
});
