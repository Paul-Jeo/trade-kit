import type { Pool } from "pg";

type CleanupOptions = {
  batchSize?: number;
  maxBatches?: number;
  advisoryLockKey?: number | bigint;
};

export async function cleanupExpiredSessions(pool: Pool, {
  batchSize = 500, maxBatches = 10, advisoryLockKey = 74319323,
}: CleanupOptions = {}) {
  if (!Number.isSafeInteger(batchSize) || batchSize < 1 || !Number.isSafeInteger(maxBatches) || maxBatches < 1)
    throw new RangeError("batchSize and maxBatches must be positive integers");

  const client = await pool.connect();
  let acquired = false;
  try {
    const { rows } = await client.query<{ acquired: boolean }>(
      "SELECT pg_try_advisory_lock($1) AS acquired", [advisoryLockKey]);
    acquired = rows[0].acquired;
    let deleted = 0;
    let batches = 0;
    while (acquired && batches < maxBatches) {
      const { rowCount } = await client.query(`DELETE FROM sessions WHERE expires_at < now() AND token_hash IN (
        SELECT token_hash FROM sessions WHERE expires_at < now() ORDER BY expires_at LIMIT $1
      )`, [batchSize]);
      if (!rowCount) break;
      deleted += rowCount;
      batches++;
    }
    return { acquired, deleted, batches };
  } finally {
    try {
      if (acquired) {
        await client.query("SELECT pg_advisory_unlock($1)", [advisoryLockKey]);
        acquired = false;
      }
    } finally {
      client.release(acquired);
    }
  }
}
