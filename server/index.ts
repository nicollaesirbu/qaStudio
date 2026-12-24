import { googleSettings } from "./team-google";
import { portal } from "./team-portal";
import { cleanAbandonedLogins } from "./team-provider";
import { buildApp } from "./app";
import { db } from "./db";
await cleanAbandonedLogins();
const google = googleSettings();
const app = await buildApp({ google });
if (google) {
  const team = await portal(
    [],
    () => google.origin,
    undefined,
    app,
    fetch,
    google,
  );
  await team.app.listen({ host: "127.0.0.1", port: 4311 });
  app.addHook("onClose", async () => team.app.close());
}
await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT || 4310) });
console.log("QA Studio API listening on loopback");
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, async () => {
    await app.close();
    await db.end();
    process.exit(0);
  });
