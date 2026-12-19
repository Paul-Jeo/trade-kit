import assert from "node:assert/strict";
import { PassThrough, Readable } from "node:stream";
import { test } from "node:test";
import { readJson } from "../api-plugin.ts";

test("oversize Content-Length rejects before asking the stream for bytes", async () => {
  const stream = Object.assign(Readable.from(["{}"]), { headers: { "content-length": "9" } });
  await assert.rejects(readJson(stream, 8, "too large"), { status: 413 });
  assert.equal(stream.readableDidRead, false);
});

test("declared and chunked reads share one budget and return bytes on abort or error", async () => {
  const { InFlightBudget } = await import("./budget.ts");
  const budget = new InFlightBudget(5);
  const read = (stream: Readable) => readJson(stream, 8, "too large", { budget });
  const open = Object.assign(new PassThrough(), { headers: { "content-length": "4" } });
  const pending = read(open);
  await assert.rejects(read(Readable.from(["{}"])), {status: 503});
  open.destroy(new Error("disconnected"));
  await assert.rejects(pending, /disconnected/);
  await assert.rejects(read(Readable.from(["123", "456"])), {status: 503});
  await assert.rejects(read(Readable.from(["bad"])), {status: 400});
  assert.equal(await read(Readable.from(["12345"])), 12345);
});

test("gate caps waiters, times out, removes disconnected clients and returns failed slots", async () => {
  const { ConcurrencyGate } = await import("./budget.ts");
  const gate = new ConcurrencyGate(1, 1, 30);
  const release = await gate.acquire();
  const controller = new AbortController();
  const waiting = gate.acquire(controller.signal);
  await assert.rejects(gate.acquire(), { status: 503 });
  controller.abort();
  await assert.rejects(waiting, { name: "AbortError" });
  await assert.rejects(gate.acquire(), { status: 503 });
  const next = gate.acquire();
  release();
  (await next)();
  await assert.rejects(gate.run(async () => { throw new Error("failed"); }), /failed/);
  assert.equal(await gate.run(async () => 1), 1);
});
