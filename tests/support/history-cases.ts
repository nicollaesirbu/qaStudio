export const historyCases = [
  {
    source_id: "FL-54",
    id: "520982d0-8f49-4f52-b8fc-dd652af0b4a4",
    title: "AC3 — Comparing the first and third versions highlights additions",
    revision: 1,
    steps: [
      {
        data: 'Page "QA sample" with body "First text" at its first publication. Existing isolated versions prepared through the Wiki UI: first "First text", second "First text\\nSecond text", third/current "First text\\nSecond text\\nThird text". "\\n" denotes a line break. Accounts: "QA Editor A" (editor and page author), "QA Reader B" (independent reader with page access). Automatic cleanup and QA-only membership verification enabled; record tested build. No comparison is seeded.',
        action: "Prepare isolated Wiki fixtures",
        expected:
          "The three versions exist with exactly the stated bodies. Missing prerequisites are recorded as Blocked.",
      },
      {
        data: 'Page "QA sample"; comparison view; baseline first version "First text"; target third version "First text\\nSecond text\\nThird text".',
        action:
          "Compare the first version with the third through the Wiki UI as QA Editor A",
        expected:
          'The comparison identifies the selected first and third versions. "Second text" and "Third text" are visibly highlighted as additions. Unchanged "First text" is not marked as added. No particular highlight color or layout is assumed.',
      },
    ],
    needs_clarification: false,
    analysis_origin: {
      revision: "2026-12-14T10:45:16.682Z",
      criterion: "Сравнение двух версий подсвечивает добавленное",
      clarification: null,
      functionalHash:
        "3b1a7e079d6ccc488da54b12335cbbe0c17cbb1daf7dd247eff4d36cd36e24cc",
    },
    functional_hash:
      "3b1a7e079d6ccc488da54b12335cbbe0c17cbb1daf7dd247eff4d36cd36e24cc",
  },
  {
    source_id: "FL-54",
    id: "8ed29391-1b58-430d-8ea1-2fa5befcad76",
    title: "AC3 — Comparing the first and third versions highlights deletions",
    revision: 1,
    steps: [
      {
        data: 'Page "QA sample" with body "First text" at its first publication. Existing isolated versions prepared through the Wiki UI: first "First text", second "First text\\nSecond text", third/current "Third text". "\\n" denotes a line break. Accounts: "QA Editor A" (editor and page author), "QA Reader B" (independent reader with page access). Automatic cleanup and QA-only membership verification enabled; record tested build. No comparison is seeded.',
        action: "Prepare isolated Wiki fixtures",
        expected:
          "The three versions exist with exactly the stated bodies. Missing prerequisites are recorded as Blocked.",
      },
      {
        data: 'Page "QA sample"; comparison view; baseline first version "First text"; target third version "Third text".',
        action:
          "Compare the first version with the third through the Wiki UI as QA Editor A",
        expected:
          '"First" is visibly represented as removed, whether highlighting operates on characters, words or the full changed line. The comparison identifies the first and third versions. "Second text", present only in the unselected second version, is absent from the comparison.',
      },
    ],
    needs_clarification: false,
    analysis_origin: {
      revision: "2026-12-14T10:45:16.682Z",
      criterion: "подсвечивает добавленное и удалённое",
      clarification: null,
      functionalHash:
        "7f4b3d7ae2429089d0c49d2ff23596f2ccef91e778eb7599c893b793903a4d2c",
    },
    functional_hash:
      "7f4b3d7ae2429089d0c49d2ff23596f2ccef91e778eb7599c893b793903a4d2c",
  },
  {
    source_id: "FL-54",
    id: "aa802a52-c531-43fa-b2d6-5c04724c2c7b",
    title: "AC1 — A published version retains its time",
    revision: 1,
    steps: [
      {
        data: 'Page "QA sample" with body "First text", unpublished. Independent test accounts: "QA Editor A" (editor and page author) and "QA Reader B" (reader with permission to read this page). Automatic cleanup and QA-only membership verification are enabled. Record the tested build.',
        action: "Prepare isolated Wiki fixtures",
        expected:
          "The unpublished fixture is available. Missing prerequisites are recorded as Blocked.",
      },
      {
        data: 'Editor view; Page "QA sample"; body "First text".',
        action: "Publish the page through the Wiki UI as QA Editor A",
        expected: "The publication completes.",
      },
      {
        data: 'Page "QA sample"; version containing "First text". Record its displayed time as T1.',
        action: "Open the page history through the Wiki UI as QA Editor A",
        expected:
          "The version has a visible time value associated with it. T1 is captured without assuming a display format, timezone or precision.",
      },
      {
        data: 'Wiki history view; Page "QA sample"; the same version; reference time T1.',
        action: "Reload the page history as QA Editor A",
        expected:
          "The version retains the same underlying time; reloading does not replace it with the viewing time.",
      },
    ],
    needs_clarification: false,
    analysis_origin: {
      revision: "2026-12-14T10:45:16.682Z",
      criterion: "версию с автором и временем",
      clarification: null,
      functionalHash:
        "a27a875ec53d9e70f7107fbaee3fc6bfb79c69934aba3ec3639b888c828a739f",
    },
    functional_hash:
      "a27a875ec53d9e70f7107fbaee3fc6bfb79c69934aba3ec3639b888c828a739f",
  },
  {
    source_id: "FL-54",
    id: "c2518bd6-7eaf-47bc-abe1-06fe7b799e81",
    title: "AC4 — Restoration preserves all earlier versions",
    revision: 1,
    steps: [
      {
        data: 'Page "QA sample" with body "First text" at its first publication. Existing isolated versions prepared through the Wiki UI by "QA Editor A": first "First text", second "Second text", third/current "Third text". Record each original version\'s identity, author and time. Accounts: "QA Editor A" (editor and page author), "QA Reader B" (independent reader with page access). Automatic cleanup and QA-only membership verification enabled; record tested build. No restoration is seeded.',
        action: "Prepare isolated Wiki fixtures",
        expected:
          "Three identifiable original versions and their metadata are available for comparison. Missing prerequisites are recorded as Blocked.",
      },
      {
        data: 'Page "QA sample"; history view; first version containing "First text".',
        action: "Restore the first version through the Wiki UI as QA Editor A",
        expected:
          "Restoration completes while all three original history entries remain present.",
      },
      {
        data: 'Page "QA sample"; original version identities and recorded author/time values.',
        action: "Reload the page history as QA Editor A",
        expected:
          "The original three entries retain their identities, order, author and time values.",
      },
      {
        data: 'Page "QA sample"; history view; original first version, distinct from the restored version.',
        action:
          "Open the original first version through the Wiki UI as QA Editor A",
        expected:
          'The original first version remains readable with body "First text".',
      },
      {
        data: 'Page "QA sample"; history view; original second version.',
        action:
          "Open the original second version through the Wiki UI as QA Editor A",
        expected:
          'The original second version remains readable with body "Second text".',
      },
      {
        data: 'Page "QA sample"; history view; original third version.',
        action:
          "Open the original third version through the Wiki UI as QA Editor A",
        expected:
          'The original third version remains readable with body "Third text".',
      },
    ],
    needs_clarification: false,
    analysis_origin: {
      revision: "2026-12-14T10:45:16.682Z",
      criterion: "история не теряется",
      clarification: null,
      functionalHash:
        "b03d209d1beaa9feb8e30e896b1fddafb86e60140fad00a0c43eba52a61a62e4",
    },
    functional_hash:
      "b03d209d1beaa9feb8e30e896b1fddafb86e60140fad00a0c43eba52a61a62e4",
  },
];
