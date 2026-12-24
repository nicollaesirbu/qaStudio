import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CodexSignInGuide } from "../src/CodexSignIn";

test("Codex setup explains free access and device login before exposing the sign-in link", () => {
  const html = renderToStaticMarkup(createElement(CodexSignInGuide));
  assert.match(html, /ChatGPT Free with usage limits/);
  assert.match(
    html,
    /No paid subscription or software installation is required/,
  );
  assert.match(
    html,
    /href="https:\/\/chatgpt.com\/" target="_blank" rel="noopener noreferrer"/,
  );
  assert.match(html, /Settings → Security/);
  assert.match(html, /enable device code login/);
  assert.match(html, /Connect Codex/);
  assert.match(html, /<details>/);
  assert.doesNotMatch(html, /href="https:\/\/auth.openai.com/);
  assert.equal(html.match(/<li>/g)?.length, 6);
});
test("The pending Codex guide shows only the remaining steps and safely renders the device code", () => {
  const html = renderToStaticMarkup(
    createElement(CodexSignInGuide, { code: "TEST-<code>" }),
  );
  assert.match(html, /TEST-&lt;code&gt;/);
  assert.match(
    html,
    /href="https:\/\/auth.openai.com\/codex\/device" target="_blank" rel="noopener noreferrer"/,
  );
  assert.match(html, /<ol start="4">/);
  assert.match(html, /approve the request/);
  assert.match(html, /Codex · Connected/);
  assert.match(html, /Never share your device code/);
  assert.doesNotMatch(html, /<details>|Connect Codex|Settings → Security/);
});
