import { isDeepStrictEqual } from "node:util";

type Source = { action: string; data: string; expected: string };

// The two-session protocol supports a single literal paragraph and append-only
// changes. Publishing, structural edits and offline recovery require other checks.
export function syncSetup(s: Source) {
  const pair = s.data.match(
    /^Page "([^"<>@\r\n]{1,120})" with body "([^"<>@\r\n]{1,120})"\. Two independent editors in separate sessions\. Healthy connection\. Automatic cleanup\.$/,
  );
  if (
    !pair ||
    s.action !== "Prepare isolated Wiki fixtures" ||
    s.expected !==
      'Both editors see "' + pair[2] + '" and one peer cursor each.'
  )
    return;
  const [, title, content] = pair;
  return {
    tasks: [],
    secondEditor: true,
    pages: [
      {
        title,
        content,
        restricted: false,
        section: "",
        task: "",
        relation: "none",
      },
    ],
  };
}
export function syncTurn(steps: Source[], index: number, events: unknown[]) {
  const page = syncSetup(steps[0])?.pages[0];
  if (!page || index > 1) return;
  const source = steps[index];
  const op = { role: "editor", view: "coedit", item: page.title };
  if (index === 1) {
    const pair = source.data.match(
      /^Page "([^"]+)"\. Editor A inserts "([^"@<>\r\n]{1,120})"\. Editor B inserts "([^"@<>\r\n]{1,120})"\.$/,
    );
    if (
      !pair ||
      pair[1] !== page.title ||
      pair[2] === pair[3] ||
      !/^Both editors simultaneously insert text at the end of the paragraph\.$/.test(
        source.action,
      ) ||
      !/^Both editors see both insertions exactly once and the original text within (?:2|two) seconds\.(?: Keep the measured time in the evidence\.)?$/.test(
        source.expected,
      )
    )
      return;
    Object.assign(op, { text: pair[2], peerText: pair[3] });
  }
  if (!events.length) return { open: op };
  if (!isDeepStrictEqual(events, [{ kind: "open", operation: op }])) return;
  return {
    expected: source.expected,
    assertions: [
      {
        type: "visible",
        locator: { by: "role", value: "button", name: "Update" },
      },
      {
        type: "enabled",
        locator: { by: "role", value: "button", name: "Update" },
      },
    ],
  };
}
