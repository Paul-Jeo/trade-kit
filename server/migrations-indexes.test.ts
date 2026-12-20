import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import pg from "pg";
import { pgBin } from "../tests/runtime.ts";
import { cleanupExpiredSessions } from "./session-cleanup.ts";

const member = "00000000-0000-0000-0000-000000000001";
const account = "00000000-0000-0000-0000-000000000002";
const message = "00000000-0000-0000-0000-000000000003";
const legacy = "00000000-0000-0000-0000-000000000004";

function mediaId(messageId: string, index: number) {
  const hex = createHash("sha256").update(messageId + ":" + index).digest("hex");
  return hex.slice(0, 32).replace(/^(........)(....)(....)(....)(.*)$/, "$1-$2-$3-$4-$5");
}

async function verifyPlans(pool: pg.Pool) {
  await pool.query(`
    INSERT INTO chat_ai_suggestions(id,workspace_id,thread_id,wa_account_id,member_id,created_at)
      SELECT gen_random_uuid(),'w',md5('1')::uuid,'${account}','${member}',now()-i*interval '1 minute'
      FROM generate_series(1,500) i;
    INSERT INTO sessions(token_hash,member_id,expires_at)
      SELECT i::text,'${member}',now()+(i-125.5)*interval '1 hour' FROM generate_series(1,500) i;
    INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,position)
      SELECT gen_random_uuid(),'w','${account}','${message}',i FROM generate_series(2,501) i;
    ANALYZE chat_threads,chat_ai_suggestions,sessions,chat_media;
  `);
  const threads = `SELECT * FROM chat_threads WHERE workspace_id='w' AND wa_account_id='${account}'`;
  const recent = "ORDER BY last_message_at DESC NULLS LAST,id LIMIT 10";
  const queries = {
    chat_threads_account_recent_idx: `${threads} ${recent}`,
    chat_threads_needs_reply_idx: `${threads} AND needs_reply ${recent}`,
    chat_ai_suggestions_thread_recent_idx: `SELECT * FROM chat_ai_suggestions WHERE workspace_id='w'
      AND thread_id=md5('1')::uuid AND wa_account_id='${account}' ORDER BY created_at DESC,id DESC LIMIT 5`,
    chat_media_message_position_idx: `SELECT * FROM chat_media WHERE message_id='${message}' ORDER BY position,id LIMIT 5`,
    sessions_expires_at_idx: "SELECT token_hash FROM sessions WHERE expires_at < now() ORDER BY expires_at LIMIT 10",
  };
  for (const [name, sql] of Object.entries(queries)) {
    const index = await pool.query("SELECT indisvalid FROM pg_index WHERE indexrelid=$1::regclass", [name]);
    assert.equal(index.rows[0].indisvalid, true, name);
    const { rows } = await pool.query("EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) " + sql);
    const plan = JSON.stringify(rows[0]["QUERY PLAN"]);
    assert.ok(plan.includes(`"Index Name":"${name}"`), `${name}: ${plan}`);
  }
}

async function verifyCleanup(pool: pg.Pool) {
  const advisoryLockKey = 91917;
  const holder = await pool.connect();
  try {
    await holder.query("BEGIN");
    await holder.query("SELECT pg_advisory_xact_lock($1)", [advisoryLockKey]);
    assert.deepEqual(await cleanupExpiredSessions(pool, { advisoryLockKey }), { acquired: false, deleted: 0, batches: 0 });
    await holder.query("COMMIT");

    await holder.query("BEGIN");
    await holder.query("SELECT token_hash FROM sessions WHERE token_hash='1' FOR UPDATE");
    await assert.rejects(cleanupExpiredSessions(pool, { advisoryLockKey }), { code: "55P03" });
    const lock = await holder.query("SELECT pg_try_advisory_xact_lock($1) AS acquired", [advisoryLockKey]);
    assert.equal(lock.rows[0].acquired, true);
  } finally {
    await holder.query("ROLLBACK");
    holder.release();
  }
  assert.deepEqual(await cleanupExpiredSessions(pool, { advisoryLockKey, batchSize: 50, maxBatches: 2 }),
    { acquired: true, deleted: 100, batches: 2 });
  const tokens = async () => (await pool.query("SELECT token_hash::int AS id FROM sessions ORDER BY id")).rows.map(row => row.id);
  assert.deepEqual(await tokens(), Array.from({ length: 400 }, (_, i) => i + 101));
  assert.deepEqual(await cleanupExpiredSessions(pool), { acquired: true, deleted: 25, batches: 1 });
  assert.deepEqual(await tokens(), Array.from({ length: 375 }, (_, i) => i + 126));
  assert.deepEqual(await cleanupExpiredSessions(pool), { acquired: true, deleted: 0, batches: 0 });
}

