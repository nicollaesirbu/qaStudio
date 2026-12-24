import { notificationPrerequisite } from "./wiki-prerequisites";
import { setupRequested } from "./executor-world";
import { connectionSetup } from "./wiki-connection";
type Step = { action: string; data: string; expected: string };

// A page with a matching name does not reproduce a migrated space, a closed
// sprint, a deployment or a production sign-off. These inputs cannot be
// provisioned by the current two-account fixture adapter.
export function isolatedPrerequisite(step: Step) {
  if (connectionSetup(step)) return;
  const setup = step.action + " " + step.data;
  const unsupported: [RegExp, string][] = [
    [
      /\breader test account can access the Wiki page but has no permission to read T\b/i,
      "a task-denied reader with access to the same Wiki page",
    ],
    [
      /\b(?:supplied redacted (?:records|evidence)|evidence.only review|read.only (?:historical|team.use|team.edit) (?:evidence|review)|read.only owned copies|owned compaction evidence|controlled (?:failed )?synchronization (?:request|failure))\b/i,
      "the specified review records for the tested version",
    ],
    [
      /\b(?:apply the starter structure through the Wiki UI as setup|through the Wiki UI, apply the starter structure)\b/i,
      "the pre-existing starter structure. Individual pages would not establish the required starter sections",
    ],
    [
      /\b(?:confluence|JMLR|migration (?:bundle|source|sample|report|archive|operator)|destination importer|conversion and result-review|unmigrated page|migration not run|pre-migration|secret scan|migrated (?:space|attachment)|import (?:file|archive|bundle|report|log|package)|synthetic source page|imported (?:revision|page|history)|isolated report and linked pages|isolated report and source page|destination contains (?:both|the) imported)\b/i,
      "a verified synthetic migration sample and a disposable import destination",
    ],
    [
      /\b(?:closed|active|disposable|test|isolated|new|open|planned) (?:Flow )?sprint\b|\bsprint (?:id|goal|dates|state|starts|named|ends|closure|snapshot|with)\b|\b(?:bind|bound|linked)\b.{0,65}\b(?:Atlas|Wiki) (?:(?:marketing|test) )?space|\bbound to (?:QA )?Atlas\b/i,
      "a bound Flow project, sprint and verified task snapshot",
    ],
    [
      /\b(?:fallback mode|isolated deployment|deployment (?:log|record|evidence|inventory)|selected-method record|template inventory|release-readiness|approval record|sign-off record)\b/i,
      "a controlled deployment or the specified read-only records",
    ],
    [
      /\b(?:10|ten) (?:distinct |independent |concurrent |simultaneous |editor )*(?:accounts|participants|editors|sessions|users)\b/i,
      "ten isolated sessions with independent participant identities",
    ],
    [
      /\b(?:synthetic notification(?:s| box)?|additional owned (?:active )?identity|exact display names?|inactive (?:test )?(?:account|colleague)|notification (?:inbox|delivery|settings)|notification-enabled|bell notifications?|QA Tester[^.]{0,60}Developer Tester)\b/i,
      "the specified test identities and an isolated notification channel",
    ],
    [
      /\b(?:session[- ]specific (?:network|offline|connection) control|controlled merge.failure|offline controls?|network interruption control)\b/i,
      "the requested isolated connectivity or failure control",
    ],
  ];
  const missing = unsupported.find(([pattern]) => pattern.test(setup));
  if (missing)
    return (
      "The isolated fixture adapter cannot supply " +
      missing[1] +
      ". No browser actions were run."
    );
  const unavailable = notificationPrerequisite(step);
  if (unavailable) return unavailable + " No browser actions were run.";
  return setupRequested(step)
    ? undefined
    : "No isolated setup is available for these prerequisites. No browser actions were run.";
}
