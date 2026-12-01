import { Pool } from "pg";
import { env } from "./env";
import { logger } from "../services/observabilityService";

export const pool = new Pool({
  connectionString: env.databaseUrl,
  // Neon requires TLS. Certificate verification is handled by the managed provider.
  ssl: { rejectUnauthorized: false },
  max: 10,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 10_000,
});

pool.on("error", (error) => {
  logger.error({ err: error }, "Unexpected PostgreSQL pool error");
});

export async function verifyDatabaseConnection(): Promise<void> {
  await pool.query("SELECT 1 AS connected");
}
