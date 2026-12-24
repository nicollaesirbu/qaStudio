const account = 'Actor "QA Editor", Wiki page "Plan"; ';
const fixtures =
  'Editor "QA Editor" and reader "QA Reader" are independent test accounts and project participants; the editor can edit the page and the reader can view it.';
export function ownSteps(remove: boolean) {
  const first = {
    action: "Prepare isolated Wiki fixtures",
    data:
      'Page "Plan" with body "Summary". ' +
      fixtures +
      " Through the Wiki UI, create " +
      (remove ? "own " : "") +
      'comment "Initial note" as "QA Editor"' +
      (remove ? ", without replies" : "") +
      ". Use isolated owned fixtures, automatic cleanup and QA-only membership verified.",
    expected:
      '"Initial note" exists with author "QA Editor" and has not been ' +
      (remove ? "deleted" : "edited") +
      ". Missing prerequisites produce a Blocked result.",
  };
  return remove
    ? [
        first,
        {
          action: "Delete the owned comment through the Wiki UI",
          data:
            account +
            'delete own comment "Initial note", completing confirmation if the UI requires it.',
          expected:
            '"Initial note" is no longer displayed as an active comment. The source does not prescribe whether a deletion placeholder remains.',
        },
        {
          action: "Reload the page",
          data: account + 'target the deleted comment "Initial note".',
          expected: '"Initial note" does not reappear as an active comment.',
        },
      ]
    : [
        first,
        {
          action: "Edit the owned comment",
          data:
            account +
            'open editing for own comment "Initial note" and replace its content with "Rewritten note".',
          expected:
            'The edit draft contains exactly "Rewritten note" for the selected comment.',
        },
        {
          action: "Save the comment edit",
          data:
            account +
            'submit "Rewritten note" for the comment previously containing "Initial note".',
          expected:
            'The selected comment displays "Rewritten note" as its current content and remains attributed to "QA Editor".',
        },
        {
          action: "Reload the page",
          data: account + "target the edited comment.",
          expected:
            'The comment\'s current content remains "Rewritten note" and its author remains "QA Editor".',
        },
      ];
}
export const empty = {
  action: "Prepare isolated Wiki fixtures",
  data:
    'Page "Plan" with body "Summary" and no comments. ' +
    fixtures +
    " Use an owned isolated fixture, automatic cleanup and QA-only membership verified.",
  expected:
    "The page is available in the Wiki UI. No comment has been submitted. If isolation, accounts, permissions, cleanup or QA-only membership verification is unavailable, record Blocked.",
};
export const below = [
  {
    action: "Save the general page comment",
    data: account + 'submit "Initial note".',
    expected:
      'The comment feed beneath page "Plan" displays "Initial note" as a general page comment.',
  },
  {
    action: "Save the parent comment",
    data: account + 'submit "Initial note".',
    expected: '"Initial note" is saved beneath "Plan".',
  },
  {
    action: "Reload the page",
    data: 'Actor "QA Editor", Wiki page "Plan".',
    expected: 'The feed beneath "Plan" still displays "Initial note".',
  },
  {
    action: "Reload the page in the reader session",
    data: 'Actor "QA Reader", independent reader session, Wiki page "Plan".',
    expected:
      '"Initial note" appears beneath "Plan" with author "QA Editor" and an associated time. The source specifies no automatic-refresh mechanism or maximum visibility delay.',
  },
];
