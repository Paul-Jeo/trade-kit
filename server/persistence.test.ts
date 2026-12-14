import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm, readFile, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import pg from "pg";
import sharp from "sharp";
import { createServer as netServer } from "node:net";
import { request as httpRequest } from "node:http";
import { seed, createQuote } from "../src/domain.ts";
import { validateData } from "./validation.ts";
// These tests cover the account login, so they run with open access turned off.
process.env.QUOTE_OPEN_ACCESS = "0";

// Target only this test's detached process tree. Windows has no negative process-group ids.
function stopTestProcess(child: ReturnType<typeof spawn>, signal: "SIGKILL" | "SIGTERM") {
  const { pid } = child;
  if (!pid || child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const exited = () => resolve();
    child.once("exit", exited);
    try {
      if (process.platform === "win32")
        execFileSync("taskkill.exe", ["/PID", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
      else process.kill(-pid, signal);
    } catch (error) {
      child.off("exit", exited);
      // The OS can report a missing process before Node delivers its exit event.
      const { status, code } = error as { status?: number; code?: string };
      const missing = process.platform === "win32" ? status === 128 : code === "ESRCH";
      if (missing && !child.kill(0)) resolve();
      else reject(error);
    }
  });
}

test("draft validation permits incomplete fields but rejects corrupt structure and image bytes", () => {
  const data = seed();
  data.quotes = [createQuote(data.templates[0], data.company, [])];
  assert.equal(validateData(data), data);
  assert.throws(
    () => validateData({ ...data, quotes: [data.quotes[0], data.quotes[0]] }),
    /重复/,
  );
  data.quotes[0].schemes[0].image = "data:image/png;base64,YWJj";
  assert.throws(() => validateData(data), /不一致/);
  assert.throws(() => validateData({ ...data, quotes: null }), /列表/);
  data.quotes[0].schemes[0].image = "";
  data.quotes[0].extras = [
    {
      id: "visible",
      type: "text",
      label: "隐藏",
      value: "保留",
      showInPdf: false,
    } as any,
  ];
  assert.equal((validateData(data).quotes[0].extras[0] as any).value, "保留");
  (data.quotes[0].extras[0] as any).showInPdf = "false";
  assert.throws(() => validateData(data), /布尔/);
});

test("company profiles are validated and orders must name an existing seller company", async () => {
  const { upgradeCompanies, newCompany } = await import("../src/companies.ts");
  const { createOrder } = await import("../src/documents.ts");
  const { validateQuote } = await import("./quote-validation.ts");
  const data = upgradeCompanies(seed());
  const order = createOrder(data.templates[0], data);
  delete order.companyTemplate; // Cover orders saved before company templates.
  data.quotes.push(order);
  assert.equal(validateData(data), data);
  const fresh = { ...newCompany(), name: "虚构机械有限公司", nameEn: "Example Machinery Co., Ltd." };
  const withNew = { ...data, companies: [...data.companies!, fresh] };
  assert.equal(validateData(withNew), withNew);
  const broken = (change: (d: any) => void) => { const d = structuredClone(withNew); change(d); return d; };
  assert.throws(() => validateData(broken((d) => d.companies.push(structuredClone(d.companies[0])))), /重复/);
  assert.throws(() => validateData(broken((d) => (d.companies[1].name = "  "))), /中文名称/);
  assert.throws(() => validateData(broken((d) => Object.assign(d.companies[1], { layout: "dongming", language: "de" }))), /东明经典/);
  assert.throws(() => validateData(broken((d) => (d.companies[1].language = "it"))), /默认语言/);
  assert.throws(() => validateData(broken((d) => (d.companies[1].extra = ""))), /未知字段/);
  // A seller is any existing company, not only the two original codes.
  const sold = broken((d) => { d.quotes.at(-1).doc.seller = fresh.id; d.quotes.at(-1).companyId = fresh.id; });
  assert.equal(validateData(sold), sold);
  assert.throws(() => validateData(broken((d) => (d.quotes.at(-1).doc.seller = "company-missing"))), /公司资料不存在/);
  assert.throws(() => validateData(broken((d) => (d.quotes.at(-1).companyId = "company-missing"))), /公司资料不存在/);
  const { companies: _c, ...legacy } = sold;
  assert.throws(() => validateData(legacy), /公司资料不存在/);
  // A single order is checked without the workspace list.
  assert.doesNotThrow(() => validateQuote(structuredClone(sold.quotes.at(-1))));
  const snapshot = structuredClone(order);
  Object.assign(snapshot.company, { nameEn: "Example", addressEn: "1 Example Road", nameVi: "", addressVi: "" });
  assert.doesNotThrow(() => validateData({ ...data, quotes: [snapshot] }));
  (snapshot.company as any).nameFr = "x";
  assert.throws(() => validateData({ ...data, quotes: [snapshot] }), /未知字段/);
});

test("select options and common term structures remain strict while incomplete select drafts save", () => {
  const data = seed();
  data.commonTerms = [{ id: "term", name: "付款", text: "双方约定" }];
  data.quotes[0].extras = [
    {
      id: "choice",
      type: "select",
      label: "颜色",
      options: [{ code: "clear", label: "透明" }],
      value: "",
    },
  ];
  assert.equal(validateData(data), data);
  data.quotes[0].extras[0].value = "unmapped-draft";
  assert.equal(validateData(data), data);
  data.quotes[0].extras[0].options!.push({ code: "clear", label: "重复" });
  assert.throws(() => validateData(data), /重复/);
  data.quotes[0].extras[0].options!.pop();
  data.commonTerms.push(data.commonTerms[0]);
  assert.throws(() => validateData(data), /重复/);
});

test("PostgreSQL transactions, concurrency, revisions, PDF cache, file recovery and dump restore", async (t) => {
  const tmp = await mkdtemp(join(tmpdir(), "trade-kit-backup-"));
  const bin = process.env.QUOTE_PG_BIN || "/opt/homebrew/opt/postgresql@17/bin";
  const cluster = join(tmp, "cluster");
  const socket = netServer();
  await new Promise<void>((ok) => socket.listen(0, "127.0.0.1", ok));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((ok) => socket.close(() => ok()));
  execFileSync(join(bin, "initdb"), [
    "-D",
    cluster,
    "--auth-local=trust",
    "--auth-host=trust",
  ]);
  execFileSync(join(bin, "pg_ctl"), [
    "-D",
    cluster,
    "-l",
    join(tmp, "postgres.log"),
    "-o",
    `-h 127.0.0.1 -p ${port}`,
    "-w",
    "start",
  ]);
  const adminUrl = `postgresql://127.0.0.1:${port}/postgres`;
  const admin = new pg.Pool({
    connectionString: adminUrl,
    connectionTimeoutMillis: 3000,
  });
  const name = `trade_kit_test_${randomUUID().replaceAll("-", "")}`;
  const restored = `${name}_restored`;
  const url = new URL(adminUrl);
  url.pathname = "/" + name;
  let server: any;
  let store: any;
  let restoredStore: any;
  const workers: ReturnType<typeof spawn>[] = [];
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    process.env.QUOTE_WORKSPACE_ID = "local";
    process.env.DATABASE_URL = url.toString();
    process.env.QUOTE_JOB_LEASE_SECONDS = "3";
    process.env.QUOTE_JOB_HEARTBEAT_MS = "500";
    process.env.QUOTE_JOB_POLL_MS = "50";
    const module = await import("./store.ts");
    store = module.store;
    await Promise.all([store.migrate(), store.migrate()]);
    assert.deepEqual(await store.state(), { revision: 0, data: null });
    const data = seed();
    data.quotes[0].id = "integration";
    const image =
      "data:image/png;base64," +
      (
        await sharp({
          create: {
            width: 1,
            height: 1,
            channels: 4,
            background: { r: 255, g: 255, b: 255, alpha: 1 },
          },
        })
          .png()
          .toBuffer()
      ).toString("base64");
    data.quotes[0].schemes[0].products[0].image = image;
    await store.save(0, validateData(data));
    const concurrent = await Promise.allSettled([
      store.save(1, data),
      store.save(1, data),
    ]);
    assert.equal(concurrent.filter((x) => x.status === "fulfilled").length, 1);
    assert.equal(concurrent.filter((x) => x.status === "rejected").length, 1);
    const changed = structuredClone(data);
    changed.quotes[0].customer = "changed without revision";
    await assert.rejects(store.save(2, changed), /修订/);
    assert.equal((await store.state()).revision, 2);
    changed.quotes[0].revision++;
    await store.save(2, changed);
    assert.equal((await store.revisions("integration")).length, 2);
    const second = new module.Store(url.toString());
    assert.deepEqual((await second.state()).data, changed);
    await second.close();
    assert.equal(
      (await store.pool.query("SELECT count(*) FROM assets")).rows[0].count,
      "1",
    );
    const { createServer } = await import("vite");
    const { stateApi } = await import("./state-api.ts");
    const { pdfApi } = await import("./pdf-api.ts");
    const { authApi } = await import("./auth.ts");
    const { jobsApi } = await import("./jobs-api.ts");
    const { templatePreviewApi } = await import("./template-preview-api.ts");
    const { presetCompanyTemplates } = await import("../src/company-templates.ts");
    server = await createServer({
      configFile: false,
      plugins: [authApi(), jobsApi(), stateApi(), pdfApi(), templatePreviewApi()],
      server: { host: "127.0.0.1", port: 0 },
      logLevel: "error",
    });
    await server.listen();
    const address = server.httpServer.address();
    const base = `http://127.0.0.1:${address.port}`;
    assert.equal((await globalThis.fetch(base + "/api/state")).status, 401);
    assert.deepEqual(
      await (await globalThis.fetch(base + "/api/session")).json(),
      { configured: false, user: null },
    );
    const hostileStatus = await new Promise<number>((ok, fail) => {
      const req = httpRequest(
        base + "/api/setup",
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Host: "attacker.example",
          },
        },
        (res) => {
          res.resume();
          res.on("end", () => ok(res.statusCode!));
        },
      );
      req.on("error", fail);
      req.end(
        JSON.stringify({
          name: "bad-admin",
          password: "isolated-test-password",
        }),
      );
    });
    assert.equal(hostileStatus, 403);
    assert.equal(
      (await (await globalThis.fetch(base + "/api/session")).json()).configured,
      false,
    );
    const badOriginSetup = await globalThis.fetch(base + "/api/setup", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://attacker.example",
      },
      body: JSON.stringify({
        name: "bad-admin",
        password: "isolated-test-password",
      }),
    });
    assert.equal(badOriginSetup.status, 403);
    const setup = await globalThis.fetch(base + "/api/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "test-admin",
        password: "isolated-test-password",
      }),
    });
    assert.equal(setup.status, 200);
    const cookie = setup.headers.get("set-cookie")!.split(";")[0];
    assert.match(setup.headers.get("set-cookie")!, /HttpOnly/);
    assert.match(setup.headers.get("set-cookie")!, /SameSite=Strict/);
    const fetch = (input: string, options: RequestInit = {}) =>
      globalThis.fetch(input, {
        ...options,
        headers: { Cookie: cookie, ...options.headers },
      });
    await t.test("template preview leaves order history, PDF jobs and exports unchanged", async () => {
      const counts = async () => (await store.pool.query(
        "SELECT (SELECT count(*) FROM quote_revisions) AS history, " +
        "(SELECT count(*) FROM pdf_jobs) AS jobs, (SELECT count(*) FROM pdf_exports) AS exports",
      )).rows[0];
      const before = await counts();
      const request = {
        method: "POST", headers: {"Content-Type": "application/json"},
        body: JSON.stringify({template: presetCompanyTemplates()[0], docType: "contract", language: "vi"}),
      };
      assert.equal((await fetch(base + "/api/template-preview", {
        ...request, headers: {...request.headers, Origin: "https://foreign.example"},
      })).status, 403);
      const preview = await fetch(base + "/api/template-preview", request);
      assert.equal(preview.status, 200);
      assert.equal(preview.headers.get("content-type"), "application/pdf");
      assert.equal(Buffer.from(await preview.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
      assert.deepEqual(await counts(), before);
    });
    const startWorker = () => {
      const worker = spawn(
        process.execPath,
        ["--experimental-strip-types", "server/worker.ts"],
        {
          cwd: process.cwd(),
          env: { ...process.env },
          stdio: ["ignore", "ignore", "pipe"],
          detached: true,
          windowsHide: true,
        },
      );
      workers.push(worker);
      worker.stderr?.on("data", () => {});
      return worker;
    };
    const resultFor = async (response: Response) => {
      const value = await response.json();
      if (response.status === 200) return value;
      assert.equal(response.status, 202, JSON.stringify(value));
      const end = Date.now() + 20000;
      while (Date.now() < end) {
        const state = await (
          await fetch(base + "/api/jobs/" + value.jobId)
        ).json();
        if (state.status === "succeeded") return state.result;
        if (state.status === "failed") assert.fail(state.error);
        await new Promise((ok) => setTimeout(ok, 50));
      }
      assert.fail("PDF job timeout");
    };

    assert.equal(
      (await (await fetch(base + "/api/session")).json()).user.role,
      "admin",
    );

    let response = await fetch(base + "/api/state");
    assert.equal((await response.json()).revision, 3);
    response = await fetch(base + "/api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: 2, data: changed }),
    });
    assert.equal(response.status, 409);
    response = await fetch(base + "/api/state", {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://other.example",
      },
      body: JSON.stringify({ baseRevision: 3, data: changed }),
    });
    assert.equal(response.status, 403);
    response = await fetch(base + "/api/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changed.quotes[0]),
    });
    assert.equal(response.status, 202);
    const firstJob = await response.json();
    const repeated = await fetch(base + "/api/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changed.quotes[0]),
    });
    assert.equal((await repeated.json()).jobId, firstJob.jobId);
    const interrupted = startWorker();
    let running = false;
    for (let i = 0; i < 150; i++) {
      const j = await (
        await fetch(base + "/api/jobs/" + firstJob.jobId)
      ).json();
      if (j.status === "running") {
        running = true;
        break;
      }
      await new Promise((ok) => setTimeout(ok, 10));
    }
    assert.ok(running);
    await stopTestProcess(interrupted, "SIGKILL");
    startWorker();
    startWorker();
    const pdf = await resultFor(
      new Response(JSON.stringify(firstJob), { status: 202 }),
    );
    const recovered = await (
      await fetch(base + "/api/jobs/" + firstJob.jobId)
    ).json();
    assert.equal(recovered.attempts, 2);
    assert.equal(recovered.status, "succeeded");
    assert.ok(pdf.createdAt);
    assert.equal(pdf.quoteId, "integration");
    response = await fetch(base + "/api/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changed.quotes[0]),
    });
    assert.equal((await response.json()).id, pdf.id);
    const before = Buffer.from(
      await (await fetch(base + pdf.url)).arrayBuffer(),
    );
    assert.ok(before.subarray(0, 4).toString() === "%PDF");
    await rm(resolve("output/pdf/generated", pdf.id), { recursive: true });
    assert.deepEqual(
      Buffer.from(await (await fetch(base + pdf.url)).arrayBuffer()),
      before,
    );
    changed.quotes[0].revision++;
    changed.quotes[0].customer = "next version";
    await store.save(3, changed);
    response = await fetch(base + "/api/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changed.quotes[0]),
    });
    const next = await resultFor(response);
    assert.notEqual(next.id, pdf.id);
    assert.deepEqual(
      Buffer.from(await (await fetch(base + pdf.url)).arrayBuffer()),
      before,
    );
    response = await fetch(base + "/api/quotes/integration/exports");
    assert.equal((await response.json()).exports.length, 2);
    response = await fetch(base + "/api/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "other-admin",
        password: "another-test-password",
      }),
    });
    assert.equal(response.status, 409);
    response = await fetch(base + "/api/members", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "test-member",
        password: "member-test-password",
        role: "member",
      }),
    });
    assert.equal(response.status, 200);
    const login = await globalThis.fetch(base + "/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "test-member",
        password: "member-test-password",
      }),
    });
    assert.equal(login.status, 200);
    const memberCookie = login.headers.get("set-cookie")!.split(";")[0];
    const memberFetch = (path: string, options: RequestInit = {}) =>
      fetch(base + path, {
        ...options,
        headers: { Cookie: memberCookie, ...options.headers },
      });
    assert.equal((await memberFetch("/api/members")).status, 403);
    const denied = structuredClone(changed);
    denied.company.name = "unauthorized";
    response = await memberFetch("/api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: 4, data: denied }),
    });
    assert.equal(response.status, 403);
    assert.equal((await store.state()).revision, 4);
    changed.quotes[0].revision++;
    changed.quotes[0].customer = "member edit";
    response = await memberFetch("/api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ baseRevision: 4, data: changed }),
    });
    assert.equal(response.status, 200);
    const badTemplate = structuredClone(changed);
    badTemplate.templates[0].name = "overwrite published";
    await assert.rejects(store.save(5, badTemplate), /发布模板/);
    assert.equal((await store.state()).revision, 5);
    changed.templates[0].version = 2;
    changed.templates[0].name = "new published version";
    await store.save(5, changed);
    assert.equal((await store.state()).revision, 6);
    assert.equal(changed.quotes[0].template.version, 1);
    const storedPasswords: pg.QueryResult<{ password_hash: string }> = await store.pool.query(
      "SELECT password_hash FROM members",
    );
    assert.equal(storedPasswords.rowCount, 2);
    assert.ok(
      storedPasswords.rows.every((r) => !r.password_hash.includes("password")),
    );
    assert.equal((await globalThis.fetch(base + pdf.url)).status, 401);
    const manifestPath = resolve(
      "output/pdf/generated",
      pdf.id,
      "manifest.json",
    );
    const originalManifest = await readFile(manifestPath);
    await writeFile(
      manifestPath,
      JSON.stringify({ ...pdf, workspaceId: "other-workspace" }),
    );
    assert.equal((await fetch(base + pdf.url)).status, 403);
    await writeFile(manifestPath, originalManifest);
    const legacyId = randomUUID();
    const legacyDir = resolve("output/pdf/generated", legacyId);
    await mkdir(legacyDir);
    await writeFile(join(legacyDir, "quote.pdf"), before);
    await writeFile(
      join(legacyDir, "manifest.json"),
      JSON.stringify({ filename: "legacy.pdf" }),
    );
    assert.equal(
      (await memberFetch(`/api/pdf/${legacyId}/quote.pdf`)).status,
      403,
    );
    assert.equal(
      (await fetch(base + `/api/pdf/${legacyId}/quote.pdf`)).status,
      200,
    );
    await rm(legacyDir, { recursive: true });
    response = await memberFetch("/api/logout", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 200);
    assert.equal((await memberFetch("/api/state")).status, 401);
    response = await globalThis.fetch(base + "/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "test-member",
        password: "member-test-password",
        role: "admin",
      }),
    });
    assert.equal(response.status, 400);

    const other = structuredClone(changed.quotes[0]);
    other.id = "independent";
    other.revision = 1;
    changed.quotes.push(other);
    await store.save(6, changed);
    const patchOne = structuredClone(changed.quotes[0]);
    patchOne.revision++;
    patchOne.customer = "quote PATCH one";
    const patchTwo = structuredClone(other);
    patchTwo.revision++;
    patchTwo.customer = "quote PATCH two";
    const patches = await Promise.all([
      fetch(base + "/api/quotes/integration", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          baseRevision: changed.quotes[0].revision,
          quote: patchOne,
        }),
      }),
      fetch(base + "/api/quotes/independent", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ baseRevision: other.revision, quote: patchTwo }),
      }),
    ]);
    assert.ok(patches.every((r) => r.status === 200));
    response = await fetch(base + "/api/quotes/integration", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        baseRevision: changed.quotes[0].revision,
        quote: patchOne,
      }),
    });
    assert.equal(response.status, 409);
    Object.assign(changed, (await store.state()).data);
    assert.equal(changed.quotes[0].customer, "quote PATCH one");
    assert.equal(changed.quotes[1].customer, "quote PATCH two");
    assert.equal((await store.state()).revision, 9);
    const inactive: any = structuredClone(changed);
    inactive.templates[0].status = "inactive";
    inactive.templateDrafts = [
      {
        ...structuredClone(inactive.templates[0]),
        status: "draft",
        version: 3,
        name: "editable draft",
      },
    ];
    inactive.templateVersions = [
      structuredClone(inactive.quotes[0].template),
      structuredClone(inactive.templates[0]),
    ];
    await store.save(9, validateData(inactive));
    Object.assign(changed, inactive);
    const stopped = structuredClone(changed);
    const newQuote = structuredClone(changed.quotes[0]);
    newQuote.id = "inactive-new";
    newQuote.revision = 1;
    stopped.quotes.push(newQuote);
    await assert.rejects(store.save(10, stopped), /停用/);
    assert.equal((await store.state()).revision, 10);
    assert.equal((await store.exports("integration")).length, 2);
    const members = await (await fetch(base + "/api/members")).json();
    assert.ok(members.members.every((u: any) => !("password_hash" in u)));
    const expiredLogin = await globalThis.fetch(base + "/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "test-member",
        password: "member-test-password",
      }),
    });
    const expiredCookie = expiredLogin.headers.get("set-cookie")!.split(";")[0];
    await store.pool.query(
      "UPDATE sessions SET expires_at=now()-interval '1 second' WHERE member_id=(SELECT id FROM members WHERE name='test-member')",
    );
    assert.equal(
      (await fetch(base + "/api/state", { headers: { Cookie: expiredCookie } }))
        .status,
      401,
    );
    let limited = false;
    for (let i = 0; i < 16; i++) {
      const response = await globalThis.fetch(base + "/api/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "unknown",
          password: "wrong-test-password",
        }),
      });
      if (response.status === 429) {
        limited = true;
        break;
      }
      assert.equal(response.status, 401);
    }
    assert.ok(limited);

    for (const w of workers) await stopTestProcess(w, "SIGTERM");
    const queueModule = await import("./jobs.ts");
    const probe = structuredClone(changed.quotes[0]);
    probe.id = "lease-recovery-probe";
    probe.revision = 1;
    const probeJob = await queueModule.enqueue(probe, "admin");
    assert.ok("jobId" in probeJob);
    const leased = await queueModule.claim();
    assert.equal(leased.id, probeJob.jobId);
    await store.pool.query(
      "UPDATE pdf_jobs SET lease_until=now()-interval '1 second' WHERE id=$1",
      [leased.id],
    );
    assert.equal(await queueModule.heartbeat(leased.id, leased.token), false);
    await queueModule.failJob(
      leased.id,
      leased.token,
      "stale worker must not fail job",
    );
    assert.equal((await queueModule.jobState(leased.id)).status, "running");
    const reclaimed = await queueModule.claim();
    assert.equal(reclaimed.id, leased.id);
    assert.notEqual(reclaimed.token, leased.token);
    await queueModule.failJob(leased.id, leased.token, "old token");
    assert.equal((await queueModule.jobState(leased.id)).status, "running");
    await queueModule.failJob(
      reclaimed.id,
      reclaimed.token,
      "isolated recoverable failure",
    );
    assert.equal((await queueModule.jobState(leased.id)).status, "failed");
    await store.pool.query(
      "UPDATE pdf_jobs SET attempts=3,cycle_attempts=3 WHERE id=$1",
      [leased.id],
    );
    response = await fetch(base + "/api/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(probe),
    });
    assert.equal(response.status, 409);
    response = await fetch(base + "/api/jobs/" + leased.id + "/retry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 202);
    const manualRetry = await response.json();
    assert.equal(manualRetry.jobId, leased.id);
    assert.equal((await queueModule.jobState(leased.id)).attempts, 3);
    assert.equal((await queueModule.jobState(leased.id)).cycleAttempts, 0);
    startWorker();
    startWorker();
    const retryResult = await resultFor(
      new Response(JSON.stringify(manualRetry), { status: 202 }),
    );
    const retried = await queueModule.jobState(leased.id);
    assert.equal(retried.attempts, 4);
    assert.equal(retried.cycleAttempts, 1);
    const events: pg.QueryResult<{ event: string }> = await store.pool.query(
      "SELECT event FROM pdf_job_events WHERE job_id=$1",
      [leased.id],
    );
    assert.ok(events.rows.some((r) => r.event === "failed"));
    assert.ok(events.rows.some((r) => r.event === "manual_retry"));
    response = await fetch(base + "/api/jobs/" + leased.id + "/retry", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).id, retryResult.id);
    await rm(resolve("output/pdf/generated", retryResult.id), {
      recursive: true,
      force: true,
    });
    const clamped = execFileSync(
      process.execPath,
      [
        "--experimental-strip-types",
        "--input-type=module",
        "-e",
        "import {heartbeatMs} from './server/jobs.ts'; console.log(heartbeatMs)",
      ],
      { env: { ...process.env, QUOTE_JOB_HEARTBEAT_MS: "99999" } },
    )
      .toString()
      .trim();
    assert.equal(Number(clamped), 1000);
    const portProbe = netServer();
    await new Promise<void>((ok) => portProbe.listen(0, "127.0.0.1", ok));
    const apiPort = (portProbe.address() as { port: number }).port;
    await new Promise<void>((ok) => portProbe.close(() => ok()));
    const apiProcess = spawn(
      process.execPath,
      ["--experimental-strip-types", "server/api.ts"],
      {
        env: { ...process.env, PORT: String(apiPort) },
        stdio: ["ignore", "pipe", "pipe"],
        detached: true,
        windowsHide: true,
      },
    );
    workers.push(apiProcess);
    let apiLog = "";
    let apiError = "";
    apiProcess.stdout?.on("data", (b) => (apiLog += b));
    apiProcess.stderr?.on("data", (b) => (apiError += b));
    const prod = `http://127.0.0.1:${apiPort}`;
    for (let i = 0; i < 200 && !apiLog.includes("Trade Kit API:"); i++) {
      if (apiProcess.exitCode !== null) assert.fail(apiError);
      await new Promise((ok) => setTimeout(ok, 20));
    }
    assert.match(apiLog, /Trade Kit API:/, apiError);
    assert.equal((await globalThis.fetch(prod + "/api/state")).status, 401);
    assert.equal(
      (await (await globalThis.fetch(prod + "/api/session")).json()).configured,
      true,
    );
    const productionLogin = await globalThis.fetch(prod + "/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "test-admin",
        password: "isolated-test-password",
      }),
    });
    assert.equal(productionLogin.status, 200);
    const prodCookie = productionLogin.headers.get("set-cookie")!.split(";")[0];
    const prodFetch = (path: string, options: RequestInit = {}) =>
      globalThis.fetch(prod + path, {
        ...options,
        headers: { Cookie: prodCookie, ...options.headers },
      });
    assert.equal((await prodFetch("/api/state")).status, 200);
    assert.equal((await prodFetch("/api/unknown")).status, 404);
    assert.equal((await globalThis.fetch(prod + "/.env")).status, 404);
    assert.equal((await globalThis.fetch(prod + "/server/api.ts")).status, 404);
    const spa = await globalThis.fetch(prod + "/quotes/integration/edit", {
      headers: { Accept: "text/html" },
    });
    assert.equal(spa.status, 200);
    assert.match(await spa.text(), /<div id="root">/);
    const productionPdf = await prodFetch("/api/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(changed.quotes[0]),
    });
    assert.equal(productionPdf.status, 202);
    const productionJob = await productionPdf.json();
    let productionResult: any;
    for (let i = 0; i < 400; i++) {
      const state = await (
        await prodFetch("/api/jobs/" + productionJob.jobId)
      ).json();
      if (state.status === "succeeded") {
        productionResult = state.result;
        break;
      }
      if (state.status === "failed") assert.fail(state.error);
      await new Promise((ok) => setTimeout(ok, 50));
    }
    assert.ok(productionResult);
    assert.equal((await prodFetch(productionResult.url)).status, 200);
    assert.equal(
      (await globalThis.fetch(prod + productionResult.url)).status,
      401,
    );
    assert.ok(!apiLog.includes("isolated-test-password"));
    await stopTestProcess(apiProcess, "SIGTERM");
    await rm(resolve("output/pdf/generated", productionResult.id), {
      recursive: true,
      force: true,
    });
    const dump = join(tmp, "backup.dump");
    execFileSync(join(bin, "pg_dump"), ["-Fc", url.toString(), "-f", dump]);
    await admin.query(`CREATE DATABASE ${restored}`);
    const restoreUrl = new URL(url);
    restoreUrl.pathname = "/" + restored;
    execFileSync(join(bin, "pg_restore"), [
      "--exit-on-error",
      "-d",
      restoreUrl.toString(),
      dump,
    ]);
    restoredStore = new module.Store(restoreUrl.toString());
    assert.deepEqual(await restoredStore.state(), await store.state());
    assert.deepEqual(await restoredStore.file(pdf.id, "quote.pdf"), before);
    assert.equal((await restoredStore.exports("integration")).length, 3);
    await server.close();
    server = undefined;
    await store.close();
    store = undefined;
    await restoredStore.close();
    restoredStore = undefined;
    await admin.end();
    execFileSync(join(bin, "pg_ctl"), [
      "-D",
      cluster,
      "-l",
      join(tmp, "postgres.log"),
      "-w",
      "restart",
    ]);
    store = new module.Store(url.toString());
    assert.deepEqual((await store.state()).data, changed);
    assert.deepEqual(await store.file(pdf.id, "quote.pdf"), before);
    await rm(resolve("output/pdf/generated", pdf.id), {
      recursive: true,
      force: true,
    });
    await rm(resolve("output/pdf/generated", next.id), {
      recursive: true,
      force: true,
    });
  } finally {
    const stopped = await Promise.allSettled(workers.map(w => stopTestProcess(w, "SIGTERM")));
    await server?.close();
    await store?.close();
    await restoredStore?.close();
    await admin.end().catch(() => {});
    execFileSync(join(bin, "pg_ctl"), ["-D", cluster, "-w", "stop"]);
    await rm(tmp, { recursive: true, force: true });
    const errors = stopped.filter(result => result.status === "rejected").map(result => result.reason);
    if (errors.length) throw new AggregateError(errors, "Failed to stop test processes");
  }
});

test("published template select definitions cannot bypass server checks", () => {
  const data = seed();
  data.templates[0].fields = [
    {
      id: "select-default",
      type: "select",
      label: "包装",
      options: [],
      value: "",
    },
  ];
  assert.throws(() => validateData(data), /发布模板/);
  data.templates[0].status = "draft";
  assert.equal(validateData(data), data);
  data.templates[0].fields[0].options = [{ code: "carton", label: "纸箱" }];
  data.templates[0].fields[0].value = "missing";
  data.templates[0].status = "published";
  assert.throws(() => validateData(data), /默认代码/);
  data.templates[0].fields[0].value = "carton";
  assert.equal(validateData(data), data);
});
