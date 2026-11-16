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
import { byteHash, imageId, PREVIEW_VERSION } from "./images.ts";
import { seed } from "../src/domain.ts";
// These tests cover the account login, so they run with open access turned off.
process.env.QUOTE_OPEN_ACCESS = "0";

test("authenticated asset HTTP preserves originals, upgrades legacy images and restores both variants", async () => {
  const tmp = await mkdtemp(join(tmpdir(), "trade-kit-assets-"));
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
    join(tmp, "pg.log"),
    "-o",
    `-h 127.0.0.1 -p ${port}`,
    "-w",
    "start",
  ]);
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
    ]);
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
    assert.deepEqual(
      Buffer.from(
        await (
          await request(`/api/pdf/${legacyPdfId}/quote.pdf`)
        ).arrayBuffer(),
      ),
      legacyPdf,
    );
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
