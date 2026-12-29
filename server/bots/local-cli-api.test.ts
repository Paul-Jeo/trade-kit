import assert from "node:assert/strict";
import {once} from "node:events";
import {createServer} from "node:http";
import {test} from "node:test";
import {createLocalCliApiMiddleware} from "./local-cli-api.ts";
import {LocalCliBridge} from "./local-cli-bridge.ts";

test("member access and a stop without a target are rejected before any local CLI runs", async t => {
  const bridge = new LocalCliBridge({storeFile: "unused", resolveCli: () => null});
  let role: "admin" | "member" = "member";
  const middleware = createLocalCliApiMiddleware({bridge, getUser: () => ({id: "qa", name: "QA", role})});
  const server = createServer((req, res) => middleware(req, res, () => res.end()));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {server.closeAllConnections(); server.close();});
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const base = "http://127.0.0.1:" + address.port + "/api/local-bot-bridge/";
  const post = (path: string, body = {}) => fetch(base + path, {
    method: "POST", headers: {"content-type": "application/json"}, body: JSON.stringify(body),
  });
  assert.equal((await fetch(base + "providers")).status, 403);
  assert.equal((await post("run", {prompt: "hello"})).status, 403);
  role = "admin";
  assert.equal((await post("cancel")).status, 400);
  assert.equal((await post("cancel", {runId: "unknown"})).status, 200);
});
