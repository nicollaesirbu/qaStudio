import { cleanAbandonedLogins } from "./team-provider";
import { buildApp } from "./app";
import { db } from "./db";
await cleanAbandonedLogins();
const app = await buildApp();
await app.listen({ host: "127.0.0.1", port: Number(process.env.PORT || 4310) });
console.log("QA Studio API listening on loopback");
for (const signal of ["SIGTERM", "SIGINT"])
  process.on(signal, async () => {
    await app.close();
    await db.end();
    process.exit(0);
  });
