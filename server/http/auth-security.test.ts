import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer, IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { test } from "node:test";
import { authMiddleware, openUser } from "../auth.ts";
import { store, workspaceId } from "../store.ts";
import { checkOrigin, perMinute } from "./guards.ts";

test("origin binds the public URL, trusted proxy or secure transport to the request host", t => {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  delete process.env.QUOTE_TRUST_PROXY;
  delete process.env.QUOTE_PUBLIC_ORIGIN;
  delete process.env.QUOTE_SECURE_COOKIE;
  const req = new IncomingMessage(new Socket());
  req.headers.host = "example.test:8080";
  const http = "http://" + req.headers.host;
  const https = "https://" + req.headers.host;
  const check = (origin?: string) => {
    req.headers.origin = origin;
    checkOrigin(req, "来源不匹配");
  };
  const reject = (origin?: string) => assert.throws(() => check(origin), { status: 403 });
  check();
  check(http);
  check(https);
  for (const origin of ["null", "", "https://[", "ftp://example.test:8080", "http://example.test",
    "http://another.test:8080", https + "/path", "https://user@example.test:8080"]) reject(origin);
  req.headers["sec-fetch-site"] = "cross-site";
  reject();
  reject(http);
  delete req.headers["sec-fetch-site"];
  process.env.QUOTE_PUBLIC_ORIGIN = https;
  reject(http);
  check(https);
  delete process.env.QUOTE_PUBLIC_ORIGIN;
  req.headers["x-forwarded-proto"] = "https";
  let remote = "127.0.0.1";
  Object.defineProperty(req.socket, "remoteAddress", { get: () => remote });
  check(http);
  process.env.QUOTE_TRUST_PROXY = "1";
  reject(http);
  check(https);
  req.headers["x-forwarded-proto"] = "http";
  reject(https);
  remote = "192.0.2.1";
  req.headers["x-forwarded-proto"] = "https";
  check(http);
  reject(https);
  delete process.env.QUOTE_TRUST_PROXY;
  process.env.QUOTE_SECURE_COOKIE = "1";
  reject(http);
  delete process.env.QUOTE_SECURE_COOKIE;
  Object.defineProperty(req.socket, "encrypted", { value: true });
  reject(http);
  check(https);
});

test("rate limit evicts the oldest window only when a new key exceeds capacity", () => {
  const check = perMinute(1, "slow down", 2);
  check("a");
  check("b");
  assert.throws(() => check("a"), { status: 429 });
  check("c");
  assert.throws(() => check("b"), { status: 429 });
  check("a");
  assert.throws(() => check("c"), { status: 429 });
});

test("only signed-in and open sessions expose the workspace, and only anonymous sessions probe members", async t => {
  const env = { ...process.env };
  t.after(() => { process.env = env; });
  t.mock.method(store, "migrate", async () => {});
  const user = { id: "member", name: "Alice", role: "member" };
  const queries: string[] = [];
  t.mock.method(store.pool, "query", async (sql: string) => {
    queries.push(sql);
    return { rows: [sql.includes("FROM sessions") ? user : { configured: true }] };
  });
  const auth = authMiddleware();
  const server = createServer((req, res) => auth(req, res, () => res.writeHead(404).end()));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.close(); });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port;
  const session = async (cookie = "") => (await fetch(base + "/api/session", { headers: { cookie } })).json();
  process.env.QUOTE_OPEN_ACCESS = "1";
  assert.deepEqual(await session(), { configured: true, user: openUser, openAccess: true, workspaceId });
  process.env.QUOTE_OPEN_ACCESS = "0";
  assert.deepEqual(await session(), { configured: true, user: null });
  assert.deepEqual(await session("trade_kit_session=" + "a".repeat(64)), { configured: true, user, workspaceId });
  assert.equal(queries.length, 2);
  assert.match(queries[0], /SELECT EXISTS/);
  assert.match(queries[1], /FROM sessions/);
  for (const path of ["//[", "/api/chat/%zz", "/api/orders/%E0%A4/share"]) {
    assert.equal((await fetch(base + path)).status, 400, path);
  }
});