test("upgrade chat indexes and clean expired sessions in an isolated cluster", async t => {
  const socket = createServer();
  await new Promise<void>(resolve => socket.listen(0, "127.0.0.1", resolve));
  const address = socket.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const dir = await mkdtemp(join(tmpdir(), "trade-indexes-"));
  const cluster = join(dir, "pg");
  const pool = new pg.Pool({ host: "127.0.0.1", port: address.port, database: "postgres", user: "tester", lock_timeout: 1500 });
  let started = false;
  try {
    execFileSync(join(pgBin, "initdb"), ["-D", cluster, "-U", "tester", "--locale=C", "-A", "trust", "-E", "UTF8"], { stdio: "ignore" });
    execFileSync(join(pgBin, "pg_ctl"), ["-D", cluster, "-l", join(dir, "pg.log"),
      "-o", `-h 127.0.0.1 -p ${address.port}`, "-w", "start"], { stdio: "ignore" });
    started = true;
    t.diagnostic((await pool.query("SHOW server_version")).rows[0].server_version);
    const migration = await readFile(new URL("./migrations.sql", import.meta.url), "utf8");
    await pool.query(migration);
    await pool.query(`
      DROP TABLE chat_reply_reminders;
      ALTER TABLE wa_accounts DROP COLUMN reminder_enabled_at, DROP COLUMN reminder_delay_seconds;
      ALTER TABLE chat_threads DROP COLUMN activity_epoch;
      ALTER TABLE chat_media DROP COLUMN IF EXISTS position;
      INSERT INTO members(id,workspace_id,name,role,password_hash) VALUES('${member}','w','tester','member','fixture');
      INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid) VALUES('${account}','w','${member}','test');
      INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid,last_message_at,needs_reply)
        SELECT md5(i::text)::uuid,'w','${account}',i::text,now()-i*interval '1 minute',i%10=0
        FROM generate_series(1,500) i;
      INSERT INTO chat_messages(id,workspace_id,thread_id,wa_account_id,direction,sent_at)
        SELECT id,'w',md5('1')::uuid,'${account}','in',now()
        FROM (VALUES ('${message}'::uuid),('${legacy}'::uuid)) m(id);
      INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id,filename,created_at) VALUES
        ('${mediaId(message, 1)}','w','${account}','${message}','same',now()-interval '1 day'),
        ('${mediaId(message, 0)}','w','${account}','${message}','same',now()),
        ('${mediaId(legacy, 0)}','w','${account}','${legacy}','mixed',now()),
        ('${account}','w','${account}','${legacy}','b',now()-interval '1 day'),
        ('${member}','w','${account}','${legacy}','a',now()-interval '1 day');
    `);
    const original = (await pool.query("SELECT * FROM chat_media ORDER BY id")).rows;
    for (let pass = 0; pass < 3; pass++) {
      await pool.query(migration);
      assert.deepEqual((await pool.query("SELECT reminder_enabled_at,reminder_delay_seconds FROM wa_accounts")).rows,
        [{ reminder_enabled_at: null, reminder_delay_seconds: 600 }]);
      assert.equal((await pool.query("SELECT count(*) FROM chat_threads WHERE activity_epoch=0")).rows[0].count, "500");
      assert.equal((await pool.query("SELECT * FROM chat_reply_reminders")).rowCount, 0);
      await assert.rejects(pool.query("UPDATE wa_accounts SET reminder_delay_seconds=59"), { code: "23514" });
      await assert.rejects(pool.query("UPDATE wa_accounts SET reminder_delay_seconds=7201"), { code: "23514" });
      const rows = (await pool.query("SELECT * FROM chat_media ORDER BY id")).rows;
      assert.deepEqual(rows.map(({ position, ...row }) => row), original);
      const positions = new Map(rows.map(row => [row.id, row.position]));
      assert.deepEqual([mediaId(message, 0), mediaId(message, 1), member, account, mediaId(legacy, 0)]
        .map(id => positions.get(id)), [0, 1, 0, 1, 2]);
    }
    const inserted = await pool.query(`INSERT INTO chat_media(id,workspace_id,wa_account_id,message_id)
      VALUES(gen_random_uuid(),'w',$1,$2) RETURNING position`, [account, message]);
    assert.equal(inserted.rows[0].position, 0);
    await assert.rejects(pool.query("UPDATE chat_media SET position=-1"), { code: "23514" });
    await assert.rejects(pool.query("UPDATE chat_media SET position=NULL"), { code: "23502" });
    await t.test("all five indexes are valid and selected by the planner", () => verifyPlans(pool));
    await t.test("cleanup skips an occupied lock and deletes only the oldest expired batches", () => verifyCleanup(pool));
  } finally {
    await pool.end();
    if (started) execFileSync(join(pgBin, "pg_ctl"), ["-D", cluster, "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
    await rm(dir, { recursive: true, force: true });
  }
});
