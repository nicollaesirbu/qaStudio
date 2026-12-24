import { expect, type Page } from "@playwright/test";
import { atlasOrigin, type AtlasFixtures } from "./atlas-fixtures";
import { publishDraft } from "./wiki-versions";
import type { Operation } from "./executor-world";

export const stepAction = (action: string) =>
  action.trim().replace(/^\d{1,3}[.)]\s+/, "");

export function isolatedBaseline(data: string) {
  const fixture = data.match(
    /^Actor: test team editor qa-editor with read\/edit permission\. Owned disposable (?:Ap )?Wiki space ([A-Z][A-Z0-9-]{1,79}) contains Page "([^"]+)", body "([^"]+)"\. (The browser is authenticated as qa-editor and shows the space view; the target page has not been opened|The browser shows that page as qa-editor; no edit has been made)\. Automatic cleanup is configured\.$/,
  );
  if (fixture)
    return {
      alias: fixture[1],
      title: fixture[2],
      content: fixture[3],
      startAtSpace: fixture[4].includes("space view"),
    };
}

// The separate setup session alone opens and populates the page. In the test
// actor's browser, the first page view must result from clicking its owned link.
export async function seedBaseline(
  peer: Page,
  atlas: AtlasFixtures,
  content: string,
  signal: AbortSignal,
  proof: string[],
) {
  const space = atlas.spaces[0];
  if (space?.secondRole !== "editor" || space.pages.length !== 1)
    throw Error("Missing independent setup actor");
  const { id, title } = space.pages[0];
  await atlas.verifyAccess(id);
  if ((await atlas.publishedVersion(id)) !== 0)
    throw Error("Expected a fresh page");
  await peer.goto(atlasOrigin + "/wiki/p/" + id);
  await expect(
    peer.getByRole("main").getByRole("heading", { name: title, exact: true }),
  ).toBeVisible({ timeout: 15000 });
  await publishDraft(peer, atlas, id, content, signal, proof);
  proof.push(
    "The independent setup session published and verified the baseline. The acting editor has not visited the page.",
  );
}

export async function baselineLink(wiki: Page, atlas: AtlasFixtures) {
  const space = atlas.spaces[0];
  if (
    space?.pages.length !== 1 ||
    wiki.url() !== atlasOrigin + "/wiki/" + space.key
  )
    throw Error("Expected the owned space view");
  const { title, id } = space.pages[0];
  const link = wiki
    .locator("a[href]")
    .and(wiki.getByText(title, { exact: true }));
  await expect(link).toHaveCount(1, { timeout: 12000 });
  await expect(link).toBeVisible();
  const href = await link.getAttribute("href");
  if (!href || !["/wiki/p/" + id, "/wiki/p/" + id + "/qa-" + id].includes(href))
    throw Error("Unexpected space link");
  return { link, href };
}

export async function openFromSpace(
  wiki: Page,
  atlas: AtlasFixtures,
  op: Operation,
  signal: AbortSignal,
  proof: string[],
) {
  const { link, href } = await baselineLink(wiki, atlas);
  signal.throwIfAborted();
  await link.click();
  await expect(wiki).toHaveURL(atlasOrigin + href, { timeout: 12000 });
  await expect(
    wiki.getByRole("main").getByRole("heading", { name: op.item, exact: true }),
  ).toBeVisible({ timeout: 12000 });
  proof.push(
    "Opened the exact owned page from its title link in the space view: " +
      op.item,
  );
}
