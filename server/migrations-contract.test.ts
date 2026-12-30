import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { pgBin } from "../tests/runtime.ts";
import { isolatedPg } from "./prospecting/pg-fixture.ts";

test("contract upgrade in an isolated search path preserves existing workspace data", async t => {
  await isolatedPg(t, pgBin);
  const { store, workspaceId } = await import("./store.ts");
  const { readEntities, saveOpportunity } = await import("./crm/sidecar.ts");
  const { executeCrmActionsTx } = await import("./crm/store.ts");
  const sql = await readFile(new URL("./migrations.sql", import.meta.url), "utf8");
  const c = await store.pool.connect();
  try {
    t.diagnostic((await c.query("SHOW server_version")).rows[0].server_version);
    await c.query("CREATE SCHEMA isolated");
    await c.query("BEGIN; SET LOCAL search_path TO isolated");
    await c.query(sql.split("CREATE EXTENSION IF NOT EXISTS pg_trgm")[0]);
    await c.query(`
      INSERT INTO members(id,workspace_id,name,role,password_hash) VALUES(gen_random_uuid(),'test','owner','member','fixture');
      INSERT INTO wa_accounts(id,workspace_id,member_id,wa_jid) SELECT gen_random_uuid(),workspace_id,id,'jid' FROM members;
      INSERT INTO chat_threads(id,workspace_id,wa_account_id,peer_jid)
        SELECT gen_random_uuid(),workspace_id,id,'peer' FROM wa_accounts;
      INSERT INTO bot_profiles(id,workspace_id,owner_member_id,name) SELECT gen_random_uuid(),workspace_id,id,'bot' FROM members;
      INSERT INTO bot_silent_outbox(id,workspace_id,owner_member_id,bot_id,account_id,thread_id,
        customer_id,peer_jid,platform,draft_text,scheduled_send_at)
        SELECT gen_random_uuid(),b.workspace_id,b.owner_member_id,b.id,t.wa_account_id,t.id,
          'buyer',t.peer_jid,'whatsapp','draft',now() FROM bot_profiles b CROSS JOIN chat_threads t;
      INSERT INTO crm_profiles(workspace_id,customer_id) VALUES ('test','buyer'),('other','buyer');
      INSERT INTO crm_opportunities(workspace_id,id,customer_id,title,is_primary,stage,status)
        VALUES ('test','deal','buyer','Deal',true,'S2','open'),('test','new','buyer','New',false,'S1','open');
      INSERT INTO crm_events(workspace_id,id,customer_id,opportunity_id,kind,actor,occurred_at,op_id,visibility,summary)
        SELECT w,gen_random_uuid(),'buyer','deal',kind,'owner',ts::timestamptz,'op','workspace_shared','change'
        FROM (VALUES ('test','stage_change','2025-02-01Z'),('test','stage_change','2025-01-01Z'),
          ('other','stage_change','2025-03-01Z'),('test','followup','2025-04-01Z')) e(w,kind,ts);
      INSERT INTO kb_companies(workspace_id,company_id) VALUES ('test','co');
      INSERT INTO kb_entries(workspace_id,company_id,id,data)
        VALUES ('test','co',gen_random_uuid(),'{"kind":"fact","status":"active","title":"catalog"}');
      INSERT INTO kb_quote_rows(workspace_id,company_id,id,data)
        VALUES ('test','co',gen_random_uuid(),'{"formulaMode":"markup","model":"catalog"}');
      INSERT INTO kb_assets(workspace_id,company_id,id,data) VALUES ('test','co',gen_random_uuid(),'{"sendPolicy":"allow"}');
      INSERT INTO assets(workspace_id,hash,mime,bytes) VALUES ('test','local','image/png','a'),('other','remote','image/png','b');
    `);
    await c.query("COMMIT");
    const migrate = async () => {
      await c.query("BEGIN; SET LOCAL search_path TO isolated");
      await c.query(sql);
    };
    await migrate();
    assert.deepEqual((await c.query("SELECT company_id FROM wa_accounts")).rows, [{ company_id: null }]);
    assert.deepEqual((await c.query("SELECT attachment_asset_ids FROM bot_silent_outbox")).rows, [{ attachment_asset_ids: [] }]);
    assert.deepEqual((await c.query(`SELECT id, stage_entered_at = CASE WHEN id='deal' THEN '2025-02-01Z'::timestamptz
      ELSE updated_at END AS correct FROM crm_opportunities ORDER BY id`)).rows,
      [{ id: "deal", correct: true }, { id: "new", correct: true }]);
    await c.query(`
      UPDATE wa_accounts SET company_id='co';
      UPDATE bot_silent_outbox SET attachment_asset_ids='["asset"]';
      UPDATE crm_opportunities SET stage_entered_at='2025-05-01Z' WHERE id='deal';
      UPDATE crm_opportunities SET stage_entered_at=NULL,updated_at='2025-06-01Z' WHERE id='new';
      COMMIT`);
    await migrate();
    assert.deepEqual((await c.query("SELECT company_id FROM wa_accounts")).rows, [{ company_id: "co" }]);
    assert.deepEqual((await c.query("SELECT attachment_asset_ids FROM bot_silent_outbox")).rows, [{ attachment_asset_ids: ["asset"] }]);
    assert.equal((await c.query("SELECT public.similarity('model','model') AS score")).rows[0].score, 1);
    await c.query("SET LOCAL enable_seqscan=off");
    for (const [table, fields] of [
      ["kb_entries", ["topic", "title", "searchAliases", "content"]],
      ["kb_quote_rows", ["brand", "model", "spec", "category", "restrictions", "searchAliases"]],
    ] as const) {
      const text = fields.map(key => `coalesce(data->>'${key}','')`).join(" || ' ' || ");
      for (const [index, predicate] of [
        ["trgm", `(${text}) ILIKE '%catalog%'`],
        ["fts", `to_tsvector('simple',${text}) @@ to_tsquery('simple','catalog')`],
      ]) {
        const query = `SELECT id FROM ${table} WHERE ${predicate}`;
        const plan = await c.query("EXPLAIN " + query);
        assert.ok(plan.rows.some(row => row["QUERY PLAN"].includes(`${table}_search_${index}_idx`)));
        assert.equal((await c.query(query)).rowCount, 1);
      }
    }
    async function rejects(statement: string, code: string) {
      await c.query("SAVEPOINT invalid");
      await assert.rejects(c.query(statement), { code });
      await c.query("ROLLBACK TO invalid; RELEASE invalid");
    }
    await rejects("UPDATE bot_silent_outbox SET attachment_asset_ids=NULL", "23502");
    await rejects("UPDATE crm_profiles SET cycle_days=0", "23514");
    await rejects("UPDATE crm_profiles SET cycle_days=-1", "23514");
    await c.query("UPDATE kb_assets SET asset_hash=NULL");
    await rejects("UPDATE kb_assets SET asset_hash='remote'", "23503");
    await rejects("UPDATE kb_assets SET asset_hash='missing'", "23503");
    await c.query("UPDATE kb_assets SET asset_hash='local'; DELETE FROM assets WHERE hash='local'");
    assert.deepEqual((await c.query("SELECT workspace_id,asset_hash FROM kb_assets")).rows,
      [{ workspace_id: workspaceId, asset_hash: null }]);

    const { opportunities } = await readEntities(c);
    assert.deepEqual(opportunities.map(o => o.stageEnteredAt), ["2025-05-01T00:00:00.000Z", "2025-06-01T00:00:00.000Z"]);
    const { stageEnteredAt, ...legacyDeal } = opportunities[0];
    await saveOpportunity(c, { ...legacyDeal, version: 2 });
    assert.equal((await readEntities(c)).opportunities[0].stageEnteredAt, stageEnteredAt);

    // A pending stage approval created before the upgrade has no stageEnteredAt.
    const approve = (title: string) => executeCrmActionsTx(c, { id: "member", role: "member", name: "owner" }, {
      opId: "approve", expectedVersions: { opportunities: { deal: 2 } },
      commands: [
        { kind: "update_profile", customerId: "buyer", patch: { cycleDays: 30 } },
        { kind: "save_opportunity", opportunity: { ...legacyDeal, title, stage: "S3", version: 2 } },
      ],
    }, { customerIds: ["buyer"] });
    await assert.rejects(approve("Changed"), /仅允许调整已有商机阶段/);
    await approve(legacyDeal.title);
    const saved = await readEntities(c);
    assert.equal(saved.profiles[0].cycleDays, 30);
    assert.equal(saved.opportunities[0].stage, "S3");
    assert.notEqual(saved.opportunities[0].stageEnteredAt, stageEnteredAt);
  } finally {
    await c.query("ROLLBACK");
    c.release();
    await store.pool.end();
  }
});
