import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import sharp from "sharp";
import type { KbProductSyncResponse, KbRecallTestResponse, KbWorkspaceResponse } from "../../src/kb-types.ts";
import { libraryProduct } from "../validation/products.ts";

async function makePngDataUrl(width = 16, height = 16, r = 37, g = 99, b = 235) {
  const buf = await sharp({
    create: { width, height, channels: 4, background: { r, g, b, alpha: 1 } },
  }).png().toBuffer();
  return `data:image/png;base64,${buf.toString("base64")}`;
}

async function makeGifDataUrl() {
  const buf = await sharp({
    create: { width: 12, height: 12, channels: 4, background: { r: 21, g: 128, b: 61, alpha: 1 } },
  }).gif().toBuffer();
  return `data:image/gif;base64,${buf.toString("base64")}`;
}

async function makeAnimatedGifDataUrl() {
  const frameSize = 12 * 12 * 4;
  const raw = Buffer.alloc(frameSize * 2);
  for (let i = 0; i < 12 * 12; i++) {
    raw[i * 4] = 37; raw[i * 4 + 1] = 99; raw[i * 4 + 2] = 235; raw[i * 4 + 3] = 255;
    const j = frameSize + i * 4;
    raw[j] = 21; raw[j + 1] = 128; raw[j + 2] = 61; raw[j + 3] = 255;
  }
  const buf = await sharp(raw, {
    raw: { width: 12, height: 24, channels: 4, pageHeight: 12 },
  })
    .gif({ delay: [100, 100] })
    .toBuffer();
  const meta = await sharp(buf, { animated: true }).metadata();
  assert.equal(meta.pages, 2);
  return `data:image/gif;base64,${buf.toString("base64")}`;
}

test("libraryProduct validation allows optional companyId while keeping legacy products valid", () => {
  const base = {
    id: "prod-1",
    version: 1,
    name: "590W Panel",
    model: "JAM66D45",
    unit: "pcs",
    price: "105",
    images: [],
    params: [{ id: "p1", name: "功率", value: "590W" }],
    disabled: false,
    updated: new Date().toISOString(),
  };
  assert.doesNotThrow(() => libraryProduct(base));
  assert.doesNotThrow(() => libraryProduct({ ...base, companyId: "factory-a" }));
  assert.throws(() => libraryProduct({ ...base, companyId: 123 }));
});

