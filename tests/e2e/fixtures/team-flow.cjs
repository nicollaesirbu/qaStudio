#!/usr/bin/env node
// Test-only Flow CLI. Refuse inherited host credentials and unexpected commands.
const env = process.env;
if (
  !env.AP_TOKEN ||
  env.DATABASE_URL ||
  env.LOCAL_ACCESS_TOKEN ||
  !env.AP_CREDENTIALS?.startsWith(env.HOME + "/") ||
  !env.HOME.includes("/qa-flow-")
)
  process.exit(2);
const first = env.AP_TOKEN === "fixture-first-account";
if (process.argv[2] === "whoami") {
  console.log(
    JSON.stringify({
      uid: first ? "fixture-first" : "fixture-other",
      email: first ? "first@example.test" : "second@example.test",
    }),
  );
} else if (
  first &&
  process.argv.slice(2, 5).join(" ") === "issue show FL-321"
) {
  console.log(
    JSON.stringify({
      key: "FL-321",
      projectKey: "FL",
      title: "Personal Flow story",
      description: "Verified private requirement",
      updatedAt: "1",
    }),
  );
} else process.exit(3);
