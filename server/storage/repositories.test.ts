import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import pg from "pg";
import {seed} from "../../src/seed.fixture.ts";
import { Store, workspaceId } from "../store.ts";

function fixture(t: TestContext, query: (sql: string, params: unknown[]) => unknown) {
  const store = new Store();
  t.after(() => store.close());
  store.ready = Promise.resolve();
  const client = Object.assign(new pg.Client(), { release: t.mock.fn() });
  t.mock.method(client, "query", async (sql: string, params: unknown[]) => query(sql, params));
  t.mock.method(store.pool, "connect", async () => client);
  return { store, client, quote: seed().quotes[0] };
}

test("a missing quote on an existing transaction uses only the caller's client", async t => {
  const { store, client } = fixture(t, (sql, params) => {
    assert.match(sql, /FROM quote_heads/);
    assert.deepEqual(params, [workspaceId, "absent"]);
    return { rowCount: 0, rows: [] };
  });
  const migrate = t.mock.method(store, "migrate");
  await assert.rejects(store.quote("absent", client), { status: 404, message: "报价不存在" });
  assert.equal(migrate.mock.callCount(), 0);
  assert.equal(client.release.mock.callCount(), 0);
});

test("template publication checks the winner after an insert race and members cannot insert", async t => {
  let inserts = 0;
  const { store, client, quote } = fixture(t, sql => {
    if (sql.startsWith("INSERT INTO template_versions")) {
      inserts++;
      return { rowCount: 0 };
    }
    assert.match(sql, /^SELECT content_hash FROM template_versions/);
    return inserts ? { rowCount: 1, rows: [{ content_hash: "other" }] } : { rowCount: 0, rows: [] };
  });
  await assert.rejects(store.template(client, quote.template, "member"), { status: 403, message: "成员不能发布新模板" });
  assert.equal(inserts, 0);
  await assert.rejects(store.template(client, quote.template), { status: 409, message: "发布模板版本冲突" });
  assert.equal(inserts, 1);
});

test("expired PDF leases roll back before freezing quotes or writing files", async t => {
  const steps: string[] = [];
  const job = { id: "job", token: "expired" };
  const { store, client, quote } = fixture(t, (sql, params) => {
    if (sql.startsWith("SELECT id FROM pdf_jobs")) {
      assert.match(sql, /status='running' AND lease_until>now\(\) FOR UPDATE/);
      assert.deepEqual(params, [job.id, workspaceId, job.token]);
      steps.push("lease");
      return { rowCount: 0 };
    }
    steps.push(sql);
  });
  const freeze = t.mock.method(store, "freeze");
  await assert.rejects(store.register("key", quote, { id: "late" }, {}, "member", job),
    { status: 409, message: "任务租约已失效" });
  assert.deepEqual(steps, ["BEGIN", "lease", "ROLLBACK"]);
  assert.equal(freeze.mock.callCount(), 0);
  assert.equal(client.release.mock.callCount(), 1);
});

test("a concurrent PDF cache winner supplies the job result without another file insert", async t => {
  const winner = { id: "first" };
  const job = { id: "job", token: "current" };
  const steps: string[] = [];
  const { store, quote } = fixture(t, (sql, params) => {
    if (sql.startsWith("SELECT id FROM pdf_jobs")) {
      steps.push("lease");
      return { rowCount: 1 };
    }
    if (sql.startsWith("INSERT INTO pdf_exports(")) {
      steps.push("conflict");
      return { rowCount: 0 };
    }
    if (sql.startsWith("SELECT manifest")) {
      steps.push("winner");
      assert.deepEqual(params, [workspaceId, "key"]);
      return { rows: [{ manifest: winner }] };
    }
    if (sql.startsWith("UPDATE pdf_jobs")) {
      assert.deepEqual(params, [job.id, winner]);
      steps.push("succeeded");
    } else if (sql.startsWith("INSERT INTO pdf_job_events")) steps.push("event");
    else steps.push(sql);
  });
  t.mock.method(store, "freeze", async () => { steps.push("freeze"); return "hash"; });
  t.mock.method(store, "images", async () => { steps.push("images"); });
  const files = { "quote.pdf": Buffer.from("second") };
  assert.deepEqual(await store.register("key", quote, { id: "second" }, files, "member", job), winner);
  assert.deepEqual(steps, [
    "BEGIN", "lease", "freeze", "images", "conflict", "winner", "event", "succeeded", "COMMIT",
  ]);
});
