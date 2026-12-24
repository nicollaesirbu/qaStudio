export const persistentTableSteps = [
  {
    data: 'Use an automatically cleaned, run-owned Flow/Wiki workspace. editor can configure and publish page blocks; reader can read the page and owned task. Published page "QA links" has body "Initial notes" and no task block. Create T, exact title "QA persisted selection task", and resolve ${T.key}.',
    action: "Prepare isolated Wiki fixtures",
    expected:
      "Fixtures and permissions exist independently of other cases. If block configuration cannot be inspected in the test environment, record that missing prerequisite for a Blocked result.",
  },
  {
    data: 'Actor: editor. Page: "QA links". Selection: keys [${T.key}] for T, exact title "QA persisted selection task".',
    action: 'Publish a key-list task block on Wiki page "QA links"',
    expected: "The task block selection is saved with the published page.",
  },
  {
    data: 'Actor: editor. Close the prior page session, then reopen "QA links" and its existing task-block configuration. Expected saved selection: keys [${T.key}] for T, "QA persisted selection task".',
    action: "Reopen the saved task-block configuration in a new page session",
    expected:
      "The saved configuration still selects the actual key of T. No reinsertion or re-entry is needed. This checks persisted configuration independently of table rendering.",
  },
];
export const listTableSteps = [
  {
    data: 'Use an automatically cleaned, run-owned Flow/Wiki workspace. editor can publish pages; reader can read the page and all three owned tasks. Published page "QA links" has body "Initial notes" and no task block. Create T, exact title "QA first listed task"; T-NEXT, exact title "QA second listed task"; T-OTHER, exact title "QA unlisted task". Resolve actual keys for all aliases.',
    action: "Prepare isolated Wiki fixtures",
    expected:
      "The isolated fixtures and actual key mappings are available. Missing permissions, fixtures or automatic cleanup is a prerequisite for a Blocked result.",
  },
  {
    data: 'Actor: editor. Page: "QA links". Submit keys [${T.key}, ${T-NEXT.key}] for T, "QA first listed task", and T-NEXT, "QA second listed task". Do not submit aliases or include ${T-OTHER.key}.',
    action: 'Publish a key-list task block on Wiki page "QA links"',
    expected:
      "The published block is configured with the two resolved task keys.",
  },
  {
    data: 'Actor: reader. List: [${T.key}, ${T-NEXT.key}]. Excluded control: T-OTHER, "QA unlisted task", ${T-OTHER.key}.',
    action: 'Open the published Wiki page "QA links"',
    expected:
      "The table contains T and T-NEXT with their actual keys and exact titles, and excludes T-OTHER. No row order is prescribed.",
  },
];
