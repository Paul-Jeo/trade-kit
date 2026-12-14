import assert from "node:assert/strict";
import { IncomingMessage } from "node:http";
import { Socket } from "node:net";
import { test } from "node:test";
import * as auth from "../auth.ts";
import { checkOrigin, checkWrite, perMinute } from "./guards.ts";

test("auth exposes the shared guards and write checks reject invalid origins before checking media", () => {
  assert.equal(auth.checkOrigin, checkOrigin);
  assert.equal(auth.checkWrite, checkWrite);
  assert.equal(auth.perMinute, perMinute);
  const req = new IncomingMessage(new Socket());
  req.headers.host = "example.test:8080";
  checkOrigin(req, "mismatch");
  req.headers.origin = "null";
  assert.throws(() => checkOrigin(req, "mismatch", "invalid"), { status: 403, message: "invalid" });
  req.headers.origin = "https://example.test";
  assert.throws(() => checkWrite(req, "mismatch", "media"), { status: 403, message: "mismatch" });
  req.headers.origin = "https://example.test:8080";
  assert.throws(() => checkWrite(req, "mismatch", "media"), { status: 415, message: "media" });
  req.headers["content-type"] = "application/json; charset=utf-8";
  checkWrite(req);
});

test("rate limits are per key and per guard and expire after the last millisecond of the window", t => {
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const check = perMinute(2, "slow down");
  check("a");
  check("a");
  const limited = { status: 429, message: "slow down" };
  assert.throws(() => check("a"), limited);
  check("b");
  perMinute(2, "independent")("a");
  now += 60_000;
  assert.throws(() => check("a"), limited);
  now++;
  check("a");
});
