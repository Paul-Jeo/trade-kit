import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import fs, { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { createServer as netServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createServer } from "vite";
import { apiTestConfig, pgBin } from "../tests/runtime.ts";
import {seed} from "../src/seed.fixture.ts";
import { createOrder } from "../src/documents.ts";
import { upsert } from "../src/glossary.ts";
import { strategyOf, translationFields } from "../src/localization.ts";

const post = (body: unknown) => ({
  method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
});

test("PDF and translation concurrency on an isolated database", async t => {
  const tmp = await mkdtemp(join(tmpdir(), "trade-kit-hardening-"));
  const cluster = join(tmp, "pg");
  const socket = netServer();
  await new Promise<void>(ok => socket.listen(0, "127.0.0.1", ok));
  const address = socket.address();
  assert.ok(address && typeof address === "object");
  await new Promise<void>(ok => socket.close(() => ok()));
  const port = address.port;
  const cleanup: (() => unknown)[] = [() => rm(tmp, { recursive: true, force: true })];
  t.after(async () => { for (const close of cleanup.reverse()) await close(); });
  execFileSync(join(pgBin, "initdb"), ["-D", cluster, "-U", "tester", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  execFileSync(join(pgBin, "pg_ctl"), ["-D", cluster, "-l", join(tmp, "pg.log"), "-o", `-h 127.0.0.1 -p ${port}`, "-w", "start"], {stdio: "ignore"});
  cleanup.push(() => execFileSync(join(pgBin, "pg_ctl"), ["-D", cluster, "-m", "fast", "-w", "stop"]));
  process.env.DATABASE_URL = `postgresql://tester@127.0.0.1:${port}/postgres`;
  process.env.QUOTE_PDF_ROOT = join(tmp, "pdf");
  process.env.QUOTE_OPEN_ACCESS = "1";
  const { store, workspaceId } = await import("./store.ts");
  cleanup.push(() => store.close());
  const { authApi } = await import("./auth.ts");
  const { pdfApi } = await import("./pdf-api.ts");
  const { stateApi } = await import("./state-api.ts");
  const { jobsApi } = await import("./jobs-api.ts");
  const { localizationApi } = await import("./localization-api.ts");
  const { templatePreviewApi } = await import("./templates/preview-api.ts");
  const { templateImportApi } = await import("./templates/import-api.ts");
  const jobs = await import("./jobs.ts");
  const server = await createServer({...apiTestConfig, plugins: [
    authApi(), stateApi(), pdfApi(), jobsApi(), localizationApi(), templatePreviewApi(), templateImportApi(),
  ]});
  await server.listen();
  cleanup.push(() => server.close());
  const http = server.httpServer?.address();
  assert.ok(http && typeof http === "object");
  const base = `http://127.0.0.1:${http.port}/api`;
  const q = seed().quotes[0];
  await store.migrate();
  const id = randomUUID();
  const manifest = {id, workspaceId, filename: "test.pdf", pages: [{file: "page-1.png"}]};
  const files = {
    "manifest.json": Buffer.from(JSON.stringify(manifest)),
    "quote.pdf": Buffer.alloc(256 * 1024, 1),
    "page-1.png": Buffer.alloc(128 * 1024, 2),
  };

  await t.test("only identical in-flight fingerprints share the same read, including on failure", async t => {
    const {rendererFingerprint} = await import("./render-service.ts");
    const reads = t.mock.method(fs, "readFile", async () => { throw new Error("unavailable renderer"); });
    syncBuiltinESMExports();
    t.after(() => { reads.mock.restore(); syncBuiltinESMExports(); });
    const check = () => assert.rejects(rendererFingerprint(q), /unavailable renderer/);
    await Promise.all([check(), check(), assert.rejects(rendererFingerprint(q, "contract"), /unavailable renderer/)]);
    assert.equal(reads.mock.callCount(), 2);
    await check();
    assert.equal(reads.mock.callCount(), 3);
  });

  await t.test("state and PDF admission is bounded before the upload finishes", async t => {
    const {bodyBudget} = await import("./http/budget.ts");
    const leases = t.mock.method(bodyBudget, "lease");
    const uploads = ["/state", "/pdf", "/pdf"].map(path => {
      const req = request(base + path, {method: path === "/state" ? "PUT" : "POST",
        headers: {"Content-Type": "application/json", "Content-Length": "8"}});
      req.on("error", () => {});
      req.write("{");
      return req;
    });
    try {
      await until(() => leases.mock.callCount() === 3);
      for (const path of ["/state", "/pdf"]) {
        const res = await fetch(base + path, {...post({}), method: path === "/state" ? "PUT" : "POST"});
        assert.equal(res.status, 503);
        assert.ok(res.headers.get("retry-after"));
      }
      assert.equal(leases.mock.callCount(), 3);
    } finally {
      for (const req of uploads) req.destroy();
    }
    await until(() => {
      const probe = bodyBudget.lease();
      try { probe.reserve(96 * 1024 * 1024); return true; }
      catch { return false; }
      finally { probe.release(); }
    });
    assert.equal((await fetch(base + "/state", {...post({}), method: "PUT"})).status, 400);
  });

  await t.test("enqueue sees the committed export after blocking on FOR UPDATE", async () => {
    await jobs.enqueue(q, "admin");
    const job = await jobs.claim();
    assert.ok(job);
    let pending: Promise<Response> | undefined;
    await store.transaction(async worker => {
      await worker.query("SELECT id FROM pdf_jobs WHERE id=$1 FOR UPDATE", [job.id]);
      pending = fetch(base + "/pdf", post(q));
      const deadline = Date.now() + 20000;
      for (;;) {
        await worker.query("SELECT pg_stat_clear_snapshot()");
        const blocked = await worker.query(`SELECT query FROM pg_stat_activity
          WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`);
        if (blocked.rowCount) {
          assert.match(blocked.rows[0].query, /FROM pdf_jobs .*FOR UPDATE/);
          break;
        }
        assert.ok(Date.now() < deadline, "enqueue did not reach the row lock");
        await delay(10);
      }
      await worker.query("INSERT INTO pdf_exports(workspace_id,cache_key,id,quote_id,revision,manifest) VALUES($1,$2,$3,$4,$5,$6)",
        [workspaceId, job.cache_key, id, q.id, q.revision, manifest]);
      for (const [name, bytes] of Object.entries(files))
        await worker.query("INSERT INTO pdf_files VALUES($1,$2,$3)", [id, name, bytes]);
      await worker.query("UPDATE pdf_jobs SET status='succeeded',result=$2,lease_token=NULL,lease_until=NULL WHERE id=$1", [job.id, manifest]);
    });
    assert.ok(pending);
    const response = await pending;
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), manifest);
    await store.pool.query("UPDATE pdf_jobs SET result=NULL WHERE id=$1", [job.id]);
    assert.deepEqual(await jobs.retryJob(job.id, "admin"), {result: manifest});
    await store.pool.query("UPDATE pdf_jobs SET cache_key='missing' WHERE id=$1", [job.id]);
    await assert.rejects(jobs.retryJob(job.id, "admin"), {status: 503});
  });

  await t.test("twenty concurrent restores publish complete files once and preserve a valid manifest", async t => {
    const dir = join(tmp, "pdf", id);
    await rm(dir, {recursive: true, force: true});
    const reads = t.mock.method(store, "file");
    const responses = await Promise.all(Array.from({length: 20}, async (_, index) => {
      const name = (["quote.pdf", "page-1.png", "manifest.json"] as const)[index % 3];
      const res = await fetch(`${base}/pdf/${id}/${name}`);
      return {name, res, bytes: Buffer.from(await res.arrayBuffer())};
    }));
    for (const {name, res, bytes} of responses) {
      assert.equal(res.status, 200, name);
      assert.ok(bytes.equals(files[name]));
      assert.equal(res.headers.get("cache-control"), "private, no-store");
    }
    assert.equal(reads.mock.callCount(), 3);
    assert.deepEqual((await readdir(dir)).sort(), Object.keys(files).sort());
    const local = JSON.stringify(manifest, null, 2);
    await writeFile(join(dir, "manifest.json"), local);
    await rm(join(dir, "quote.pdf"));
    assert.equal((await fetch(`${base}/pdf/${id}/quote.pdf`)).status, 200);
    assert.equal(await readFile(join(dir, "manifest.json"), "utf8"), local);
    await writeFile(join(dir, "page-2.png"), "unlisted");
    assert.equal((await fetch(`${base}/pdf/${id}/page-2.png`)).status, 404);
  });

  await t.test("invalid UUIDs do not reach PostgreSQL", async () => {
    const bad = "1".repeat(36);
    for (const path of [`pdf/${bad}/quote.pdf`, `jobs/${bad}`, `localizations/${bad}`])
      assert.equal((await fetch(base + "/" + path)).status, 404, path);
  });

  await t.test("shutdown during claim gives the lease back without charging an attempt", async t => {
    const result = await jobs.enqueue({...q, id: "shutdown"}, "admin");
    assert.ok("jobId" in result);
    const signals = ["SIGINT", "SIGTERM"] as const;
    const original = signals.map(signal => new Set<unknown>(process.listeners(signal)));
    t.after(() => signals.forEach((signal, i) => {
      for (const listener of process.listeners(signal))
        if (!original[i].has(listener)) process.off(signal, listener);
    }));
    t.mock.method(store, "close", async () => {});
    store.pool.once("release", () => {
      const stop = process.listeners("SIGTERM").find(listener => !original[1].has(listener));
      assert.ok(stop);
      stop("SIGTERM");
    });
    await import("./worker.ts");
    const state = await jobs.jobState(result.jobId);
    assert.deepEqual([state.status, state.attempts, state.cycleAttempts], ["queued", 0, 0]);
    const next = await jobs.claim();
    assert.ok(next);
    await jobs.releaseClaimedJob(next.id, randomUUID());
    assert.equal((await jobs.jobState(next.id)).status, "running");
    await jobs.failJob(next.id, next.token, "Traceback: /private/customer/name.pdf");
    const failed = await jobs.jobState(next.id);
    assert.equal(failed.status, "failed");
    assert.doesNotMatch(failed.error, /Traceback|private|customer|name.pdf/);
    const errors = await store.pool.query("SELECT error FROM pdf_jobs WHERE id=$1", [next.id]);
    assert.equal(errors.rows[0].error, failed.error);
    await store.pool.query("UPDATE pdf_jobs SET error='old /private/legacy' WHERE id=$1", [next.id]);
    assert.equal((await jobs.jobState(next.id)).error, failed.error);
  });

  await t.test("preview and import share one queue, cancelled requests make room immediately", async t => {
    const {templateGate} = await import("./templates/api.ts");
    const release = await templateGate.acquire();
    const acquire = t.mock.method(templateGate, "acquire");
    const cancelled = new AbortController();
    const preview = fetch(base + "/template-preview", {...post({}), signal: cancelled.signal});
    try {
      await until(() => acquire.mock.callCount() === 1);
      const signal = acquire.mock.calls[0].arguments[0];
      assert.ok(signal);
      const queued = Array.from({length: 3}, () => fetch(base + "/template-import", post({})));
      await until(() => acquire.mock.callCount() === 4);
      const busy = await fetch(base + "/template-preview", post({}));
      assert.equal(busy.status, 503);
      assert.ok(busy.headers.get("retry-after"));
      cancelled.abort();
      await assert.rejects(preview, {name: "AbortError"});
      await until(() => signal.aborted);
      queued.push(fetch(base + "/template-preview", post({})));
      await until(() => acquire.mock.callCount() === 6);
      release();
      for (const response of await Promise.all(queued)) assert.equal(response.status, 400);
    } finally {
      release();
    }
  });

  await t.test("polls omit quote and failed entries survive revision pagination", async t => {
    const service = await import("./localization-service.ts");
    const quote = {...q, id: "historical", revision: 24, customer: "customer"};
    const entries = translationFields(quote).map(f => ({...f, text: f.fixed || f.source, origin: "manual"}));
    const old = entries.map(e => e.id === "customer" ? {...e, text: "earliest match"} : e);
    const wrong = entries.map(e => ({...e, context: "different"}));
    await store.pool.query(`INSERT INTO quote_revisions(workspace_id,quote_id,revision,content_hash,data)
      SELECT $1,$2,n,'test',$3 FROM generate_series(1,24) n`, [workspaceId, quote.id, quote]);
    await store.pool.query(`INSERT INTO localizations(id,workspace_id,quote_id,revision,strategy,quote,status,entries,model)
      SELECT gen_random_uuid(),$1,$2,n,$3,$4,CASE WHEN n=24 THEN 'queued' ELSE 'failed' END,
      CASE WHEN n=1 THEN $5::jsonb ELSE $6::jsonb END,'test' FROM generate_series(1,24) n`,
      [workspaceId, quote.id, strategyOf("vi"), quote, JSON.stringify(old), JSON.stringify(wrong)]);
    const job = await service.claimLocalization();
    assert.ok(job);
    const queries = t.mock.method(store.pool, "query");
    await service.runLocalization(job, new AbortController().signal);
    const result = await service.pollLocalization(job.id);
    assert.equal(result.entries.find(e => e.id === "customer")?.text, "earliest match");
    assert.equal(result.status, "succeeded");
    assert.deepEqual(await service.currentLocalization(quote), result);
    const sql = queries.mock.calls.map(c => String(c.arguments[0]).replace(/\s+/g, " ")).filter(s => /SELECT .* FROM localizations/i.test(s));
    assert.ok(sql.length >= 4);
    for (const query of sql) assert.doesNotMatch(query, /\*|\bquote\b/);
    assert.ok(sql.filter(s => /ORDER BY revision DESC.*LIMIT/i.test(s)).length >= 2);
  });

  await t.test("customer glossary overrides a manual address, fixed seller and manual fields stay intact", async t => {
    const service = await import("./localization-service.ts");
    const data = seed();
    const order = createOrder(data.templates[0], data);
    order.company.nameEn = "Fixed Seller";
    order.company.addressEn = "Fixed Address";
    order.customer = "Buyer";
    order.doc!.buyerAddress = "Sample Road";
    order.doc!.customerPick = {customerId: "buyer", version: 1,
      fields: {name: "Buyer", address: "Sample Road", contact: "", phone: "", registration: ""}};
    const glossary = upsert({}, {source: "Sample Road", scope: "customer", customerId: "buyer",
      language: "en", text: "Customer address", origin: "manual"});
    t.mock.method(store, "glossary", async () => glossary);
    const entries = translationFields(order, "en").map(f => ({
      ...f, text: f.id === "customer" ? "Manual Buyer" : f.id === "company/name" ? "Old Seller" : f.fixed || f.source,
      origin: "manual",
    }));
    await store.transaction(c => store.freeze(c, order));
    await store.pool.query(`INSERT INTO localizations(id,workspace_id,quote_id,revision,strategy,quote,status,entries,model)
      VALUES($1,$2,$3,$4,$5,$6,'queued',$7,'test')`,
      [randomUUID(), workspaceId, order.id, order.revision, strategyOf("en"), order, JSON.stringify(entries)]);
    const job = await service.claimLocalization();
    assert.ok(job);
    await service.runLocalization(job, new AbortController().signal);
    const done = await service.pollLocalization(job.id);
    const text = (id: string) => done.entries.find(e => e.id === id)?.text;
    assert.equal(text("doc/buyerAddress"), "Customer address");
    assert.equal(text("company/name"), "Fixed Seller");
    assert.equal(text("customer"), "Manual Buyer");
    assert.equal(done.usage?.requests, 0);
  });
});

async function until(condition: () => boolean) {
  const end = Date.now() + 5000;
  while (!condition()) {
    assert.ok(Date.now() < end, "request admission did not change");
    await delay(10);
  }
}

test("preview loads at most three images at once and download still requests the server", async t => {
  const {generatePdf, downloadPdf} = await import("../src/shared/pdf-client.ts");
  let active = 0, peak = 0, loaded = 0;
  class TestImage {
    onload?: () => void;
    set src(_url: string) {
      peak = Math.max(peak, ++active);
      queueMicrotask(() => { active--; loaded++; this.onload?.(); });
    }
  }
  Object.defineProperty(globalThis, "Image", {value: TestImage, configurable: true});
  t.after(() => { Reflect.deleteProperty(globalThis, "Image"); });
  const pages = Array.from({length: 10}, (_, i) => ({url: "page-" + i}));
  const requests = t.mock.method(globalThis, "fetch", async () => Response.json({id: "pdf", pages}));
  const quote = seed().quotes[0];
  await generatePdf(quote);
  await generatePdf(quote);
  await downloadPdf(quote);
  assert.deepEqual([peak, loaded, requests.mock.callCount()], [3, 10, 2]);
});
