import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  DEFAULT_KB_GUARD_CONFIG, DEFAULT_KB_PRICING_CONFIG as pricing,
  type KbAsset, type KbImportRun, type KbQuoteRow, type KbWorkspaceResponse,
} from "../../src/kb-types.ts";
import { buildQuoteSearchAliases } from "./matcher.ts";
import { computeQuotePrice } from "./pricing.ts";

const row: KbQuoteRow = {
  id: "q", companyId: "c", brand: "晶澳", model: "JAM66D45", spec: "双面 590W", category: "组件",
  costPrice: 670, costCurrency: "CNY", unit: "pcs", productId: null, formulaMode: "markup", stockStatus: "in_stock",
  restrictions: "", searchAliases: "", sourceRef: "报价表#2", updatedAt: "",
};

test("prices use decimal half-up, tier quantities, fixed USD, direct FX, and restricted warnings", () => {
  assert.equal(computeQuotePrice(row, pricing).computedUsd, 101.5);
  assert.equal(computeQuotePrice(row, pricing, 149).computedUsd, 102);
  const bulk = computeQuotePrice(row, pricing, 700);
  assert.equal(bulk.computedUsd, 101);
  assert.match(bulk.formulaText, /670.*0\.01.*6\.7.*101\.000.*pcs.*报价表#2/);
  assert.equal(computeQuotePrice({ ...row, costPrice: 1.005, formulaMode: "fixed_usd" },
    { ...pricing, decimalPlaces: 2 }).computedUsd, 1.01);
  const battery = computeQuotePrice({ ...row, category: "HV Battery", restrictions: "禁止出口" },
    { ...pricing, directFxCategories: ["battery"] });
  assert.equal(battery.markupRate, 0);
  assert.equal(battery.computedUsd, 100);
  assert.match(battery.restrictedWarning, /禁售/);
  assert.equal(computeQuotePrice({ ...row, costPrice: null }, pricing).computedUsd, null);
});

test("quote indexing includes bilingual aliases, units and exact models", () => {
  const aliases = buildQuoteSearchAliases(row);
  for (const token of ["JA Solar", "bifacial", "590W", "590", "JAM66D45"]) assert.ok(aliases.includes(token));
});

test("knowledge API uses a private cluster, authenticated writes and atomic reviewed imports", async t => {
  const env = { ...process.env };
  const tmp = await mkdtemp(join(tmpdir(), "trade-kb-"));
  const bin = process.env.QUOTE_PG_BIN || [
    "/opt/homebrew/opt/postgresql@17/bin", "/usr/local/opt/postgresql@17/bin", "C:/Program Files/PostgreSQL/17/bin",
  ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
  const cluster = join(tmp, "db");
  const ctl = (...args: string[]) => execFileSync(join(bin, "pg_ctl"), ["-D", cluster, ...args], { stdio: "ignore" });
  const probe = createServer().listen(0, "127.0.0.1");
  await once(probe, "listening");
  const address = probe.address();
  assert.ok(address && typeof address !== "string");
  await new Promise<void>(resolve => probe.close(() => resolve()));
  let started = false;
  t.after(async () => {
    process.env = env;
    if (started) ctl("-m", "immediate", "-w", "stop");
    await rm(tmp, { recursive: true, force: true });
  });
  Object.assign(process.env, { DATABASE_URL: "postgresql://kb@127.0.0.1:" + address.port + "/postgres",
    QUOTE_OPEN_ACCESS: "0", QUOTE_WORKSPACE_ID: "kb-test" });
  execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "kb", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
  ctl("-l", join(tmp, "pg.log"), "-o", "-h 127.0.0.1 -p " + address.port, "-w", "start");
  started = true;
  const { createApi } = await import("../api.ts");
  const app = await createApi();
  try {
    const base = await app.listen({ host: "127.0.0.1", port: 0 }) + "/api/";
    let cookie = "";
    const api = async (path: string, method = "GET", data?: unknown, status = 200, headers = {}) => {
      const res = await fetch(base + "kb/" + path, { method, body: JSON.stringify(data),
        headers: { cookie, "content-type": "application/json", ...headers } });
      const body = await res.json();
      assert.equal(res.status, status, path + " " + JSON.stringify(body).slice(0, 250));
      return body;
    };
    const scope = "?companyId=test";
    const state = "workspace" + scope;
    await api(state, "GET", undefined, 401);
    const setup = await fetch(base + "setup", { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "kb-admin", phone: "13800000001", password: "local-test-password" }) });
    assert.equal(setup.status, 200);
    cookie = setup.headers.get("set-cookie")!.split(";")[0];
    const credentials = { name: "kb-reader", password: "local-reader-password" };
    const headers = { cookie, "content-type": "application/json" };
    assert.equal((await fetch(base + "members", { method: "POST", headers,
      body: JSON.stringify({ ...credentials, phone: "13800000002", role: "member" }) })).status, 200);
    const login = await fetch(base + "login", { method: "POST", headers, body: JSON.stringify(credentials) });
    const reader = { cookie: login.headers.get("set-cookie")!.split(";")[0] };
    await api(state, "GET", undefined, 200, reader);
    for (const [method, path] of [["POST", "imports/preview"], ["PATCH", "company" + scope], ["DELETE", "entries/1" + scope]]) {
      const denied = await api(path, method, {}, 403, reader);
      assert.equal(denied.error, "仅管理员可修改公司知识库与价格规则");
    }
    await t.test("PG search ranks multilingual facts, aliases and SKU within a single company", async () => {
      const companyId = "rank";
      const target = "?companyId=" + companyId;
      const search = (queryText: string, tags?: string[]) =>
        api("recall-test", "POST", { companyId, queryText, tags }, 200, reader);
      await api("company" + target, "PATCH", { guardConfig: { banTerms: ["渠道专享"] } });
      const fact = { kind: "fact", topic: "售后", title: "备件", content: "滤芯更换说明。银行账户 6222020022223333，成本 321.65，利润率 27%。",
        tags: ["维护"], sourceRef: "渠道专享", searchAliases: "渠道专享" };
      await api("entries" + target, "POST", fact);
      await api("entries?companyId=foreign", "POST", { ...fact, content: "滤芯更换 foreign" });
      const { store, workspaceId } = await import("../store.ts");
      await store.pool.query(`INSERT INTO kb_entries(workspace_id,company_id,id,data)
        VALUES ($1,$2,gen_random_uuid(),$3)`, [workspaceId, companyId, { ...fact, status: "active", sendPolicy: "forbidden" }]);
      const hits = await search("滤芯更换");
      assert.equal(hits.facts.length, 1);
      assert.match(hits.facts[0].content, /滤芯更换说明/);
      assert.doesNotMatch(JSON.stringify(hits), /6222020022223333|321\.65|27%|渠道专享|foreign/);
      assert.deepEqual((await search("滤芯更换", ["其他"])).facts, []);
      await api("entries" + target, "POST", { kind: "fact", topic: "parts", title: "condenser", content: "kit" });
      assert.equal((await search("condensar")).facts[0].title, "condenser");
      await api("entries" + target, "POST", { kind: "fact", topic: "spare", title: "components",
        content: "Size X available with adapter Q for export." });
      assert.equal((await search("X Q")).facts[0].title, "components");
      for (const quote of [row, { ...row, model: "SUN-12K", brand: "德业", category: "三相逆变器", spec: "12kW" }]) {
        await api("quotes" + target, "POST", quote);
      }
      assert.equal((await search("JA Solar 590W bifacial 800 pcs")).quotes[0].computedUsd, 101);
      assert.equal((await search("Deye 3-phase 12kW")).quotes[0].model, "SUN-12K");
      assert.equal((await search("SUN-12K")).quotes[0].model, "SUN-12K");
      assert.deepEqual((await search("price for 9000 cups?")).quotes, []);
      await store.pool.query(`UPDATE kb_quote_rows SET data=data||$3::jsonb WHERE workspace_id=$1 AND company_id=$2`,
        [workspaceId, companyId, { sendPolicy: "forbidden" }]);
      assert.deepEqual((await search("SUN-12K")).quotes, []);
      for (const sendPolicy of ["allow", "forbidden"]) {
        await api("assets" + target, "POST", { title: "玻璃瓶", filename: sendPolicy + ".jpg", sendPolicy });
      }
      await store.pool.query(`INSERT INTO kb_assets(workspace_id,company_id,id,data)
        VALUES ($1,$2,gen_random_uuid(),$3)`, [workspaceId, companyId, {
        title: "玻璃瓶", filename: "old.jpg", status: "deprecated", sendPolicy: "allow",
      }]);
      const bottles = await search("glass bottle");
      assert.deepEqual(bottles.assets.map((a: KbAsset) => a.filename), ["allow.jpg"]);
    });
    const initial: KbWorkspaceResponse = await api(state);
    assert.deepEqual(initial.company.pricingConfig, pricing);
    assert.deepEqual(initial.company.guardConfig, DEFAULT_KB_GUARD_CONFIG);
    assert.equal(initial.skill.deepCardCount, 5);
    assert.equal(initial.skill.coreStrategyCount, 12);
    await api("company" + scope, "PATCH", {}, 403, { origin: "https://foreign.invalid" });
    await api("company" + scope, "PATCH", {}, 415, { "content-type": "text/plain" });
    await api("company" + scope, "PATCH", { pricingConfig: { fxRate: 0 } }, 400);
    const { company } = await api("company" + scope, "PATCH", { pricingConfig: { fxRate: 7 }, guardConfig: { banTerms: ["bad"] } });
    assert.equal(company.pricingConfig.fxRate, 7);
    assert.deepEqual(company.guardConfig.banTerms, ["bad"]);
    assert.equal(company.prefixHash, initial.company.prefixHash);
    for (const [path, key, body, patch] of [
      ["entries", "entry", { kind: "fact", topic: "service", title: "Policy", content: "a" }, { content: "b" }],
      ["quotes", "quote", { brand: "glass", model: "cup", costPrice: 3 }, { costPrice: 4 }],
      ["assets", "asset", { filename: "forbidden/a.jpg", sendPolicy: "allow" }, { title: "A" }],
    ] as const) {
      const created = await api(path + scope, "POST", body);
      const record = path + "/" + created[key].id;
      if (path === "assets") assert.equal(created.asset.sendPolicy, "forbidden");
      await api(record + "?companyId=other", "PATCH", patch, 404);
      const edited = await api(record + scope, "PATCH", patch);
      assert.deepEqual(edited[key], { ...created[key], ...patch, updatedAt: edited[key].updatedAt });
      assert.ok((await api(record + scope, "DELETE")).ok);
      assert.equal((await api(state))[path].length, 0);
    }
    const files = [
      { relativePath: "kb/规则.md", filename: "规则.md", textContent: "# 注意\n## 交期\n先确认\n## 区域\n禁售" },
      { relativePath: "kb/报价.csv", filename: "报价.csv", textContent: '品牌,型号,规格,价格,备注\r\n晶澳,A,590W,"1,200","双面,\n""玻璃"""\r\nB,B,580W,20,ok' },
      { relativePath: "kb/禁用/x.png", filename: "x.png", assetOnly: true, sha256: "a".repeat(64) },
      { relativePath: "kb/assets.md", filename: "assets.md", textContent: "|文件名|用途|备注|\n|---|---|---|\n|a.jpg|询价|仅限当地|\n|b.jpg|样品|仅内部留档|" },
    ].map(f => ({ ...f, sizeBytes: f.textContent?.length ?? 1 }));
    const preview = async (list: unknown[]): Promise<KbImportRun> => (await api("imports/preview", "POST",
      { companyId: "test", files: list, useAiDistill: false })).run;
    const draft = await preview(files);
    const { entries, quotes, assets } = draft.proposedDiff;
    assert.equal(entries.length, 2);
    assert.equal(quotes.length, 2);
    assert.equal(quotes[0].costPrice, 1200);
    assert.match(quotes[0].searchAliases, /"玻璃"/);
    assert.deepEqual(assets.map(a => a.sendPolicy), ["forbidden", "allow", "forbidden"]);
    assert.equal(draft.conflicts.filter(c => c.kind === "forbidden_asset").length, 2);
    assert.equal((await api(state)).entries.length, 0);
    const apply = "imports/" + draft.id + "/apply";
    await api(apply, "POST", { acceptedOpIds: ["invalid"] }, 400);
    const acceptedOpIds = [...entries, ...quotes, ...assets].map(o => o.opId);
    const applied = await api(apply, "POST", { acceptedOpIds });
    assert.equal(applied.workspace.entries.length, 2);
    assert.equal(applied.workspace.quotes.length, 2);
    assert.equal(applied.workspace.assets.length, 3);
    assert.notEqual(applied.workspace.company.prefixHash, initial.company.prefixHash);
    await api(apply, "POST", { acceptedOpIds }, 409);
    const same = await preview(files);
    assert.ok(same.sourceFiles.every(f => f.status === "unchanged"));
    assert.equal((await api("imports/" + same.id + "/discard", "POST")).run.status, "discarded");
    const modified = await preview(files.slice(0, 2).map(f => ({ ...f,
      textContent: f.textContent?.replace("先确认", "预审").replace("1,200", "1,201") })));
    assert.equal(modified.proposedDiff.entries[0].action, "update");
    assert.ok(modified.conflicts.some(c => c.kind === "price_change"));
    assert.ok(modified.conflicts.some(c => c.kind === "rule_conflict"));
    const stale = await preview(files);
    await api("imports/" + modified.id + "/apply", "POST", { acceptedOpIds: [modified.proposedDiff.entries[0].opId] });
    await api("imports/" + stale.id + "/apply", "POST", { acceptedOpIds: [] }, 409);
    const reverted = await preview(files);
    assert.deepEqual(reverted.sourceFiles.map(f => f.status), ["parsed", "parsed", "unchanged", "unchanged"]);
    const duplicate = await preview([{ ...files[1], textContent: "model,price\nitem,10\nitem,20" }]);
    await api("imports/" + duplicate.id + "/apply", "POST", { acceptedOpIds: duplicate.proposedDiff.quotes.map(q => q.opId) }, 409);
    const paired = await preview([{ ...files[2], relativePath: "kb/b.jpg", filename: "b.jpg" },
      { ...files[3], textContent: "|文件名|备注|\n|---|---|\n|b.jpg|仅内部留档|" }]);
    assert.equal(paired.proposedDiff.assets.length, 1);
    assert.equal(paired.proposedDiff.assets[0].sendPolicy, "forbidden");
    const exported = await api("export" + scope);
    assert.deepEqual(exported.files.map((f: { relativePath: string }) => f.relativePath), ["01_rules.md","02_facts.md","03_quotes.tsv","04_assets.md"]);
    assert.match(exported.files[0].content, /预审/);
    assert.match(exported.files[2].content, /1200/);
    assert.equal((await api("workspace?companyId=other")).entries.length, 0);
    // Binary asset policy: reject legacy "restricted" middle state, support single/batch dedup, preserve stricter policy & metadata, reject control chars.
    await api("assets" + scope, "POST", { filename: "mid.pdf", sendPolicy: "restricted" }, 400);
    // B3: reject control characters and whitespace-only paths; mixed invalid batch writes 0 rows.
    const countBeforeBad = (await api(state)).assets.length;
    await api("assets" + scope, "POST", { filename: "bad\nname.pdf", sendPolicy: "allow" }, 400);
    await api("assets" + scope, "POST", { filename: "ok.pdf", relativePath: "dir\t/ok.pdf", sendPolicy: "allow" }, 400);
    await api("assets" + scope, "POST", { filename: "ok.pdf", relativePath: "   ", sendPolicy: "allow" }, 400);
    await api("assets/batch" + scope, "POST", {
      assets: [
        { filename: "never-written.pdf", relativePath: "D:\\外发素材\\never-written.pdf", sendPolicy: "allow" },
        { filename: "bad\x7f.pdf", relativePath: "bad\x7f.pdf", sendPolicy: "allow" },
      ],
    }, 400);
    assert.equal((await api(state)).assets.length, countBeforeBad);

    // B1 + B2: single & batch registration deduplicate by canonical path, keep same ID, preserve forbidden policy and existing metadata.
    const firstBatch = await api("assets/batch" + scope, "POST", {
      assets: [
        { filename: "catalog.pdf", relativePath: "D:\\外发素材\\catalog.pdf", title: "自定义画册", useCase: "发客户画册", cautionNote: "注意核对版本", assetHash: "b".repeat(64), sendPolicy: "forbidden" },
        { filename: "cost.xlsx", relativePath: "内部留档/cost.xlsx", sendPolicy: "allow" },
      ],
    });
    assert.equal(firstBatch.assets.length, 2);
    const catalog1 = firstBatch.assets.find((a: { filename: string }) => a.filename === "catalog.pdf");
    const cost1 = firstBatch.assets.find((a: { filename: string }) => a.filename === "cost.xlsx");
    assert.equal(catalog1.sendPolicy, "forbidden");
    assert.equal(cost1.sendPolicy, "forbidden");
    assert.equal(catalog1.relativePath, "D:/外发素材/catalog.pdf");

    // Re-registering same path via single POST with default "allow" and empty metadata keeps SAME ID, stays forbidden, and preserves custom title/useCase/cautionNote/hash.
    const reSingle = await api("assets" + scope, "POST", {
      filename: "catalog.pdf", relativePath: "d:/外发素材/catalog.pdf", sendPolicy: "allow",
    });
    assert.equal(reSingle.asset.id, catalog1.id);
    assert.equal(reSingle.asset.sendPolicy, "forbidden");
    assert.equal(reSingle.asset.title, "自定义画册");
    assert.equal(reSingle.asset.useCase, "发客户画册");
    assert.equal(reSingle.asset.cautionNote, "注意核对版本");
    assert.equal(reSingle.asset.assetHash, "b".repeat(64));

    // Re-registering same path in batch (even with mixed forbidden + allow entries in same request) keeps same ID & forbidden-wins.
    const reBatch = await api("assets/batch" + scope, "POST", {
      assets: [
        { filename: "dup.pdf", relativePath: "docs/dup.pdf", sendPolicy: "forbidden" },
        { filename: "dup.pdf", relativePath: "docs/dup.pdf", sendPolicy: "allow" },
      ],
    });
    assert.equal(reBatch.assets.length, 1);
    assert.equal(reBatch.assets[0].sendPolicy, "forbidden");

    // Explicit PATCH by ID can intentionally relax non-forbidden-keyword path to allow and update/clear fields.
    const relaxed = await api("assets/" + catalog1.id + scope, "PATCH", { sendPolicy: "allow", cautionNote: "" });
    assert.equal(relaxed.asset.id, catalog1.id);
    assert.equal(relaxed.asset.sendPolicy, "allow");
    assert.equal(relaxed.asset.cautionNote, "");
    const allAfter = (await api(state)).assets.filter((a: { filename: string }) => a.filename === "catalog.pdf");
    assert.equal(allAfter.length, 1);

    // R2-B1: UNC paths preserve leading // and share ID across \\ and // forms, staying distinct from single-slash paths.
    const uncBackslash = await api("assets" + scope, "POST", {
      filename: "unc-cat.pdf", relativePath: "\\\\fileserver\\catalog\\unc-cat.pdf", sendPolicy: "allow",
    });
    assert.equal(uncBackslash.asset.relativePath, "//fileserver/catalog/unc-cat.pdf");
    const uncForward = await api("assets" + scope, "POST", {
      filename: "unc-cat.pdf", relativePath: "//fileserver/catalog//unc-cat.pdf", sendPolicy: "forbidden",
    });
    assert.equal(uncForward.asset.id, uncBackslash.asset.id);
    assert.equal(uncForward.asset.sendPolicy, "forbidden");
    const singleSlash = await api("assets" + scope, "POST", {
      filename: "unc-cat.pdf", relativePath: "/fileserver/catalog/unc-cat.pdf", sendPolicy: "allow",
    });
    assert.notEqual(singleSlash.asset.id, uncBackslash.asset.id);
    assert.equal(singleSlash.asset.relativePath, "/fileserver/catalog/unc-cat.pdf");
    assert.equal(singleSlash.asset.sendPolicy, "allow");
  } finally { await app.close(); }
});

