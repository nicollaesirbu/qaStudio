import { test } from "node:test";
import assert from "node:assert/strict";
import { googleSettings, identity } from "../server/team-google";
import { portal } from "../server/team-portal";
import Fastify from "fastify";

const origin = "https://team.example.test";
const clientId = "test-client.apps.googleusercontent.com";
const good = {
  hd: "avantajprim.com",
  email_verified: true,
  email: "Tester@AVANTAJPRIM.COM",
  sub: "google-account",
  nonce: "pending",
};

test("Google requires both a verified corporate mailbox and a matching Workspace domain, subject and challenge", () => {
  assert.equal(identity(good, good.nonce)?.email, "tester@avantajprim.com");
  for (const part of [
    { hd: undefined },
    { hd: "robopro.team" },
    { hd: "jollyco.us" },
    { email_verified: false },
    { email_verified: "true" },
    { email: "test@other.test" },
    { email: "test@badavantajprim.com" },
    { email: "test@avantajprim.com.evil" },
    { sub: "" },
    { nonce: "other" },
    { nonce: undefined },
  ]) {
    assert.equal(identity({ ...good, ...part }, good.nonce), undefined);
  }
});
test("Google team deployment needs an exact HTTPS origin and a dedicated web client", () => {
  assert.equal(googleSettings({}), undefined);
  assert.deepEqual(
    googleSettings({ TEAM_ORIGIN: origin, GOOGLE_CLIENT_ID: clientId }),
    { origin, clientId },
  );
  for (const host of [
    "http://example.test",
    origin + "/path",
    origin + "?q=a",
    "https://login@example.test",
  ]) {
    assert.throws(() =>
      googleSettings({ TEAM_ORIGIN: host, GOOGLE_CLIENT_ID: clientId }),
    );
  }
  assert.throws(() => googleSettings({ TEAM_ORIGIN: origin }));
  assert.throws(() =>
    googleSettings({ TEAM_ORIGIN: origin, GOOGLE_CLIENT_ID: "invalid" }),
  );
});
test("Google portal rejects wrong origins, reused challenges, invalid Google credentials and invitation or owner login", async () => {
  const owner = Fastify();
  let calls = 0;
  const { app } = await portal([], () => origin, undefined, owner, fetch, {
    origin,
    clientId,
    async verify(_credential, audience) {
      calls++;
      assert.equal(audience, clientId);
      throw Error("private diagnostic");
    },
  });
  try {
    const host = new URL(origin).host;
    const response = await app.inject({
      url: "/api/google",
      headers: { host },
    });
    const cookie = response.headers["set-cookie"]!.toString().split(";")[0];
    assert.ok(response.cookies[0].httpOnly && response.cookies[0].secure);
    const post = (url: string, from = origin) =>
      app.inject({
        url,
        method: "POST",
        headers: { host, origin: from, cookie },
        payload: { credential: "invalid" },
      });
    assert.equal(
      (await post("/api/google", "https://other.example.test")).statusCode,
      403,
    );
    assert.equal(calls, 0);
    for (let i = 0; i < 2; i++) {
      const result = await post("/api/google");
      assert.equal(result.statusCode, 403);
      assert.doesNotMatch(result.body, /private diagnostic/);
    }
    assert.equal(calls, 1);
    for (const url of [
      "/api/join",
      "/api/auth/local",
      "/api/auth/google",
      "/api/settings/team/start",
    ])
      assert.equal((await post(url)).statusCode, 404);
  } finally {
    await app.close();
    await owner.close();
  }
});
