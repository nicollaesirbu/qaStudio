import pg from "pg";
import { loadEnvFile } from "node:process";
try {
  loadEnvFile();
} catch {}
export const db = new pg.Pool({
  connectionString: process.env.DATABASE_URL,
  max: 8,
});
export async function query(sql: string, args: unknown[] = []) {
  return (await db.query(sql, args)).rows;
}
