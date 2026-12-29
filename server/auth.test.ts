import assert from "node:assert/strict";
import { test } from "node:test";
import { startIsolatedServer } from "./auth.fixture.ts";

test("team registration and login use workspace-scoped phones and preserve existing accounts", async t => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  delete process.env.VELA_STANDALONE;
  delete process.env.QUOTE_STANDALONE;
  delete process.env.QUOTE_ALLOW_REGISTRATION;
  process.env.QUOTE_OPEN_ACCESS = "0";
  const { base, store, close } = await startIsolatedServer();
  t.after(close);
  const post = (path: string, data: unknown, cookie = "") =>
    fetch(base + "/api/" + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie },
      body: JSON.stringify(data),
    });
  const session = async (cookie = "") => (await fetch(base + "/api/session", { headers: { cookie } })).json();
  const admin = { name: "Team", phone: "138-0013-8000", password: "pass1234" };
  const member = { name: "Minh", phone: "+84 901 234 567", password: " 123456 " };

  await t.test("closed, open-access and standalone workspaces do not create registration accounts or sessions", async () => {
    assert.equal((await session()).allowRegistration, undefined);
    assert.equal((await post("register", member)).status, 403);
    process.env.QUOTE_ALLOW_REGISTRATION = "1";
    process.env.QUOTE_OPEN_ACCESS = "1";
    assert.equal((await session()).allowRegistration, undefined);
    assert.equal((await post("register", member)).status, 409);
    process.env.QUOTE_OPEN_ACCESS = "0";
    process.env.VELA_STANDALONE = "1";
    assert.equal((await post("register", member)).status, 409);
    delete process.env.VELA_STANDALONE;
    assert.equal((await post("register", member)).status, 409);
    for (const table of ["members", "sessions"]) assert.equal((await store.pool.query("SELECT 1 FROM " + table)).rowCount, 0);
  });

  assert.equal((await post("setup", {...admin, phone: undefined})).status, 400);
  const setup = await post("setup", admin);
  assert.equal(setup.status, 200);
  const adminCookie = setup.headers.get("set-cookie")!.split(";")[0];
  assert.equal((await session(adminCookie)).user.phone, "13800138000");
  assert.equal((await session()).allowRegistration, true);
  await t.test("self-service never assigns roles or accepts an invalid, missing or conflicting identifier", async () => {
    for (const invalid of [{role: "admin"}, {phone: undefined}, {phone: "12345"}, {password: "1234567"}]) {
      assert.equal((await post("register", {...member, ...invalid})).status, 400);
    }
    assert.equal((await post("register", {...member, phone: "138 0013 8000"})).status, 409);
    assert.equal((await post("register", {...member, name: "13800138000"})).status, 409);
    assert.equal((await post("members", {...member, phone: undefined, role: "member"}, adminCookie)).status, 400);
  });

  // Give the second client an independent rate-limit window on the trusted loopback test server.
  process.env.QUOTE_TRUST_PROXY = "1";
  const other = (path: string, data: unknown) => fetch(base + "/api/" + path, {
    method: "POST", headers: {"Content-Type": "application/json", "X-Real-IP": "192.0.2.2"}, body: JSON.stringify(data),
  });
  const crossSite = await fetch(base + "/api/register", {
    method: "POST", headers: {"Content-Type": "application/json", Origin: "https://untrusted.example"}, body: JSON.stringify(member),
  });
  assert.equal(crossSite.status, 403);
  await t.test("a failed session write rolls back registration and emits no cookie", async () => {
    await store.pool.query("ALTER TABLE sessions ADD CONSTRAINT sessions_check CHECK (false) NOT VALID");
    const failed = await other("register", member);
    assert.equal(failed.status, 503);
    assert.equal(failed.headers.get("set-cookie"), null);
    assert.equal((await store.pool.query("SELECT 1 FROM members")).rowCount, 1);
    await store.pool.query("ALTER TABLE sessions DROP CONSTRAINT sessions_check");
  });
  const results = await Promise.all([other("register", member), other("register", {...member, name: "Lin"})]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const created = results.find(r => r.ok)!;
  const { user } = await created.json();
  const cookie = created.headers.get("set-cookie")!.split(";")[0];
  assert.equal(user.role, "member");
  assert.equal(user.phone, "+84901234567");
  assert.deepEqual((await session(cookie)).user, user);
  assert.equal((await other("register", {...member, name: user.name, phone: "13900139000"})).status, 409);
  assert.equal((await post("members", {...member, role: "admin"}, cookie)).status, 403);
  const list = await (await fetch(base + "/api/members", {headers: {cookie: adminCookie}})).json();
  assert.deepEqual(list.members.map((m: {phone: string}) => m.phone), ["13800138000", "+84901234567"]);
  await t.test("login accepts normalized phones, names and legacy payloads even after registration closes", async () => {
    delete process.env.QUOTE_ALLOW_REGISTRATION;
    for (const id of [{name: user.name}, {identifier: user.name}, {phone: user.phone}, {identifier: "+84-901 234 567"}]) {
      const result = await other("login", {...id, password: member.password});
      assert.equal(result.status, 200);
      assert.equal((await result.json()).user.id, user.id);
    }
    assert.equal((await other("login", {identifier: user.name, password: "wrongpwd"})).status, 401);
    assert.equal((await other("login", {identifier: user.name, password: "1234567"})).status, 400);
    assert.equal((await other("login", member)).status, 400);
    assert.equal((await other("login", {name: user.name, role: "admin", password: member.password})).status, 400);
  });
});
