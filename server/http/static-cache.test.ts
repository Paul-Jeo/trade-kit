import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createApi } from "../api.ts";
import { store } from "../store.ts";

test("session cleanup retries, never overlaps and drains before closing the pool", async t => {
  const intervals = t.mock.method(globalThis, "setInterval");
  const cleared = t.mock.method(globalThis, "clearInterval");
  const close = t.mock.method(store, "close", async () => {});
  let resume!: () => void;
  const held = new Promise<void>(resolve => { resume = resolve; });
  const release = t.mock.fn();
  let attempts = 0;
  t.mock.method(store.pool, "connect", async () => {
    if (++attempts === 1) throw new Error("transient");
    await held;
    return { query: async () => ({ rows: [{ acquired: false }] }), release };
  });
  const app = await createApi();
  await app.ready();
  const call = intervals.mock.calls.find(c => c.arguments[1] === 15 * 60_000);
  assert.ok(call?.result);
  assert.equal(call.result.hasRef(), false);
  const tick = call.arguments[0];
  assert.equal(attempts, 0);
  tick();
  await new Promise(resolve => setImmediate(resolve));
  tick();
  tick();
  const closing = app.close();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(attempts, 2);
    assert.ok(cleared.mock.calls.some(c => c.arguments[0] === call.result));
    assert.equal(close.mock.callCount(), 0);
  } finally {
    resume();
    await closing;
  }
  assert.equal(release.mock.callCount(), 1);
  assert.equal(close.mock.callCount(), 1);
});

test("production HTTP caching uses the built Vite files and revalidates HTML", async t => {
  const html = await readFile("dist/index.html", "utf8");
  process.env.QUOTE_OPEN_ACCESS = "1";
  t.mock.method(store, "migrate", async () => {});
  const app = await createApi();
  t.after(() => app.close());
  const base = await app.listen({ host: "127.0.0.1", port: 0 });
  const headers = { Accept: "text/html" };

  await t.test("only fingerprinted JS and CSS get immutable responses", async () => {
    const files = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.(?:js|css))"/g)].map(m => m[1]);
    for (const ext of [".js", ".css"]) {
      const file = files.find(path => path.endsWith(ext));
      assert.ok(file, `missing built ${ext} in dist/index.html`);
      for (const method of ["GET", "HEAD"]) {
        for (const query of ["", "?v=1"]) {
          const response: Response = await fetch(base + file + query, { method });
          assert.equal(response.status, 200);
          assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable");
          assert.equal((await response.arrayBuffer()).byteLength === 0, method === "HEAD");
        }
      }
    }
  });

  for (const path of ["/", "/index.html", "/quotes/integration/edit", "/templates/dongming.png"]) {
    await t.test(`${path} revalidates on every request`, async () => {
      const response = await fetch(base + path, { headers });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-cache");
      const etag = response.headers.get("etag");
      assert.ok(etag);
      assert.ok(response.headers.has("last-modified"));
      if (path.startsWith("/quotes/")) assert.equal(response.headers.get("vary"), "Accept");
      if (path.endsWith(".png")) {
        assert.equal(response.headers.get("content-type"), "image/png");
        assert.ok((await response.arrayBuffer()).byteLength);
      } else assert.equal(await response.text(), html);
      for (let i = 0; i < 2; i++) {
        const same: Response = await fetch(base + path, {
          headers: { ...headers, "If-None-Match": etag, "Cache-Control": "max-age=0" },
        });
        assert.equal(same.status, 304);
        assert.equal(same.headers.get("cache-control"), "no-cache");
        assert.equal(same.headers.get("etag"), etag);
        if (path.startsWith("/quotes/")) assert.equal(same.headers.get("vary"), "Accept");
        assert.equal(await same.text(), "");
      }
    });
  }

  await t.test("share links never cache or forward the token", async () => {
    const share = await fetch(base + "/share/" + "a".repeat(48) + "?via=test", { headers });
    assert.equal(share.status, 200);
    assert.equal(share.headers.get("cache-control"), "no-store");
    assert.equal(share.headers.get("referrer-policy"), "no-referrer");
    assert.equal(await share.text(), html);
  });

  await t.test("API and missing resources never receive an HTML fallback", async () => {
    for (const path of ["/api", "/api/nonexistent", "/assets/missing-12345678.js", "/assets/missing", "/missing.png"]) {
      const missing = await fetch(base + path, { headers });
      assert.equal(missing.status, 404, path);
      assert.equal(missing.headers.get("cache-control"), "no-store", path);
      assert.doesNotMatch(await missing.text(), /<html/i);
    }
    const nonHtml = await fetch(base + "/quotes/integration/edit");
    assert.equal(nonHtml.status, 404);
    assert.equal(nonHtml.headers.get("cache-control"), "no-store");
    const session = await fetch(base + "/api/session");
    assert.equal(session.status, 200);
    assert.equal(session.headers.get("cache-control"), "private, no-store");
  });
});
