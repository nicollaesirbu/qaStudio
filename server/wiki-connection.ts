import { expect, type Page } from "@playwright/test";
import { setTimeout as wait } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import { atlasOrigin } from "./atlas-fixtures";
import type { Operation } from "./executor-world";
import {
  open,
  body,
  heading,
  visible,
  type Mapping,
  type Step,
} from "./wiki-outcomes";

// The only controllable network is the fresh editor's Playwright context.
// Neither a generic "go offline" turn nor a partial source can opt into it.
export const connectionViews = [
  "openSession",
  "disconnectA",
  "appendOffline",
  "prependOnline",
  "reconnectA",
  "reloadPeer",
] as const;
const lost =
  "Connection lost. Showing the last loaded data; your changes will sync when the connection is back.";
const safe = /^[^"<>@\r\n]{1,120}$/;
export function connectionSetup(source: Step) {
  if (source.action !== "Prepare isolated Wiki fixtures") return;
  const match = source.data.match(
    /^Page "([^"]+)" with body "([^"]+)"\. (.+)$/,
  );
  if (!match) return;
  const [, title, content, rest] = match;
  if (
    ![title, content].every((t) => safe.test(t) && t === t.trim()) ||
    content.includes("\\n")
  )
    return;
  const { expected } = source;
  const page = {
    title,
    content,
    section: "",
    task: "",
    relation: "none" as const,
    restricted: false,
  };
  if (
    rest ===
      'Independent test account "Author A": editor, Session A. Independent test account "Colleague B": reader, Session B. Both sessions have working connections. Owned fixtures only; QA-only membership verified; automatic cleanup configured.' &&
    expected ===
      "The isolated page and both accounts are available with the stated permissions. Missing environment prerequisites make this case Blocked."
  )
    return { page, mode: "online" as const };
  if (
    rest ===
      '"Author A": editor, Session A. Independent "Colleague B": reader, Session B. Both start connected. Session-specific offline control is available. Owned fixtures; QA-only membership verified; automatic cleanup.' &&
    expected ===
      "The page, accounts and offline control are available. Missing prerequisites make this case Blocked."
  )
    return { page, mode: "offline" as const };
  const edits = expected.match(
    /^Neither "([^"]+)" nor "([^"]+)" is present\. Both (?:sessions can edit the isolated page|accounts can access only the intended owned fixture for this test)\. Missing prerequisites make this case Blocked\.$/,
  );
  if (
    rest ===
      '"Author A": editor, Session A. Independent "Colleague B": reader with edit permission for the collaborative example, Session B. Both start connected. Session-specific network control and elapsed-time measurement are available. Owned fixtures; QA-only membership verified; automatic cleanup.' &&
    edits &&
    edits[1] !== edits[2] &&
    edits
      .slice(1)
      .every(
        (v) =>
          safe.test(v) &&
          v === v.trim() &&
          !content.includes(v) &&
          !v.includes("\\n"),
      )
  )
    return {
      page,
      mode: "merge" as const,
      append: edits[1],
      prepend: edits[2],
    };
}
type Setup = NonNullable<ReturnType<typeof connectionSetup>>;

export function allowedConnection(op: Operation, source: Step) {
  const { view, role, item, text } = op;
  if (op.target || op.peerText || op.task || !safe.test(item)) return false;
  const { action, data } = source;
  const b = role === "reader";
  if (view === "openSession")
    return (
      action ===
        (b ? "Colleague B" : "Author A") + " opens the page in the Wiki UI" &&
      data.startsWith(
        "Session " + (b ? "B" : "A") + '; page "' + item + '"; body "',
      ) &&
      !!text &&
      data.includes('body "' + text + '"')
    );
  if (view === "disconnectA")
    return (
      !b &&
      !text &&
      action === "Disconnect Session A from the network" &&
      (data ===
        'Keep Session A offline with "' +
          item +
          '" open; leave Session B connected.' ||
        /^Start (?:a|the) 60-second offline interval for Session A(?: only)?; Session B remains connected\.$/.test(
          data,
        ))
    );
  if (view === "reconnectA")
    return (
      !b &&
      !text &&
      action === "Restore Session A's connection after one minute offline" &&
      (data ===
        'Restore the connection at 60 seconds; keep both sessions on "' +
          item +
          '".' ||
        data ===
          'Restore the connection when the measured offline duration reaches 60 seconds; keep both sessions on "' +
            item +
            '".')
    );
  if (view === "reloadPeer")
    return (
      b &&
      !text &&
      action === "Colleague B reloads the page" &&
      data === 'Session B; reload "' + item + '" after reconciliation.'
    );
  if (!text || !safe.test(text) || !data.endsWith(' on "' + item + '".'))
    return false;
  if (view === "appendOffline")
    return (
      !b &&
      action === "Author A appends a paragraph through the Wiki editor" &&
      data.includes('Session A appends "' + text + '" after "')
    );
  if (view === "prependOnline")
    return (
      b &&
      action === "Colleague B prepends a paragraph through the Wiki editor" &&
      data.includes('Session B adds "' + text + '" before "')
    );
  return false;
}

export function connectionMapping(
  config: Setup,
  source: Step,
  index: number,
): Mapping | undefined {
  const { title: item, content } = config.page;
  const { data, expected } = source;
  const merge = config.mode === "merge";
  const editorChecks = [
    visible("button", "Update"),
    visible("textbox", "Page title"),
  ];
  const readChecks = [heading(item), body(content)];
  if (index === 0) return { assertions: readChecks };
  const propose = (op: Operation, assertions = editorChecks) =>
    allowedConnection(op, source) ? open(op, ...assertions) : undefined;
  if (index === 1 || (index === 2 && merge)) {
    const a = index === 1;
    if (
      data !==
      "Session " +
        (a ? "A" : "B") +
        '; page "' +
        item +
        '"; body "' +
        content +
        '"' +
        (config.mode === "online" ? "; connection working." : ".")
    )
      return;
    const outcome =
      config.mode === "online"
        ? 'Author A sees page "' +
          item +
          '", body "' +
          content +
          '", and the visible connection state «в сети».'
        : config.mode === "offline"
          ? 'Author A sees "' + item + '" and "' + content + '".'
          : a
            ? 'Author A sees "' + content + '".'
            : 'Colleague B sees "' + content + '".';
    if (
      expected !== outcome &&
      !(
        merge &&
        !a &&
        expected === outcome.replace("B sees", "B independently sees")
      )
    )
      return;
    return propose(
      {
        role: a ? "editor" : "reader",
        view: "openSession",
        item,
        text: content,
      },
      merge ? editorChecks : readChecks,
    );
  }
  if (
    config.mode === "offline" &&
    index === 2 &&
    data.startsWith("Keep Session A offline") &&
    expected ===
      "Author A sees the connection state «не в сети» when the application recognizes the offline condition. The source specifies no detection-time limit."
  )
    return propose({ role: "editor", view: "disconnectA", item }, [
      ...readChecks,
      body(lost),
    ]);
  if (!merge) return;
  const { append, prepend } = config;
  if (
    index === 3 &&
    data.startsWith("Start ") &&
    /^Session A is offline(?: and Session B remains connected|; Session B retains its connection)\.$/.test(
      expected,
    )
  )
    return propose({ role: "editor", view: "disconnectA", item }, [
      body(lost),
      visible("img", "Offline - changes are kept locally"),
    ]);
  if (
    index === 4 &&
    (data ===
      'During the offline interval, Session A appends "' +
        append +
        '" after "' +
        content +
        '" on "' +
        item +
        '".' ||
      data ===
        'During the 60-second interval, Session A appends "' +
          append +
          '" after "' +
          content +
          '" on "' +
          item +
          '".') &&
    [
      'Author A sees "' + append + '" in the offline editor.',
      'Author A sees the exact paragraph "' +
        append +
        '" in the offline editor.',
    ].includes(expected)
  )
    return propose(
      { role: "editor", view: "appendOffline", item, text: append },
      [...editorChecks, body(lost)],
    );
  if (
    index === 5 &&
    (data ===
      'During the same interval, Session B adds "' +
        prepend +
        '" before "' +
        content +
        '" on "' +
        item +
        '".' ||
      data ===
        'During the same offline interval, Session B adds "' +
          prepend +
          '" before "' +
          content +
          '" on "' +
          item +
          '".') &&
    [
      'Colleague B sees "' + prepend + '" before "' + content + '".',
      'Colleague B sees "' + prepend + '" and "' + content + '".',
    ].includes(expected)
  )
    return propose({
      role: "reader",
      view: "prependOnline",
      item,
      text: prepend,
    });
  if (
    index === 6 &&
    [
      'After reconciliation, "' +
        prepend +
        '" remains intact and appears once in both sessions; "' +
        content +
        '" is retained.',
      'After reconciliation, Colleague B sees the exact paragraph "' +
        append +
        '" once on "' +
        item +
        '". The source specifies no reconciliation-time limit.',
    ].includes(expected)
  )
    return propose({ role: "editor", view: "reconnectA", item });
  if (
    index === 7 &&
    expected ===
      'Colleague B still sees "' +
        prepend +
        '" intact and once, together with "' +
        content +
        "\"; the colleague's change was not merely retained in an unreloaded view."
  )
    return propose({ role: "reader", view: "reloadPeer", item }, [
      ...readChecks,
      body(prepend),
    ]);
}

const editor = (p: Page) =>
  p.getByRole("main").locator("[contenteditable=true].ProseMirror");
const online = (p: Page) => p.evaluate(() => navigator.onLine);
const cursors = (p: Page) => editor(p).locator(".collaboration-carets__caret");
const badge = (p: Page) => p.getByRole("main").getByRole("status");
const paragraphs = async (p: Page) =>
  editor(p)
    .locator(":scope > p")
    .evaluateAll((nodes) =>
      nodes.map((el) => {
        const copy = el.cloneNode(true) as Element;
        copy
          .querySelectorAll(".collaboration-carets__caret,.ProseMirror-widget")
          .forEach((node) => node.remove());
        return copy.textContent || "";
      }),
    );

// Never copy an unknown paragraph or a peer label into diagnostics.
export function reconnectState(
  actual: string[],
  required: string[],
  peerCursors: number,
) {
  const exactCounts = required.map(
    (text) => actual.filter((row) => row === text).length,
  );
  return {
    paragraphs: actual.length,
    order: actual.map((text) =>
      required.includes(text) ? text : "[unexpected paragraph]",
    ),
    exactCounts,
    comparison: isDeepStrictEqual(actual, required)
      ? "exact"
      : actual.length === required.length &&
          exactCounts.every((count) => count === 1)
        ? "same paragraphs in a different order"
        : "different paragraph count or text",
    peerCursors,
  };
}

export async function verifyReconnection(
  a: Page,
  b: Page,
  required: string[],
  proof: string[],
  elapsed: () => number,
) {
  const inspect = async (page: Page) => {
    const [rows, count] = await Promise.all([
      paragraphs(page),
      cursors(page).count(),
    ]);
    return { rows, state: reconnectState(rows, required, count) };
  };
  let last = "";
  let stage = "paragraph count, order and exact text";
  const snapshot = async () => {
    const [first, second] = await Promise.all([inspect(a), inspect(b)]);
    const state = JSON.stringify({ A: first.state, B: second.state });
    if (last !== state) {
      proof.push("Reconnect observation at " + elapsed() + " ms: " + state);
      last = state;
    }
    return [first.rows, second.rows];
  };
  proof.push(
    "Required paragraph order in both sessions: " +
      JSON.stringify(required) +
      ". Exact counts follow this order. Expected peer cursors per editor: 1.",
  );
  try {
    await expect
      .poll(snapshot, { timeout: 12000 })
      .toEqual([required, required]);
    stage = "one peer cursor in each editor";
    await Promise.all(
      [a, b].map((p) => expect(cursors(p)).toHaveCount(1, { timeout: 15000 })),
    );
    stage = "final exact paragraphs with both peer cursors restored";
    expect(await snapshot()).toEqual([required, required]);
  } catch {
    proof.push(
      "Reconnect check incomplete after " +
        elapsed() +
        " ms at " +
        stage +
        ". Last observed state: " +
        (last || "unavailable"),
    );
    throw Error("Unable to verify reconnection at " + stage + ".");
  }
}

async function edge(p: Page, offset: number) {
  const input = editor(p);
  await input.focus();
  await input.press("Meta+ArrowLeft");
  for (let i = 0; i < offset; i++) await p.keyboard.press("ArrowRight");
  const actual = await input.evaluate((el) => {
    const selection = getSelection();
    if (
      !selection?.focusNode ||
      !selection.isCollapsed ||
      !el.contains(selection.focusNode)
    )
      return -1;
    const range = document.createRange();
    range.selectNodeContents(el);
    range.setEnd(selection.focusNode, selection.focusOffset);
    const copy = range.cloneContents();
    copy
      .querySelectorAll(".collaboration-carets__caret,.ProseMirror-widget")
      .forEach((node) => node.remove());
    return copy.textContent?.length;
  });
  if (actual !== offset)
    throw Error("Cannot identify the precise insertion point.");
}
export class WikiConnection {
  private index = 1;
  private started?: number;
  private isolated = false;
  private readonly address: string;
  constructor(
    private config: Setup,
    private a: Page,
    private b: Page,
    id: string,
    private proof: string[],
    private signal: AbortSignal,
  ) {
    if (a.context() === b.context() || !/^[\w-]+$/.test(id))
      throw Error("Distinct owned sessions are required.");
    this.address = atlasOrigin + "/wiki/p/" + id;
  }
  private async network(offline: boolean) {
    this.signal.throwIfAborted();
    await Promise.all(
      [this.a, this.b].map((p) => expect(p).toHaveURL(this.address)),
    );
    await expect
      .poll(() => Promise.all([online(this.a), online(this.b)]), {
        timeout: 3000,
      })
      .toEqual([!offline, true]);
  }
  private async read(p: Page) {
    const { title, content } = this.config.page;
    await expect(
      p.getByRole("main").getByRole("heading", { name: title, exact: true }),
    ).toBeVisible({ timeout: 12000 });
    await expect(
      p.getByRole("main").locator("[role=textbox][contenteditable=false]"),
    ).toHaveText(content, { useInnerText: true, timeout: 12000 });
  }
  async verifySetup() {
    await this.network(false);
    await Promise.all([this.read(this.a), this.read(this.b)]);
    this.proof.push(
      "Two separate browser contexts are online on the same owned page. Both showed the exact baseline: " +
        this.config.page.content,
    );
  }
  private async bodies(one: string[], two: string[]) {
    await expect
      .poll(async () => Promise.all([paragraphs(this.a), paragraphs(this.b)]), {
        timeout: 12000,
      })
      .toEqual([one, two]);
  }
  private elapsed() {
    return Math.floor(performance.now() - this.started!);
  }
  private async verifySplit(a: string[], b: string[]) {
    await this.network(true);
    await expect(badge(this.a)).toHaveText(lost, { useInnerText: true });
    await expect(badge(this.a)).toBeVisible();
    await this.bodies(a, b);
    if (this.elapsed() >= 60000)
      throw Error(
        "Offline edits were not established before the minute elapsed.",
      );
    this.proof.push(
      "At " +
        this.elapsed() +
        " ms A offline " +
        JSON.stringify(a) +
        ", B online " +
        JSON.stringify(b) +
        ".",
    );
  }
  async run(op: Operation, source: Step) {
    const mapped = connectionMapping(
      this.config,
      source,
      this.index,
    )?.instruction;
    if (!mapped || !("open" in mapped) || !isDeepStrictEqual(mapped.open, op))
      throw Error("Unexpected connection operation.");
    const { a, b, config } = this,
      first = config.page.content,
      peer = op.role === "reader";
    const page = peer ? b : a;
    this.signal.throwIfAborted();
    if (op.view === "openSession") {
      await this.network(false);
      await page.goto(this.address);
      await this.read(page);
      if (config.mode === "merge") {
        await page
          .getByRole("main")
          .getByRole("button", { name: "Edit", exact: true })
          .click();
        await expect(editor(page)).toBeEditable();
        await expect.poll(() => paragraphs(page)).toEqual([first]);
        if (peer) {
          await Promise.all(
            [a, b].map((p) =>
              expect(cursors(p)).toHaveCount(1, { timeout: 15000 }),
            ),
          );
          await this.bodies([first], [first]);
        }
      } else if (config.mode === "online") {
        const state = badge(a);
        const visible = await state.isVisible();
        this.proof.push(
          "Session A is online. Visible status on initial page load: " +
            visible +
            ".",
        );
        await expect(state).toBeVisible();
        await expect(state).toHaveText(/^(?:Online|Connected|В сети)\.?$/i, {
          useInnerText: true,
        });
        this.proof.push(
          "The connected state is visible: " + (await state.innerText()),
        );
      }
      this.proof.push(
        "Verified exact page body for session " +
          (peer ? "B" : "A") +
          ": " +
          first,
      );
    } else if (op.view === "disconnectA") {
      await this.network(false);
      this.isolated = true;
      await a.context().setOffline(true);
      this.started = performance.now();
      await this.network(true);
      await expect(badge(a)).toBeVisible({ timeout: 10000 });
      await expect(badge(a)).toHaveText(lost, { useInnerText: true });
      this.proof.push(
        "Session A browser offline, B still online. Visible offline status at " +
          this.elapsed() +
          " ms: " +
          lost,
      );
      if (config.mode === "merge") {
        await Promise.all(
          [a, b].map((tab) =>
            expect(cursors(tab)).toHaveCount(0, { timeout: 10000 }),
          ),
        );
        await this.verifySplit([first], [first]);
      } else await this.read(a);
    } else if (config.mode === "merge") {
      const { append, prepend } = config,
        left = [first, append],
        right = [prepend, first],
        merged = [prepend, first, append];
      if (op.view === "appendOffline") {
        await this.verifySplit([first], [first]);
        await edge(a, first.length);
        await a.keyboard.press("Enter");
        await a.keyboard.insertText(append);
        await this.verifySplit(left, [first]);
      } else if (op.view === "prependOnline") {
        await this.verifySplit(left, [first]);
        await edge(b, 0);
        await b.keyboard.insertText(prepend);
        await b.keyboard.press("Enter");
        await this.verifySplit(left, right);
      } else if (op.view === "reconnectA") {
        for (const point of [5000, 15000, 30000, 45000, 59000]) {
          const remaining = point - this.elapsed();
          if (remaining > 0)
            await wait(remaining, undefined, { signal: this.signal });
          await this.verifySplit(left, right);
        }
        const rest = 60000 - this.elapsed();
        if (rest > 0) await wait(rest, undefined, { signal: this.signal });
        this.signal.throwIfAborted();
        const duration = this.elapsed();
        if (duration < 60000 || duration >= 61000)
          throw Error("The reconnection boundary could not be verified.");
        await this.restore();
        this.proof.push(
          "Requested reconnection after " +
            duration +
            " ms offline in A. Session B remained online.",
        );
        await this.network(false);
        await verifyReconnection(a, b, merged, this.proof, () =>
          this.elapsed(),
        );
        this.proof.push(
          "Verified both editing sessions converged after " +
            this.elapsed() +
            " ms from disconnection. Exact paragraphs in both: " +
            JSON.stringify(merged),
        );
      } else if (op.view === "reloadPeer") {
        await this.network(false);
        await b.reload();
        await expect(
          b
            .getByRole("main")
            .getByRole("heading", { name: op.item, exact: true }),
        ).toBeVisible({ timeout: 15000 });
        const content = b
          .getByRole("main")
          .locator("[role=textbox][contenteditable=false]");
        await expect(content).toBeVisible({ timeout: 15000 });
        await expect(content.getByText(first, { exact: true })).toBeVisible();
        const rows = await content.locator(":scope > p").allInnerTexts();
        this.proof.push(
          "After a normal page reload in B, observed " +
            rows.filter((v) => v === prepend).length +
            " exact occurrences of the peer edit. No publication or re-entry into Edit was performed.",
        );
      }
    }
    this.index++;
  }
  async restore() {
    if (!this.isolated) return;
    if (!this.a.isClosed()) {
      await this.a.context().setOffline(false);
      await expect.poll(() => online(this.a)).toBe(true);
    }
    this.isolated = false;
  }
}
