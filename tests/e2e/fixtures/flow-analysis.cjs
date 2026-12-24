#!/usr/bin/env node
// Read-only deterministic source fixture; never reaches a real Flow account.
if (process.argv[2] === "whoami")
  console.log(JSON.stringify({ uid: "analysis-fixture-owner" }));
else if (process.argv[2] === "issue" && process.argv[3] === "show")
  console.log(
    JSON.stringify({
      projectKey: "FL",
      title: "Specification access",
      description:
        "A task links to its specification. Empty state is unspecified.",
      updatedAt: "fixture-v1",
    }),
  );
else process.exit(2);
