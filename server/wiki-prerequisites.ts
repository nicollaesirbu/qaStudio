type Step = { action: string; data: string; expected: string };

// A private space restricts membership. It cannot prove suppression at the
// target's mail server. Never silently accept one in place of the other.
export function notificationPrerequisite(source: Step) {
  if (
    !/^(?:\d+[.)]\s*)?(?:prepare|set up|provision|create isolated)\b/i.test(
      source.action.trim(),
    )
  )
    return;
  if (
    /\b(?:suppress(?:ed|ing)? (?:real |external |all )?notifications?|notification suppression|(?:real |external )?notifications? (?:are )?(?:disabled|suppressed)|no real notifications\b)\b/i.test(
      source.data + " " + source.expected,
    )
  ) {
    return "No verified notification suppression evidence is available. Private membership alone cannot establish delivery settings.";
  }
}