test("Wave 1B: kb_assets real image FK + 14MiB/non-image guard, idempotent companyId SKU sync, RBAC 403, and 3s recall test", async t => {
  const env = { ...process.env };
  let dbUrl = process.env.TEST_PG_URL || "";
  let tmp = "";
  let started = false;
  let bin = "";
  let cluster = "";

  if (!dbUrl) {
    tmp = await mkdtemp(join(tmpdir(), "trade-kb-w1b-"));
    bin = process.env.QUOTE_PG_BIN || [
      "/opt/homebrew/opt/postgresql@17/bin",
      "/usr/local/opt/postgresql@17/bin",
      "/usr/lib/postgresql/17/bin",
      "C:/Program Files/PostgreSQL/17/bin",
    ].find(dir => existsSync(join(dir, process.platform === "win32" ? "initdb.exe" : "initdb"))) || "";
    cluster = join(tmp, "db");
    const probe = createServer().listen(0, "127.0.0.1");
    await once(probe, "listening");
    const address = probe.address();
    assert.ok(address && typeof address !== "string");
    await new Promise<void>(resolve => probe.close(() => resolve()));
    execFileSync(join(bin, "initdb"), ["-D", cluster, "-U", "kb", "--locale=C", "--encoding=UTF8", "-A", "trust"]);
    execFileSync(join(bin, "pg_ctl"), ["-D", cluster, "-l", join(tmp, "pg.log"), "-o", "-h 127.0.0.1 -p " + address.port, "-w", "start"], { stdio: "ignore" });
    started = true;
    dbUrl = "postgresql://kb@127.0.0.1:" + address.port + "/postgres";
  }

  t.after(async () => {
    process.env = env;
    if (started) execFileSync(join(bin, "pg_ctl"), ["-D", cluster, "-m", "immediate", "-w", "stop"], { stdio: "ignore" });
    if (tmp) await rm(tmp, { recursive: true, force: true });
  });

  const wsId = `kb-w1b-${Date.now()}`;
  Object.assign(process.env, {
    DATABASE_URL: dbUrl,
    QUOTE_OPEN_ACCESS: "0",
    QUOTE_WORKSPACE_ID: wsId,
  });

  const { createApi } = await import("../api.ts");
  const { store } = await import("../store.ts");
  const app = await createApi();

  try {
    const base = (await app.listen({ host: "127.0.0.1", port: 0 })) + "/api/";
    const setup = await fetch(base + "setup", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "w1b-admin", phone: "13800001001", password: "local-test-password" }),
    });
    assert.equal(setup.status, 200);
    const adminCookie = setup.headers.get("set-cookie")!.split(";")[0];

    const createMember = await fetch(base + "members", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ name: "w1b-member", phone: "13800001002", password: "local-member-password", role: "member" }),
    });
    assert.equal(createMember.status, 200);
    const memberLogin = await fetch(base + "login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "w1b-member", password: "local-member-password" }),
    });
    assert.equal(memberLogin.status, 200);
    const memberCookie = memberLogin.headers.get("set-cookie")!.split(";")[0];

    const kbReq = async (path: string, method = "GET", data?: unknown, expectedStatus = 200, cookie = adminCookie) => {
      const res = await fetch(base + "kb/" + path, {
        method,
        headers: { cookie, ...(method !== "GET" ? { "content-type": "application/json" } : {}) },
        ...(data !== undefined ? { body: JSON.stringify(data) } : {}),
      });
      const body = await res.json();
      assert.equal(res.status, expectedStatus, `${method} ${path} => ${res.status}: ${JSON.stringify(body).slice(0, 260)}`);
      return body;
    };

    // 1. Real image upload -> assets + asset_previews + composite FK + preview serving
    const pngDataUrl = await makePngDataUrl();
    const gifDataUrl = await makeGifDataUrl();

    const uploadedPng = await kbReq("assets/upload?companyId=factory-a", "POST", {
      filename: "ja-590w-cert.png",
      relativePath: "certs/ja-590w-cert.png",
      dataUrl: pngDataUrl,
      title: "JA 590W TUV 证书",
      useCase: "发客户看认证",
      materialScope: "company",
      tags: ["证书", "590W"],
    });
    assert.equal(uploadedPng.storedBinary, true);
    assert.equal(uploadedPng.asset.sendPolicy, "allow");
    assert.match(uploadedPng.asset.assetHash, /^[a-f0-9]{64}$/);
    assert.equal(uploadedPng.asset.previewUrl, `/api/assets/${uploadedPng.asset.assetHash}/preview`);
    assert.equal(uploadedPng.asset.originalUrl, `/api/assets/${uploadedPng.asset.assetHash}/original`);
    assert.equal(uploadedPng.asset.materialScope, "company");
    assert.deepEqual(uploadedPng.asset.tags, ["证书", "590W"]);

    // Verify DB top-level asset_hash column === data->>'assetHash' and assets + asset_previews exist
    const { rows: dbAssetRows } = await store.pool.query<{ asset_hash: string | null; data_hash: string | null }>(
      "SELECT asset_hash, data->>'assetHash' AS data_hash FROM kb_assets WHERE workspace_id=$1 AND id=$2",
      [wsId, uploadedPng.asset.id],
    );
    assert.equal(dbAssetRows[0].asset_hash, uploadedPng.asset.assetHash);
    assert.equal(dbAssetRows[0].data_hash, uploadedPng.asset.assetHash);

    // Auth-protected serving
    const previewRes = await fetch(base + `assets/${uploadedPng.asset.assetHash}/preview`, { headers: { cookie: adminCookie } });
    assert.equal(previewRes.status, 200);
    assert.equal(previewRes.headers.get("content-type"), "image/png");
    const unauthPreview = await fetch(base + `assets/${uploadedPng.asset.assetHash}/preview`);
    assert.equal(unauthPreview.status, 401);

    // GIF support + auto-classified forbidden filename
    const uploadedGif = await kbReq("assets/upload?companyId=factory-a", "POST", {
      filename: "内部底价_2026.gif",
      dataUrl: gifDataUrl,
    });
    assert.equal(uploadedGif.asset.sendPolicy, "forbidden");
    assert.equal(uploadedGif.asset.previewUrl, undefined);
    const gifOrig = await fetch(base + `assets/${uploadedGif.asset.assetHash}/original`, { headers: { cookie: adminCookie } });
    assert.equal(gifOrig.status, 200);
    assert.equal(gifOrig.headers.get("content-type"), "image/gif");

    // 1-click policy toggle from forbidden -> allow exposes previewUrl
    const toggledAllow = await kbReq(`assets/${uploadedGif.asset.id}?companyId=factory-a`, "PATCH", { sendPolicy: "allow" });
    assert.equal(toggledAllow.asset.sendPolicy, "allow");
    assert.equal(toggledAllow.asset.previewUrl, `/api/assets/${uploadedGif.asset.assetHash}/preview`);

    // Animated multi-frame GIF cache-miss fallback in assets-api buildPreview extracts frame 1 safely
    const animatedGifDataUrl = await makeAnimatedGifDataUrl();
    const uploadedAnimGif = await kbReq("assets/upload?companyId=factory-a", "POST", {
      filename: "factory-tour-demo.gif",
      dataUrl: animatedGifDataUrl,
    });
    assert.equal(uploadedAnimGif.asset.sendPolicy, "allow");
    await store.pool.query(
      "DELETE FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2",
      [wsId, uploadedAnimGif.asset.assetHash],
    );
    const rebuiltPreview = await fetch(base + `assets/${uploadedAnimGif.asset.assetHash}/preview`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(rebuiltPreview.status, 200);
    assert.equal(rebuiltPreview.headers.get("content-type"), "image/png");
    const rebuiltBytes = Buffer.from(await rebuiltPreview.arrayBuffer());
    const rebuiltMeta = await sharp(rebuiltBytes).metadata();
    assert.equal(rebuiltMeta.format, "png");
    assert.equal(rebuiltMeta.width, 12);
    assert.equal(rebuiltMeta.height, 12);
    const rebuiltInfoRes = await fetch(base + `assets/${uploadedAnimGif.asset.assetHash}`, {
      headers: { cookie: adminCookie },
    });
    assert.equal(rebuiltInfoRes.status, 200);
    const rebuiltInfo = await rebuiltInfoRes.json();
    assert.equal(rebuiltInfo.asset.width, 12);
    assert.equal(rebuiltInfo.asset.height, 12);

    // Reject non-image binary (PDF/video) and >14MiB images with ZERO writes to assets
    const beforeCount = Number((await store.pool.query("SELECT count(*) FROM assets WHERE workspace_id=$1", [wsId])).rows[0].count);
    await kbReq("assets/upload?companyId=factory-a", "POST", {
      filename: "brochure.pdf",
      dataUrl: `data:application/pdf;base64,${Buffer.from("%PDF-1.7 test").toString("base64")}`,
    }, 400);
    await kbReq("assets/upload?companyId=factory-a", "POST", {
      filename: "video.mp4",
      dataUrl: `data:video/mp4;base64,${Buffer.from("fake-mp4").toString("base64")}`,
    }, 400);
    await kbReq("assets/upload?companyId=factory-a", "POST", {
      filename: "spoofed.png",
      dataUrl: `data:image/png;base64,${Buffer.from("not-a-png-file").toString("base64")}`,
    }, 400);
    const over14M = Buffer.alloc(14 * 1024 * 1024 + 16, 0x41);
    await kbReq("assets/upload?companyId=factory-a", "POST", {
      filename: "huge.png",
      dataUrl: `data:image/png;base64,${over14M.toString("base64")}`,
    }, 413);
    const afterCount = Number((await store.pool.query("SELECT count(*) FROM assets WHERE workspace_id=$1", [wsId])).rows[0].count);
    assert.equal(afterCount, beforeCount);

    // Verify ON DELETE SET NULL (asset_hash) behaves null-safely
    await store.pool.query("DELETE FROM asset_previews WHERE workspace_id=$1 AND asset_hash=$2", [wsId, uploadedGif.asset.assetHash]);
    await store.pool.query("DELETE FROM assets WHERE workspace_id=$1 AND hash=$2", [wsId, uploadedGif.asset.assetHash]);
    const wsAfterDelete: KbWorkspaceResponse = await kbReq("workspace?companyId=factory-a");
    const gifRow = wsAfterDelete.assets.find(a => a.id === uploadedGif.asset.id);
    assert.ok(gifRow);
    assert.equal(gifRow.assetHash, null);
    assert.equal(gifRow.previewUrl, undefined);

    // 2. RBAC 403 for member on upload, sync-products, and 1-click policy toggle
    await kbReq("assets/upload?companyId=factory-a", "POST", { filename: "x.png", dataUrl: pngDataUrl }, 403, memberCookie);
    await kbReq("sync-products?companyId=factory-a", "POST", { companyId: "factory-a" }, 403, memberCookie);
    await kbReq(`assets/${uploadedPng.asset.id}?companyId=factory-a`, "PATCH", { sendPolicy: "forbidden" }, 403, memberCookie);

    // 3. Idempotent incremental SKU sync: single-company mode
    const prodImgUpload = await fetch(base + "assets", {
      method: "POST",
      headers: { cookie: adminCookie, "content-type": "application/json" },
      body: JSON.stringify({ dataUrl: await makePngDataUrl(24, 24, 15, 118, 110) }),
    });
    assert.equal(prodImgUpload.status, 200);
    const prodImgHash = (await prodImgUpload.json()).asset.id as string;

    const nowIso = new Date().toISOString();
    const seedWorkspaceState = async (companies: unknown[], productLibrary: unknown[]) => {
      await store.pool.query(
        `INSERT INTO workspace_state(workspace_id, revision, data) VALUES($1, 1, $2::jsonb)
         ON CONFLICT(workspace_id) DO UPDATE SET revision = workspace_state.revision + 1, data = excluded.data`,
        [wsId, JSON.stringify({ version: 1, companies, productLibrary, quotes: [], templates: [] })],
      );
    };

    // Pre-insert a manual/Excel quote row that MUST NOT be overwritten
    await kbReq("quotes?companyId=single-co", "POST", {
      productId: "prod-manual",
      brand: "手工品牌",
      model: "MAN-100",
      spec: "手工规格",
      costPrice: 888,
      costCurrency: "CNY",
      formulaMode: "markup",
      sourceRef: "excel-报价表.xlsx#2",
    });

    await seedWorkspaceState(
      [{ id: "single-co", name: "单工厂", disabled: false }],
      [
        {
          id: "prod-1",
          version: 1,
          name: "晶澳双面组件",
          model: "JAM66D45-590",
          unit: "pcs",
          price: "105",
          images: [prodImgHash],
          params: [{ id: "p1", name: "品牌", value: "晶澳" }, { id: "p2", name: "功率", value: "590W" }],
          hsCode: "85414300",
          disabled: false,
          updated: nowIso,
        },
        {
          id: "prod-disabled",
          version: 1,
          name: "停用型号",
          model: "OLD-1",
          unit: "pcs",
          price: "50",
          images: [],
          params: [],
          disabled: true,
          updated: nowIso,
        },
        {
          id: "prod-manual",
          version: 1,
          name: "手工品牌",
          model: "MAN-100",
          unit: "pcs",
          price: "99",
          images: [],
          params: [],
          disabled: false,
          updated: nowIso,
        },
      ],
    );

    const sync1: KbProductSyncResponse = await kbReq("sync-products?companyId=single-co", "POST", { companyId: "single-co" });
    assert.equal(sync1.insertedQuotes, 1);
    assert.equal(sync1.skippedDisabled, 1);
    assert.equal(sync1.skippedManual, 1);
    assert.equal(sync1.syncedAssets, 1);
    assert.equal(sync1.revisionBumped, true);
    const revAfterFirstSync = sync1.company.revision;

    // Repeat sync -> ZERO DB writes & ZERO revision bump!
    const sync2: KbProductSyncResponse = await kbReq("sync-products?companyId=single-co", "POST", { companyId: "single-co" });
    assert.equal(sync2.insertedQuotes, 0);
    assert.equal(sync2.updatedQuotes, 0);
    assert.equal(sync2.unchangedQuotes, 1);
    assert.equal(sync2.syncedAssets, 0);
    assert.equal(sync2.unchangedAssets, 1);
    assert.equal(sync2.revisionBumped, false);
    assert.equal(sync2.company.revision, revAfterFirstSync);

    // Verify manual quote row untouched, and custom pricing on synced row preserved on catalog update
    const wsSingle1: KbWorkspaceResponse = await kbReq("workspace?companyId=single-co");
    const manualRow = wsSingle1.quotes.find(q => q.model === "MAN-100");
    assert.equal(manualRow?.costPrice, 888);
    assert.equal(manualRow?.sourceRef, "excel-报价表.xlsx#2");

    const syncedRow = wsSingle1.quotes.find(q => q.sourceRef === "product_library:prod-1")!;
    assert.ok(syncedRow);
    const syncedAsset = wsSingle1.assets.find(a => a.assetHash === prodImgHash)!;
    assert.ok(syncedAsset);
    assert.equal(syncedAsset.sendPolicy, "allow");
    assert.equal(syncedAsset.previewUrl, `/api/assets/${prodImgHash}/preview`);

    // Admin customizes pricing formula & restriction on synced row
    await kbReq(`quotes/${syncedRow.id}?companyId=single-co`, "PATCH", {
      costPrice: 670,
      costCurrency: "CNY",
      formulaMode: "markup",
      restrictions: "仅限东南亚",
    });

    // Update product spec in productLibrary and re-sync -> spec updates, custom pricing & restriction preserved!
    await seedWorkspaceState(
      [{ id: "single-co", name: "单工厂", disabled: false }],
      [
        {
          id: "prod-1",
          version: 2,
          name: "晶澳双面组件",
          model: "JAM66D45-590",
          unit: "pcs",
          price: "112",
          images: [prodImgHash],
          params: [{ id: "p1", name: "品牌", value: "晶澳" }, { id: "p2", name: "功率", value: "600W" }],
          hsCode: "85414300",
          disabled: false,
          updated: nowIso,
        },
      ],
    );
    const sync3: KbProductSyncResponse = await kbReq("sync-products?companyId=single-co", "POST", { companyId: "single-co" });
    assert.equal(sync3.updatedQuotes, 1);
    assert.equal(sync3.revisionBumped, true);
    const wsSingle2: KbWorkspaceResponse = await kbReq("workspace?companyId=single-co");
    const updatedSyncedRow = wsSingle2.quotes.find(q => q.id === syncedRow.id)!;
    assert.match(updatedSyncedRow.spec, /600W/);
    assert.equal(updatedSyncedRow.costPrice, 670);
    assert.equal(updatedSyncedRow.costCurrency, "CNY");
    assert.equal(updatedSyncedRow.formulaMode, "markup");
    assert.equal(updatedSyncedRow.restrictions, "仅限东南亚");

    // 4. Multi-company workspace anti-leak rule (>=2 active companies)
    await seedWorkspaceState(
      [
        { id: "co-alpha", name: "工厂 A", disabled: false },
        { id: "co-beta", name: "工厂 B", disabled: false },
      ],
      [
        { id: "pa", version: 1, companyId: "co-alpha", name: "Alpha 逆变器", model: "ALP-10K", unit: "台", price: "800", images: [], params: [], disabled: false, updated: nowIso },
        { id: "pb", version: 1, companyId: "co-beta", name: "Beta 电池", model: "BET-5K", unit: "套", price: "1200", images: [], params: [], disabled: false, updated: nowIso },
        { id: "punassigned", version: 1, name: "未分配通用产品", model: "UN-99", unit: "件", price: "50", images: [], params: [], disabled: false, updated: nowIso },
      ],
    );

    const syncAlpha: KbProductSyncResponse = await kbReq("sync-products?companyId=co-alpha", "POST", { companyId: "co-alpha" });
    assert.equal(syncAlpha.isMultiCompany, true);
    assert.equal(syncAlpha.insertedQuotes, 1);
    assert.equal(syncAlpha.skippedUnassigned, 1);
    assert.equal(syncAlpha.skippedOtherCompany, 1);

    const wsAlpha: KbWorkspaceResponse = await kbReq("workspace?companyId=co-alpha");
    assert.deepEqual(wsAlpha.quotes.map(q => q.model), ["ALP-10K"]);

    const syncBeta: KbProductSyncResponse = await kbReq("sync-products?companyId=co-beta", "POST", { companyId: "co-beta" });
    assert.equal(syncBeta.insertedQuotes, 1);
    assert.equal(syncBeta.skippedUnassigned, 1);
    assert.equal(syncBeta.skippedOtherCompany, 1);
    const wsBeta: KbWorkspaceResponse = await kbReq("workspace?companyId=co-beta");
    assert.deepEqual(wsBeta.quotes.map(q => q.model), ["BET-5K"]);

    // 5. 3s Recall Test: filters deprecated/forbidden/rules, redacts secrets, protects quote cost formula
    await kbReq("company?companyId=factory-a", "PATCH", {
      guardConfig: { banTerms: ["绝密渠道价"] },
    });
    await kbReq("entries?companyId=factory-a", "POST", {
      kind: "fact",
      topic: "产品认证",
      title: "JA 590W 质保与认证说明",
      content: "支持 25 年质保。注意内部成本: ¥500，毛利率 12%，银行账号: 6222021001123456789，勿提绝密渠道价。",
      status: "active",
      tags: ["590W"],
    });
    await kbReq("entries?companyId=factory-a", "POST", {
      kind: "fact",
      topic: "产品认证",
      title: "JA 590W 旧版废弃政策",
      content: "旧版 590W 政策已失效",
      status: "deprecated",
    });
    await kbReq("entries?companyId=factory-a", "POST", {
      kind: "rule",
      topic: "风控红线",
      title: "JA 590W 内部红线",
      content: "590W 不得低于内部底价",
      status: "active",
    });
    await kbReq("quotes?companyId=factory-a", "POST", {
      brand: "晶澳",
      model: "JAM66D45",
      spec: "双面 590W",
      category: "组件",
      unit: "pcs",
      costPrice: 670,
      costCurrency: "CNY",
      formulaMode: "markup",
      stockStatus: "in_stock",
    });
    await kbReq("assets?companyId=factory-a", "POST", {
      filename: "590W-internal-cost.pdf",
      relativePath: "禁止外发/590W-internal-cost.pdf",
      sendPolicy: "forbidden",
      cautionNote: "含内部成本",
    });

    const recallAdmin: KbRecallTestResponse = await kbReq("recall-test", "POST", {
      companyId: "factory-a",
      queryText: "JA Solar 590W 证书",
      limit: 5,
    });
    assert.ok(recallAdmin.elapsedMs >= 0);
    assert.equal(recallAdmin.facts.length, 1);
    assert.doesNotMatch(recallAdmin.facts[0].content, /¥500|6222021001123456789|绝密渠道价|12%/);
    assert.match(recallAdmin.facts[0].content, /\[已脱敏\]/);
    assert.ok(recallAdmin.facts.every(f => f.status === "active" && f.kind === "fact"));
    assert.equal(recallAdmin.quotes.length, 1);
    assert.equal(recallAdmin.quotes[0].computedUsd, 101.5);
    assert.equal(recallAdmin.quotes[0].markupRate, null);
    assert.doesNotMatch(recallAdmin.quotes[0].formulaText, /¥670|670/);
    assert.match(recallAdmin.quotes[0].internalFormula ?? "", /670/);
    assert.ok(recallAdmin.assets.some(a => a.id === uploadedPng.asset.id && a.previewUrl));
    assert.ok(recallAdmin.assets.every(a => a.sendPolicy === "allow"));
    assert.ok((recallAdmin.diagnostics?.blockedForbiddenAssets ?? 0) >= 1);
    assert.ok((recallAdmin.diagnostics?.blockedDeprecatedEntries ?? 0) >= 1);
    assert.ok((recallAdmin.diagnostics?.blockedInternalRules ?? 0) >= 1);
    assert.ok((recallAdmin.diagnostics?.redactedFactCount ?? 0) >= 1);

    // Member recall test never gets internalFormula
    const recallMember: KbRecallTestResponse = await kbReq("recall-test", "POST", {
      companyId: "factory-a",
      queryText: "JA Solar 590W",
    }, 200, memberCookie);
    assert.equal(recallMember.quotes.length, 1);
    assert.equal(recallMember.quotes[0].internalFormula, undefined);
    assert.doesNotMatch(recallMember.quotes[0].formulaText, /¥670|670/);
  } finally {
    await app.close();
  }
});