test("office parser keeps complete XLSX rows beyond the CRM excerpt and reads DOCX and PDF headings", async () => {
  const { templatePython } = await import("../templates/engine.ts");
  const { parseOffice, readTables } = await import("./table-parser.ts");
  const fixture = (code: string) => execFileSync(templatePython, ["-I", "-B", "-c", "import sys,io\nb=io.BytesIO()\n" + code +
    "\nf.save(b)\nsys.stdout.buffer.write(b.getvalue())"]);
  const xlsx = fixture("from openpyxl import Workbook\nf=Workbook()\ns=f.active\ns.append(['model','cost'])\nfor i in range(500): s.append(['model-'+str(i), i])");
  const [[, rows]] = await readTables(xlsx, ".xlsx");
  assert.deepEqual(rows.at(-1), ["model-499", "499"]);
  const doc = fixture("from docx import Document\nf=Document()\nf.add_paragraph('## Test')\nf.add_paragraph('Body')");
  assert.equal((await parseOffice(doc, ".docx")).text, "## Test\nBody");
  const pdf = execFileSync(templatePython, ["-I", "-B", "-c",
    "import sys\nfrom reportlab.pdfgen.canvas import Canvas\nc=Canvas(sys.stdout.buffer)\nc.drawString(20,500,'## Terms')\nc.drawString(20,470,'Confirm availability')\nc.save()"]);
  assert.match((await parseOffice(pdf, ".pdf")).text, /^## Terms\s+Confirm availability/);
});

test("B1 regression: server importer aligns forbidden paths with frontend scanner and blocks confidential docs/tables", async () => {
  const { assetPolicy, compileImport } = await import("./importer.ts");
  const forbiddenSamples = [
    "机密/铭牌.jpg",
    "confidential/nameplate.jpg",
    "严禁外发/doc.md",
    "不可外发/quotes.tsv",
    "勿发客户/a.png",
    "内部留档/c.jpg",
    "internal-only/b.png",
    "do-not-send/secret.txt",
  ];
  for (const path of forbiddenSamples) {
    assert.equal(assetPolicy(path), "forbidden", `expected forbidden for ${path}`);
  }
  const compiled = await compileImport(
    {
      companyId: "c1",
      useAiDistill: false,
      files: forbiddenSamples.map(relativePath => ({
        relativePath,
        filename: relativePath.split("/").pop()!,
        sizeBytes: 64,
        textContent: relativePath.endsWith(".md") ? "## 内部底价\n绝不外发" : relativePath.endsWith(".tsv") ? "品牌\t型号\tRMB价\nJA\t590W\t0.5" : undefined,
        assetOnly: /\.(jpg|png)$/.test(relativePath) ? true : undefined,
      })),
    },
    { entries: [], quotes: [], assets: [] },
    new Map(),
    "tester",
  );
  assert.equal(compiled.proposedDiff.entries.length, 0);
  assert.equal(compiled.proposedDiff.quotes.length, 0);
  assert.equal(compiled.proposedDiff.assets.length, forbiddenSamples.length);
  assert.ok(compiled.proposedDiff.assets.every(a => a.sendPolicy === "forbidden"));
  assert.equal(compiled.conflicts.filter(c => c.kind === "forbidden_asset").length, forbiddenSamples.length);
});

test("untitled imports split at paragraphs, sentences and Unicode windows, preserving headed sections", async () => {
  const { compileImport } = await import("./importer.ts");
  const body = "甲".repeat(1100) + "\n" + "乙".repeat(1050) + "。" + "🙂".repeat(1900) + "尾";
  const preview = async (textContent: string) => compileImport({ companyId: "test",
    files: [{ relativePath: "manual.txt", filename: "manual.txt", sizeBytes: Buffer.byteLength(textContent), textContent }] },
    { entries: [], quotes: [], assets: [] }, new Map(), "user");
  const { proposedDiff, conflicts } = await preview(body);
  const entries = proposedDiff.entries.filter(e => e.action !== "deprecate");
  assert.ok(entries.length > 2);
  assert.deepEqual(conflicts, []);
  assert.ok(entries[0].content.endsWith("甲"));
  assert.ok(entries[1].content.startsWith("甲") && entries[1].content.endsWith("。"));
  assert.ok(entries.every(e => e.content.length <= 1600 && !/[\ud800-\udfff]/u.test(e.content)));
  assert.ok(entries.at(-1)!.content.endsWith("尾"));
  const headed = await preview("## Heading\n" + body);
  assert.deepEqual(headed.proposedDiff.entries.map(e => "content" in e && e.content), [body]);
});

test("Office parser rejects empty and corrupt files, skips empty cells and keeps tables in reading order", async () => {
  const { templatePython } = await import("../templates/engine.ts");
  const { parseOffice } = await import("./table-parser.ts");
  const { compileImport } = await import("./importer.ts");
  const fixture = (code: string) => execFileSync(templatePython, ["-I", "-B", "-c", "import sys\n" + code]);
  const doc = (code: string) => fixture("from docx import Document\nimport io\nout=io.BytesIO()\nf=Document()\n" + code + "\nf.save(out)\nsys.stdout.buffer.write(out.getvalue())");
  const pdf = (code: string) => fixture("from reportlab.pdfgen.canvas import Canvas\nc=Canvas(sys.stdout.buffer)\n" + code + "\nc.save()");
  await assert.rejects(parseOffice(Buffer.alloc(0), ".pdf"), /空/);
  await assert.rejects(parseOffice(Buffer.from([255, 0, 254]), ".docx"), /损坏/);
  await assert.rejects(parseOffice(doc("f.add_table(1,2)"), ".docx"), /文字/);
  await assert.rejects(parseOffice(pdf("c.showPage()"), ".pdf"), /文字/);
  await assert.rejects(parseOffice(pdf("for i in range(21): c.showPage()"), ".pdf"), /20/);
  const table = doc("f.add_paragraph('First')\nt=f.add_table(1,2)\nt.cell(0,0).text='A'\nt.cell(0,1).text='B'\nf.add_paragraph('Last')");
  assert.match((await parseOffice(table, ".docx")).text, /First[\s\S]*A \| B[\s\S]*Last/);
  const long = doc("for i in range(180): f.add_paragraph(str(i)+' text.'*15)");
  const pages = pdf("for i in range(50): c.drawString(10,800-i*12,'line %d '%i+'word '*10)");
  const files = [long, pages, Buffer.from([0xff, 0x80])].map((bytes, i) => {
    const filename = ["long.docx", "pages.pdf", "bad.txt"][i];
    return { filename, relativePath: filename, sizeBytes: bytes.length, base64Content: bytes.toString("base64") };
  });
  const result = await compileImport({ companyId: "test", files }, { entries: [], quotes: [], assets: [] }, new Map(), "user");
  for (const file of files.slice(0, 2)) assert.ok(result.proposedDiff.entries.filter(e => e.sourceRef === file.filename).length > 1);
  assert.ok(result.conflicts.some(c => c.message.includes("12,000")));
  assert.equal(result.sourceFiles[2].status, "failed");
});

test("KB recall boundaries without PostgreSQL", async t => {
  const { searchKb } = await import("./search.ts");
  const { store } = await import("../store.ts");
  const calls: unknown[][] = [];
  let records: object[] = [];
  t.mock.method(store.pool, "query", async (sql: string, params: unknown[]) => {
    if (sql.includes("FROM kb_companies")) return { rows: [{ guardConfig: { banTerms: ["特定渠道"] } }] };
    calls.push(params);
    return { rows: records.map(record => ({ record })) };
  });
  const search = (queryText = "catalog", limit?: number) => searchKb({ companyId: "test", queryText, limit }, store.pool, "fact");

  await t.test("sensitive heading blocks a bare body and counts each fact once", async () => {
    records = [
      { title: "公司银行账号", content: "ICBC 622202001234567890" },
      { topic: "内部底价", content: "590W: ¥500/pcs" },
      { title: "内部红线", content: "internal details" },
      { topic: "特定渠道", content: "wholesale" },
      { title: "Gross margin", content: "15%" },
    ];
    const hits = await search();
    assert.deepEqual(hits.facts, []);
    assert.equal(hits.diagnostics.redactedFactCount, records.length);
  });

  await t.test("whole clauses and bare values following private labels are redacted", async () => {
    const privateText = [
      "¥500 是我们的底价。622202001234567890 为公司银行账号。15% markup on FOB.",
      "银行账号：\n622202001234567890", "底价：\n¥500/pcs", "毛利率：\n15%",
      "SWIFT:\nICBKCNBJXXX", "IBAN:\nGB82 WEST 1234 5698 7654 32", "Account No. 622202001234567890",
      "bank account:\n6222 0200 1234 5678", "T/T bank transfer to 622202001234567890", "¥1,500 为内部成本",
      "cost price $500, unit cost $500, factory cost $500, 出厂价¥500，内部成本500，加价15%，利润率15%",
    ];
    records = privateText.map(content => ({ content: content + "\nFOB China $101/pcs." }));
    const hits = await search("prices", 20);
    assert.equal(hits.facts.length, records.length);
    assert.equal(hits.diagnostics.redactedFactCount, records.length);
    for (const fact of hits.facts) {
      assert.doesNotMatch(fact.content, /500|6222|15%|ICBK|GB82|WEST|¥1,/);
      assert.match(fact.content, /\[已脱敏\]/);
      assert.match(fact.content, /FOB China \$101\/pcs/);
    }
  });

  await t.test("public trade terms, sentences, decimals, links and long SKUs survive", async () => {
    const text = "Lead time is 15 days. Shipping cost depends on destination port. Warranty is 25 years. FOB China $101.5/pcs.\n"
      + "T/T bank transfer, bank transfer, freight cost, delivery cost, cost-effective.\n"
      + "支持T/T银行电汇，常规交期15天，FOB报价$101/片。https://example.test/a.b?sku=1234567890123 SKU 1234567890123";
    records = [{ title: "Shipping cost", content: text },
      { content: "Lead time 15 days. Unit cost $30. Warranty 25 years, margin 12%, FOB $101.5/pcs." }];
    const hits = await search();
    assert.equal(hits.facts[0].content, text);
    assert.equal(hits.facts[0].title, "Shipping cost");
    assert.match(hits.facts[1].content, /Lead time 15 days.*已脱敏.*Warranty 25 years.*已脱敏.*FOB \$101\.5\/pcs/);
    assert.doesNotMatch(hits.facts[1].content, /30|12%/);
  });

  await t.test("punctuation never reaches a matching query, single characters do", async () => {
    records = [{ content: "test" }];
    calls.length = 0;
    for (const q of [".", "。", "-", "/", "?", "  %_?! "]) assert.deepEqual((await search(q)).facts, []);
    assert.equal(calls.length, 0);
    for (const q of ["瓶", "X", "7"]) assert.equal((await search(q)).facts.length, 1);
    assert.equal(calls.length, 3);
  });

  await t.test("late models and translated aliases outrank stop words, legacy nulls and invalid limits are safe", async () => {
    records = [{ title: null, topic: null, sourceRef: null, searchAliases: null, content: "catalog" }];
    const query = "hi is it in stock please share your current catalog including technical data sheets and other available options for solar panels JAM66-590";
    assert.equal((await search(query, NaN)).facts[0].title, "");
    const params = calls.at(-1)!;
    const patterns = params[3];
    assert.ok(Array.isArray(patterns) && patterns.includes("%jam66-590%") && patterns.includes("%组件%"));
    assert.ok(!patterns.includes("%hi%") && !patterns.includes("%in%"));
    assert.equal(params[5], 5);
    for (const [input, expected] of [[Infinity, 5], [0, 1], [100, 20]]) {
      await search(query, input);
      assert.equal(calls.at(-1)![5], expected);
    }
  });
});
