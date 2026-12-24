const action = "Prepare isolated Wiki fixtures";
const prefix = 'Page "News" with body "Baseline". ';
export const readSetup = {
  action,
  data:
    prefix +
    '"Author A": editor, Session A. Independent "Colleague B": reader, Session B. Both start connected. Session-specific offline control is available. Owned fixtures; QA-only membership verified; automatic cleanup.',
  expected:
    "The page, accounts and offline control are available. Missing prerequisites make this case Blocked.",
};
const open = {
  action: "Author A opens the page in the Wiki UI",
  data: 'Session A; page "News"; body "Baseline".',
  expected: 'Author A sees "News" and "Baseline".',
};
const disconnect = {
  action: "Disconnect Session A from the network",
  data: 'Keep Session A offline with "News" open; leave Session B connected.',
  expected:
    "Author A sees the connection state «не в сети» when the application recognizes the offline condition. The source specifies no detection-time limit.",
};
export const offline = [readSetup, open, disconnect];
export const online = [
  {
    action,
    data:
      prefix +
      'Independent test account "Author A": editor, Session A. Independent test account "Colleague B": reader, Session B. Both sessions have working connections. Owned fixtures only; QA-only membership verified; automatic cleanup configured.',
    expected:
      "The isolated page and both accounts are available with the stated permissions. Missing environment prerequisites make this case Blocked.",
  },
  {
    ...open,
    data: 'Session A; page "News"; body "Baseline"; connection working.',
    expected:
      'Author A sees page "News", body "Baseline", and the visible connection state «в сети».',
  },
];
export function merge(reload: boolean) {
  return [
    {
      action,
      data:
        prefix +
        '"Author A": editor, Session A. Independent "Colleague B": reader with edit permission for the collaborative example, Session B. Both start connected. Session-specific network control and elapsed-time measurement are available. Owned fixtures; QA-only membership verified; automatic cleanup.',
      expected:
        'Neither "A local" nor "B connected" is present. Both ' +
        (reload
          ? "sessions can edit the isolated page"
          : "accounts can access only the intended owned fixture for this test") +
        ". Missing prerequisites make this case Blocked.",
    },
    { ...open, expected: 'Author A sees "Baseline".' },
    {
      action: "Colleague B opens the page in the Wiki UI",
      data: 'Session B; page "News"; body "Baseline".',
      expected: reload
        ? 'Colleague B sees "Baseline".'
        : 'Colleague B independently sees "Baseline".',
    },
    {
      ...disconnect,
      data: reload
        ? "Start a 60-second offline interval for Session A; Session B remains connected."
        : "Start the 60-second offline interval for Session A only; Session B remains connected.",
      expected: reload
        ? "Session A is offline and Session B remains connected."
        : "Session A is offline; Session B retains its connection.",
    },
    {
      action: "Author A appends a paragraph through the Wiki editor",
      data:
        "During the " +
        (reload ? "offline" : "60-second") +
        ' interval, Session A appends "A local" after "Baseline" on "News".',
      expected: reload
        ? 'Author A sees "A local" in the offline editor.'
        : 'Author A sees the exact paragraph "A local" in the offline editor.',
    },
    {
      action: "Colleague B prepends a paragraph through the Wiki editor",
      data:
        "During the same " +
        (reload ? "" : "offline ") +
        'interval, Session B adds "B connected" before "Baseline" on "News".',
      expected: reload
        ? 'Colleague B sees "B connected" before "Baseline".'
        : 'Colleague B sees "B connected" and "Baseline".',
    },
    {
      action: "Restore Session A's connection after one minute offline",
      data:
        "Restore the connection " +
        (reload ? "at" : "when the measured offline duration reaches") +
        ' 60 seconds; keep both sessions on "News".',
      expected: reload
        ? 'After reconciliation, "B connected" remains intact and appears once in both sessions; "Baseline" is retained.'
        : 'After reconciliation, Colleague B sees the exact paragraph "A local" once on "News". The source specifies no reconciliation-time limit.',
    },
    ...(reload
      ? [
          {
            action: "Colleague B reloads the page",
            data: 'Session B; reload "News" after reconciliation.',
            expected:
              'Colleague B still sees "B connected" intact and once, together with "Baseline"; the colleague\'s change was not merely retained in an unreloaded view.',
          },
        ]
      : []),
  ];
}
