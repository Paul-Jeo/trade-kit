import {pgBin as bin} from '../tests/runtime.ts';
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, mkdir, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { createServer as netServer } from "node:net";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import pg from "pg";
import { unzipSync, zipSync } from "fflate";
import { byteHash, imageId, PREVIEW_VERSION } from "./images.ts";
import {type CompanyTemplate, type Data, type Quote} from "../src/domain.ts";
import {seed} from "../src/seed.fixture.ts";
import { upgradeCompanyWorkspace } from "../src/companies.ts";
import { createOrder, setOrderTemplate } from "../src/documents.ts";
// These tests cover the account login, so they run with open access turned off.
process.env.QUOTE_OPEN_ACCESS = "0";

test("authenticated asset HTTP preserves originals, upgrades legacy images and restores both variants", async t => {
  const tmp = await mkdtemp(join(tmpdir(), "trade-kit-assets-"));
  const cluster = join(tmp, "cluster");
  const socket = netServer();
  await new Promise<void>((ok) => socket.listen(0, "127.0.0.1", ok));
  const port = (socket.address() as { port: number }).port;
  await new Promise<void>((ok) => socket.close(() => ok()));
  execFileSync(join(bin, "initdb"), [
    "-D",
    cluster,
    "--locale=C", "--encoding=UTF8",
    "--auth-local=trust",
    "--auth-host=trust",
  ]);
  execFileSync(join(bin, "pg_ctl"), [
    "-D",
    cluster,
    "-l",
    join(tmp, "pg.log"),
    "-o",
    `-h 127.0.0.1 -p ${port}`,
    "-w",
    "start",
  ], {stdio:"ignore", windowsHide:true});
  const name = "assets_" + randomUUID().replaceAll("-", "");
  const admin = new pg.Pool({
    connectionString: `postgresql://127.0.0.1:${port}/postgres`,
  });
  admin.on("error", () => {});
  let api: any;
  let restored: any;
  let store: any;
  let foreignApi: ReturnType<typeof spawn> | undefined;
  try {
    await admin.query(`CREATE DATABASE ${name}`);
    process.env.QUOTE_WORKSPACE_ID = "local";
    process.env.QUOTE_PDF_ROOT = join(tmp, "pdf");
    process.env.DATABASE_URL = `postgresql://127.0.0.1:${port}/${name}`;
    const module = await import("./store.ts");
    store = module.store;
    const { createApi } = await import("./api.ts");
    api = await createApi();
    const base = await api.listen({ host: "127.0.0.1", port: 0 });
    const setup = await fetch(base + "/api/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "asset-admin",
        password: "assets-isolated-password",
      }),
    });
    assert.equal(setup.status, 200);
    const cookie = setup.headers.get("set-cookie")!.split(";")[0];
    const request = (path: string, options: RequestInit = {}) =>
      fetch(base + path, {
        ...options,
        headers: { Cookie: cookie, ...options.headers },
      });
    const original = await sharp({
      create: { width: 2400, height: 1200, channels: 3, background: "#125abc" },
    })
      .jpeg()
      .withMetadata({ orientation: 6 })
      .toBuffer();
    const dataUrl = "data:image/jpeg;base64," + original.toString("base64");
    let response = await request("/api/assets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataUrl }),
    });
    assert.equal(response.status, 200);
    const { asset } = await response.json();
    assert.equal(asset.sha256, byteHash(original));
    assert.equal(asset.preview.width, 800);
    assert.equal(asset.preview.height, 1600);
    assert.equal(asset.id, imageId(dataUrl));
    assert.equal(asset.preview.version, PREVIEW_VERSION);
    const originalRead = Buffer.from(
      await (await request(asset.originalUrl)).arrayBuffer(),
    );
    const previewRead = Buffer.from(
      await (await request(asset.preview.url)).arrayBuffer(),
    );
    assert.deepEqual(originalRead, original);
    assert.equal(byteHash(previewRead), asset.preview.sha256);
    assert.equal((await sharp(previewRead).metadata()).orientation, undefined);
    assert.equal((await fetch(base + asset.preview.url)).status, 401);
    await t.test("hot asset reads issue one pool SELECT and no transaction", async t => {
      // Isolate the asset query from the account session lookup.
      process.env.QUOTE_OPEN_ACCESS = "1";
      t.after(() => { process.env.QUOTE_OPEN_ACCESS = "0"; });
      const pool = t.mock.method(module.store.pool, "query");
      const sql = t.mock.method(pg.Client.prototype, "query");
      for (const [path, select] of [
        [asset.preview.url, /^SELECT bytes FROM asset_previews /i],
        [`/api/assets/${asset.id}`, /^SELECT metadata FROM asset_previews /i],
        [asset.originalUrl, /^SELECT mime,bytes FROM assets /i],
      ] as const) {
        pool.mock.resetCalls();
        sql.mock.resetCalls();
        const result = await request(path);
        assert.equal(result.status, 200);
        assert.equal(pool.mock.callCount(), 1);
        assert.equal(sql.mock.callCount(), 1);
        assert.match(String(sql.mock.calls[0].arguments[0]), select);
        assert.equal(result.headers.get("cache-control"), "private, no-store");
        if (path === asset.preview.url) {
          assert.equal(result.headers.get("content-type"), "image/png");
          assert.equal(result.headers.get("x-content-type-options"), "nosniff");
          assert.deepEqual(Buffer.from(await result.arrayBuffer()), previewRead);
        } else if (path === asset.originalUrl) {
          assert.deepEqual(Buffer.from(await result.arrayBuffer()), original);
        } else assert.deepEqual((await result.json()).asset, asset);
      }
    });
    await t.test("a failed cold decode releases the connection and concurrent retries share one build", async t => {
      const key = ["local", asset.id, PREVIEW_VERSION];
      const where = "WHERE workspace_id=$1 AND asset_hash=$2 AND version=$3";
      await store.pool.query(`DELETE FROM asset_previews ${where}`, key);
      let busy: number | undefined;
      t.mock.method(sharp.prototype, "metadata", async () => {
        busy = store.pool.totalCount - store.pool.idleCount;
        throw new Error("decode failed");
      }, { times: 1 });
      assert.equal((await request(asset.preview.url)).status, 400);
      assert.equal(busy, 0);
      assert.equal((await store.pool.query(`SELECT 1 FROM asset_previews ${where}`, key)).rowCount, 0);

      const decode = t.mock.method(sharp.prototype, "metadata");
      const results = await Promise.all(Array.from({ length: 8 }, (_, i) =>
        request(i % 2 ? asset.preview.url : `/api/assets/${asset.id}`),
      ));
      assert.equal(decode.mock.callCount(), 1);
      for (const [i, result] of results.entries()) {
        assert.equal(result.status, 200);
        if (i % 2) assert.deepEqual(Buffer.from(await result.arrayBuffer()), previewRead);
        else assert.deepEqual((await result.json()).asset, asset);
      }
      assert.equal((await store.pool.query(`SELECT 1 FROM asset_previews ${where}`, key)).rowCount, 1);
    });
    response = await request("/api/assets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataUrl }),
    });
    assert.deepEqual((await response.json()).asset, asset);
    assert.equal(
      (await store.pool.query("SELECT count(*) FROM asset_previews")).rows[0]
        .count,
      "1",
    );
    response = await request("/api/assets", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://foreign.example",
      },
      body: JSON.stringify({ dataUrl }),
    });
    assert.equal(response.status, 403);
    response = await request("/api/assets", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ dataUrl: "data:image/png;base64,iVBORw0KGgo=" }),
    });
    assert.equal(response.status, 400);
    const legacyBytes = await sharp({
      create: {
        width: 32,
        height: 16,
        channels: 4,
        background: { r: 255, g: 0, b: 0, alpha: 0.5 },
      },
    })
      .png()
      .toBuffer();
    const legacyData =
      "data:image/png;base64," + legacyBytes.toString("base64");
    const legacyId = imageId(legacyData);
    await store.pool.query("INSERT INTO assets VALUES($1,$2,$3,$4)", [
      "local",
      legacyId,
      "image/png",
      legacyBytes,
    ]);
    response = await request("/api/assets/" + legacyId);
    assert.equal(response.status, 200);
    const legacy = await response.json();
    assert.equal(legacy.asset.preview.width, 32);
    assert.deepEqual(
      Buffer.from(
        await (await request(legacy.asset.originalUrl)).arrayBuffer(),
      ),
      legacyBytes,
    );
    const brokenLegacy = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
    const brokenId = imageId(
      "data:image/png;base64," + brokenLegacy.toString("base64"),
    );
    await store.pool.query("INSERT INTO assets VALUES($1,$2,$3,$4)", [
      "local",
      brokenId,
      "image/png",
      brokenLegacy,
    ]);
    assert.deepEqual(
      Buffer.from(
        await (
          await request("/api/assets/" + brokenId + "/original")
        ).arrayBuffer(),
      ),
      brokenLegacy,
    );
    assert.equal(
      (await request("/api/assets/" + brokenId + "/preview")).status,
      400,
    );
    const foreignBytes = await sharp({
      create: { width: 3, height: 2, channels: 3, background: "#ffffff" },
    })
      .webp()
      .toBuffer();
    const foreignId = imageId(
      "data:image/webp;base64," + foreignBytes.toString("base64"),
    );
    await store.pool.query("INSERT INTO assets VALUES($1,$2,$3,$4)", [
      "foreign-workspace",
      foreignId,
      "image/webp",
      foreignBytes,
    ]);
    assert.equal((await request("/api/assets/" + foreignId)).status, 404);
    assert.equal(
      (await request("/api/assets/" + foreignId + "/original")).status,
      404,
    );
    const data = seed();
    data.commonTerms = [{ id: "packing", name: "包装", text: "旧条款文本" }];
    data.quotes[0].schemes[0].terms = "从库复制的旧条款文本";
    data.quotes[0].schemes[0].products[0].image = dataUrl;
    data.quotes[0].extras = [
      { id: "image-extra", label: "预览", type: "image", value: legacyData },
    ];
    await store.save(0, data);
    assert.equal(
      (await store.state()).data.quotes[0].schemes[0].products[0].image,
      dataUrl,
    );
    const invalid = structuredClone(data);
    invalid.quotes[0].revision++;
    invalid.quotes[0].schemes[0].products[0].image =
      "data:image/png;base64,iVBORw0KGgo=";
    await assert.rejects(store.save(1, invalid), /损坏/);
    assert.equal((await store.state()).revision, 1);
    execFileSync(join(bin, "pg_ctl"), [
      "-D",
      cluster,
      "-l",
      join(tmp, "pg.log"),
      "-w",
      "restart",
    ], {stdio:"ignore", windowsHide:true});
    assert.deepEqual(
      Buffer.from(await (await request(asset.originalUrl)).arrayBuffer()),
      original,
    );
    assert.deepEqual(
      Buffer.from(await (await request(asset.preview.url)).arrayBuffer()),
      previewRead,
    );
    const dump = join(tmp, "assets.dump");
    execFileSync(join(bin, "pg_dump"), [
      "-Fc",
      process.env.DATABASE_URL!,
      "-f",
      dump,
    ]);
    const restoredName = name + "_restored";
    await admin.query(`CREATE DATABASE ${restoredName}`);
    const restoreUrl = `postgresql://127.0.0.1:${port}/${restoredName}`;
    execFileSync(join(bin, "pg_restore"), [
      "--exit-on-error",
      "-d",
      restoreUrl,
      dump,
    ]);
    restored = new module.Store(restoreUrl);
    await restored.migrate();
    const rows = await restored.pool.query(
      "SELECT a.bytes AS original,p.bytes AS preview FROM assets a JOIN asset_previews p ON p.workspace_id=a.workspace_id AND p.asset_hash=a.hash WHERE a.workspace_id=$1 AND a.hash=$2 AND p.version=$3",
      ["local", asset.id, PREVIEW_VERSION],
    );
    assert.deepEqual(rows.rows[0].original, original);
    assert.deepEqual(rows.rows[0].preview, previewRead);
    const legacyPdfId = randomUUID();
    const legacyDir = join(process.env.QUOTE_PDF_ROOT!, legacyPdfId);
    await mkdir(legacyDir, { recursive: true });
    const legacyPdf = Buffer.from(
      "%PDF-1.4\nlegacy compatibility fixture\n%%EOF",
    );
    await writeFile(join(legacyDir, "quote.pdf"), legacyPdf);
    await writeFile(
      join(legacyDir, "manifest.json"),
      JSON.stringify({ filename: "legacy.pdf" }),
    );
    const downloaded = await request(`/api/pdf/${legacyPdfId}/quote.pdf`);
    assert.equal(downloaded.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(Buffer.from(await downloaded.arrayBuffer()), legacyPdf);
    const foreignPortProbe = netServer();
    await new Promise<void>((ok) =>
      foreignPortProbe.listen(0, "127.0.0.1", ok),
    );
    const foreignPort = (foreignPortProbe.address() as { port: number }).port;
    await new Promise<void>((ok) => foreignPortProbe.close(() => ok()));
    foreignApi = spawn(
      process.execPath,
      ["--experimental-strip-types", "server/api.ts"],
      {
        env: {
          ...process.env,
          QUOTE_WORKSPACE_ID: "foreign-space",
          PORT: String(foreignPort),
        },
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let started = false;
    let foreignError = "";
    foreignApi.stdout?.on("data", () => {
      started = true;
    });
    foreignApi.stderr?.on("data", (b) => (foreignError += b));
    for (let i = 0; i < 200 && !started; i++) {
      if (foreignApi.exitCode !== null) assert.fail(foreignError);
      await new Promise((ok) => setTimeout(ok, 20));
    }
    assert.ok(started, foreignError);
    const foreignBase = `http://127.0.0.1:${foreignPort}`;
    const foreignSetup = await fetch(foreignBase + "/api/setup", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "foreign-admin",
        password: "isolated-foreign-password",
      }),
    });
    assert.equal(foreignSetup.status, 200);
    const foreignCookie = foreignSetup.headers.get("set-cookie")!.split(";")[0];
    const forbiddenLegacy = await fetch(
      foreignBase + `/api/pdf/${legacyPdfId}/quote.pdf`,
      { headers: { Cookie: foreignCookie } },
    );
    assert.equal(forbiddenLegacy.status, 403);
    assert.deepEqual(await readFile(join(legacyDir, "quote.pdf")), legacyPdf);
    foreignApi.kill("SIGTERM");
    await new Promise((ok) => foreignApi!.once("exit", ok));
    const member = await request("/api/members", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "asset-member",
        password: "member-assets-password",
        role: "member",
      }),
    });
    assert.equal(member.status, 200);
    const login = await fetch(base + "/api/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "asset-member",
        password: "member-assets-password",
      }),
    });
    const memberCookie = login.headers.get("set-cookie")!.split(";")[0];
    response = await request("/api/assets", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: memberCookie },
      body: JSON.stringify({ dataUrl: legacyData }),
    });
    assert.equal(response.status, 200);
    const forbidden = structuredClone(data);
    forbidden.commonTerms![0].text = "成员越权修改";
    response = await request("/api/state", {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: memberCookie },
      body: JSON.stringify({ baseRevision: 1, data: forbidden }),
    });
    assert.equal(response.status, 403);
    assert.equal((await store.state()).revision, 1);
    data.commonTerms![0].text = "管理员更新条款";
    await store.save(1, data, "admin");
    assert.equal(
      (await store.state()).data.quotes[0].schemes[0].terms,
      "从库复制的旧条款文本",
    );
    const selected = structuredClone(data);
    selected.quotes[0].revision++;
    selected.quotes[0].extras.push({
      id: "choice",
      label: "颜色",
      type: "select",
      options: [{ code: "clear", label: "透明" }],
      value: "unknown",
    });
    await store.save(2, selected, "member");
    response = await request("/api/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: memberCookie },
      body: JSON.stringify(selected.quotes[0]),
    });
    assert.equal(response.status, 400);
    assert.equal(
      (await store.state()).data.quotes[0].extras.find(
        (f: any) => f.id === "choice",
      ).value,
      "unknown",
    );
    const missingNumber = structuredClone(data.quotes[0]);
    missingNumber.number = "";
    response = await request("/api/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(missingNumber),
    });
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /报价编号/);
    const priorFont = process.env.QUOTE_FONT_ZH;
    try {
      process.env.QUOTE_FONT_ZH = "/tmp/private-font-do-not-leak.ttf";
      response = await request("/api/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data.quotes[0]),
      });
      assert.equal(response.status, 503);
      const message = await response.json();
      assert.ok(!message.error.includes("private-font"));
      assert.match(message.error, /服务不可用/);
    } finally {
      if (priorFont === undefined) delete process.env.QUOTE_FONT_ZH;
      else process.env.QUOTE_FONT_ZH = priorFont;
    }
    await t.test("F8: import, save and render 15 orders with one immutable Excel workbook", async t => {
      const {readTemplateXlsx, templateXlsxMime} = await import("./asset-store.ts");
      const {runTemplateProgram} = await import("./templates/engine.ts");
      const {python, render} = await import("./render-service.ts");
      const {claim} = await import("./jobs.ts");
      const signal = new AbortController().signal;
      const current = await store.state();
      const workspace: Data = upgradeCompanyWorkspace(current.data);
      const companyId = workspace.companies![0].id;
      const source = join(tmp, "excel-source.xlsx");
      await runTemplateProgram(python, ["-c", `
from openpyxl import Workbook
import sys
book = Workbook()
sheet = book.active
sheet.column_dimensions['A'].width = 25
sheet.append(['Quotation'])
sheet.append(['Product', 'Quantity', 'Unit Price', 'Amount'])
sheet.append(['Old model', 2, 5, 10])
sheet.append(['Total', 2, None, 10])
book.save(sys.argv[1])
`, source], signal);
      const post = (path: string, body: unknown) => request(path, {
        method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body),
      });
      const importedResponse = await post("/api/template-import", {filename: "fixture.xlsx", mimeType: templateXlsxMime,
        companyId, docType: "quotation", dataBase64: (await readFile(source)).toString("base64")});
      assert.equal(importedResponse.status, 200);
      const {template: imported} = await importedResponse.json() as {template: CompanyTemplate};
      const ref = imported.customTemplate!;
      assert.match(ref.xlsxAssetId!, /^[a-f0-9]{64}$/);
      assert.equal(ref.xlsxBase64, undefined);
      const bytes = await readTemplateXlsx(store.pool, module.workspaceId, ref.xlsxAssetId!);
      assert.equal(ref.xlsxAssetId, byteHash(bytes));
      await assert.rejects(readTemplateXlsx(store.pool, "another-workspace", ref.xlsxAssetId!), /找不到/);

      const legacyBytes = Buffer.from(zipSync({...unzipSync(bytes), "test-padding.bin": new Uint8Array(4_300_000)}, {level: 0}));
      const id = byteHash(legacyBytes);
      const {xlsxAssetId: _, ...config} = ref;
      const legacy = {...imported, customTemplate: {...config, xlsxBase64: legacyBytes.toString("base64")}};
      workspace.companyTemplates!.push(legacy);
      const orders: Quote[] = Array.from({length: 15}, (_, i) => {
        const order = createOrder(workspace.templates[0], workspace, companyId);
        setOrderTemplate(order, legacy);
        setOrderTemplate(order, legacy, "quotation");
        order.customer = "Test buyer";
        Object.assign(order.schemes[0].products[0], {name: "Export model " + (i + 1), quantity: "2", unit: "PCS", price: "17.50"});
        return order;
      });
      workspace.quotes.push(...orders);
      const oldSize = Buffer.byteLength(JSON.stringify({baseRevision: current.revision, data: workspace}));
      assert.ok(oldSize > 80 * 1024 * 1024);

      const saved = await store.save(current.revision, workspace);
      const compact: Data = (await store.state()).data;
      const assertReference = (template: CompanyTemplate) => {
        assert.equal(template.customTemplate?.xlsxAssetId, id);
        assert.equal(template.customTemplate?.xlsxBase64, undefined);
      };
      assertReference(compact.companyTemplates!.find(template => template.id === legacy.id)!);
      for (const order of compact.quotes.slice(-15)) {
        assertReference(order.companyTemplate!);
        assertReference(order.doc!.templates!.quotation!);
      }
      const requestBody = JSON.stringify({baseRevision: saved.revision, data: compact});
      assert.ok(Buffer.byteLength(requestBody) < 1024 * 1024);
      t.diagnostic(`15 orders: ${oldSize} bytes with inline Excel; ${Buffer.byteLength(requestBody)} bytes with references`);
      const {rows: assets} = await store.pool.query("SELECT hash FROM assets WHERE workspace_id=$1 AND mime=$2 ORDER BY hash",
        [module.workspaceId, templateXlsxMime]);
      assert.deepEqual(assets.map((asset: {hash: string}) => asset.hash), [id, ref.xlsxAssetId].sort());

      const first = orders[0];
      const {updated: _updated, previewRevision: _preview, ...oldContent} = first;
      await store.pool.query("UPDATE quote_revisions SET content_hash=$1,data=$2 WHERE workspace_id=$3 AND quote_id=$4 AND revision=$5",
        [module.hash(oldContent), first, module.workspaceId, first.id, first.revision]);
      const migrated = await request("/api/state", {method: "PUT", headers: {"Content-Type": "application/json"}, body: requestBody});
      assert.equal(migrated.status, 200);
      const {quote: savedOrder} = await store.quote(first.id);
      assertReference(savedOrder.companyTemplate!);
      assertReference(savedOrder.doc.templates.quotation);
      const preview = await post("/api/template-preview", {template: savedOrder.companyTemplate, docType: "quotation", language: "zh"});
      assert.equal(preview.status, 200);
      assert.equal(Buffer.from(await preview.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");

      const queued = await post("/api/pdf", {quote: savedOrder, view: "quotation"});
      assert.equal(queued.status, 202, await queued.clone().text());
      const job = await claim();
      assert.equal(job?.id, (await queued.json()).jobId);
      const manifest = await render(job!.quote, job!.cache_key, job!.renderer_hash, {id: job!.id, token: job!.token},
        signal, undefined, "quotation");
      const renderedText = await runTemplateProgram(python, ["-c", "import sys; from pypdf import PdfReader; print(PdfReader(sys.argv[1]).pages[0].extract_text())",
        join(tmp, "pdf", manifest.id, "quote.pdf")], signal);
      assert.match(renderedText, /Export model 1/);
      assert.match(renderedText, /35\.00/);
    });
  } finally {
    if (
      foreignApi &&
      foreignApi.exitCode === null &&
      foreignApi.signalCode === null
    ) {
      foreignApi.kill("SIGTERM");
      await new Promise((ok) => foreignApi!.once("exit", ok));
    }
    await restored?.close();
    await api?.close();
    if (!api) await store?.close();
    await admin.end();
    execFileSync(join(bin, "pg_ctl"), ["-D", cluster, "-w", "stop"]);
    await rm(tmp, { recursive: true, force: true });
  }
});
