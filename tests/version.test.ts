import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import manifest from "../package.json" with { type: "json" };
import { Brand } from "../src/Icons";

test("the brand includes the full package version, including the patch number", () => {
  const text = renderToStaticMarkup(createElement(Brand))
    .replace(/<[^>]+>/g, " ")
    .trim()
    .split(/\s+/);
  assert.deepEqual(text, ["v" + manifest.version, "QA", "Studio"]);
});
