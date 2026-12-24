import { syncSetup } from "./wiki-sync";
import { expect, type Page } from "@playwright/test";
import { atlasOrigin } from "./atlas-fixtures";

type Input = {
  editor: Page;
  peer: Page;
  pageId: string;
  op: { item: string; text?: string; peerText?: string };
  source: { action: string; data: string; expected: string };
  proof: string[];
  signal: AbortSignal;
};

// Ignore cursor labels (which can contain account information). Compare the
// complete document text after stripping UI decorations, never just a substring.
async function documentText(page: Page) {
  return page.locator('[contenteditable="true"].ProseMirror').evaluate((el) => {
    const copy = el.cloneNode(true) as Element;
    copy
      .querySelectorAll(".collaboration-carets__caret,.ProseMirror-widget")
      .forEach((n) => n.remove());
    return copy.textContent || "";
  });
}
function newMarkers(before: string, markers: string[]) {
  if (markers.length !== 2) return false;
  const [a, b] = markers;
  if (
    !a ||
    !b ||
    a.includes(b) ||
    b.includes(a) ||
    before.includes(a) ||
    before.includes(b)
  )
    return false;
  return true;
}
export function verifyEditMarkers(
  before: string,
  markers: string[],
  after: string[],
) {
  if (
    !newMarkers(before, markers) ||
    after.length !== 2 ||
    after[0] !== after[1]
  )
    return false;
  const [a, b] = markers;
  return (
    markers.every((v) => after[0].split(v).length === 2) &&
    after[0].replace(a, "").replace(b, "") === before
  );
}
export async function coedit({
  editor,
  peer,
  pageId,
  op,
  source,
  proof,
  signal,
}: Input) {
  const pages = [editor, peer];
  const edit = !!(op.text || op.peerText);
  const supplied = source.action + " " + source.data;
  if (
    !/^[A-Za-z0-9_-]+$/.test(pageId) ||
    editor.context() === peer.context() ||
    !supplied.includes(op.item)
  )
    throw Error("Two isolated sessions and the owned page are required.");
  if (
    edit &&
    (!op.text ||
      !op.peerText ||
      !/insert|enter|type|append|add|write/i.test(source.action) ||
      ![op.text, op.peerText].every(
        (v) =>
          supplied.includes(v) &&
          v.trim() &&
          v.length <= 120 &&
          !/[<>@\r\n]/.test(v),
      ))
  )
    throw Error("Both edits must be authorized literal test data.");
  const destination = atlasOrigin + "/wiki/p/" + pageId;
  const area = (p: Page) => p.locator('[contenteditable="true"].ProseMirror');
  // Keep the two sessions open for a follow-up edit on the same page.
  await Promise.all(
    pages.map(async (p) => {
      signal.throwIfAborted();
      if (p.url() !== destination || !(await area(p).isVisible())) {
        await p.goto(destination, { waitUntil: "domcontentloaded" });
        await expect(p).toHaveURL(destination);
        await p
          .getByRole("button", { name: "Edit", exact: true })
          .click({ timeout: 15000 });
      }
      await expect(area(p)).toBeVisible();
      await expect(area(p).locator(".collaboration-carets__caret")).toHaveCount(
        1,
        { timeout: 15000 },
      );
    }),
  );
  proof.push(
    "Both isolated accounts opened the same owned page in Edit. Each editor observed one peer cursor.",
  );
  const baseline = syncSetup(source)?.pages[0].content;
  if (baseline) {
    await expect
      .poll(async () => Promise.all(pages.map(documentText)))
      .toEqual([baseline, baseline]);
    await Promise.all(
      pages.map(async (p) => {
        if (!(await p.evaluate(() => navigator.onLine)))
          throw Error("Editor is offline.");
        await expect(area(p).locator("p")).toHaveCount(1);
      }),
    );
    proof.push(
      "Verified the exact original paragraph and online state in both editors.",
    );
  }
  if (!edit) return;
  const before = await Promise.all(pages.map(documentText));
  const markers = [op.text!, op.peerText!];
  if (before[0] !== before[1] || !newMarkers(before[0], markers))
    throw Error(
      "The editors must agree on the initial text and have distinct new markers.",
    );
  await Promise.all(
    pages.map(async (p) => {
      await expect(p).toHaveURL(destination);
      await area(p).press("ControlOrMeta+End");
      await expect(area(p)).toBeFocused();
      if (!(await p.evaluate(() => navigator.onLine)))
        throw Error("Editor is offline.");
    }),
  );
  signal.throwIfAborted();
  const started = performance.now();
  await Promise.all(pages.map((p, i) => p.keyboard.insertText(markers[i])));
  let observed = 0;
  await expect
    .poll(
      async () => {
        signal.throwIfAborted();
        const text = await Promise.all(pages.map(documentText));
        observed = Math.ceil(performance.now() - started);
        return verifyEditMarkers(before[0], markers, text);
      },
      { timeout: 10000, intervals: [50, 100, 200] },
    )
    .toBe(true);
  proof.push(
    "Both editors converged with all original text and each literal insertion exactly once in " +
      observed +
      " ms. No publication was performed.",
  );
  if (
    /\b(?:2|two)\s*(?:s\b|sec(?:onds?)?\b)|2000\s*ms/i.test(source.expected) &&
    observed > 2000
  )
    throw Error(
      "The two-second synchronization requirement could not be verified.",
    );
}
