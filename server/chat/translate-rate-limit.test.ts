import assert from "node:assert/strict";
import { test } from "node:test";
import { ApiError } from "../api-error.ts";
import {
  CHAT_TRANSLATE_LIMITS,
  createChatTranslateRateLimiter,
  resolveChatTranslateBucket,
} from "./translate.ts";

test("resolveChatTranslateBucket isolates history backfill while defaulting omitted priority to live", () => {
  assert.equal(resolveChatTranslateBucket({}), "live");
  assert.equal(resolveChatTranslateBucket({ messageId: "m1" }), "live");
  assert.equal(resolveChatTranslateBucket({ messageId: "m1", trigger: "manual" }), "live");
  assert.equal(resolveChatTranslateBucket({ messageId: "m1", priority: "live" }), "live");
  assert.equal(resolveChatTranslateBucket({ messageId: "m1", trigger: "auto" }), "autoLive");
  assert.equal(resolveChatTranslateBucket({ messageId: "m1", trigger: "auto", priority: "live" }), "autoLive");
  assert.equal(resolveChatTranslateBucket({ messageId: "m1", trigger: "auto", priority: "history" }), "history");
  assert.equal(resolveChatTranslateBucket({ messageId: "m1", priority: "history" }), "history");
  // Forced user re-translation always uses the live interactive bucket.
  assert.equal(resolveChatTranslateBucket({ messageId: "m1", force: true, trigger: "auto", priority: "history" }), "live");
});

test("exhausting history bucket returns 429 for history while live, autoLive, and omitted-priority requests still succeed", () => {
  const check = createChatTranslateRateLimiter();
  const userId = "user-meta-1";

  // Exhaust the dedicated history bucket completely.
  for (let i = 0; i < CHAT_TRANSLATE_LIMITS.history; i++) {
    assert.equal(check(userId, { messageId: "m-" + i, trigger: "auto", priority: "history" }), "history");
  }

  // Next history request overflows with 429 + valid retryAfterSec.
  assert.throws(
    () => check(userId, { messageId: "m-over", trigger: "auto", priority: "history" }),
    (err: unknown) => {
      assert.ok(err instanceof ApiError);
      assert.equal(err.status, 429);
      assert.match(err.message, /历史消息翻译次数过多/);
      const retry = "retryAfterSec" in err ? Number((err as { retryAfterSec?: number }).retryAfterSec) : NaN;
      assert.ok(Number.isInteger(retry) && retry >= 1 && retry <= 60);
      return true;
    },
  );

  // Live incoming auto-translation, explicit live priority, omitted priority, and forced retranslate ALL still succeed!
  assert.equal(check(userId, { messageId: "live-1", trigger: "auto", priority: "live" }), "autoLive");
  assert.equal(check(userId, { messageId: "live-2", trigger: "auto" }), "autoLive");
  assert.equal(check(userId, { messageId: "live-3", priority: "live" }), "live");
  assert.equal(check(userId, { messageId: "live-4" }), "live");
  assert.equal(check(userId, {}), "live");
  assert.equal(check(userId, { messageId: "live-5", force: true, priority: "history" }), "live");

  // Another user's history bucket remains completely independent.
  assert.equal(check("user-meta-2", { messageId: "other-1", priority: "history" }), "history");
});

test("live bucket stays independent from autoLive and history buckets", () => {
  const check = createChatTranslateRateLimiter({ live: 3, autoLive: 2, history: 1 });
  const userId = "user-buckets";

  assert.equal(check(userId, { messageId: "h1", priority: "history" }), "history");
  assert.throws(() => check(userId, { messageId: "h2", priority: "history" }), { status: 429 });

  assert.equal(check(userId, { messageId: "a1", trigger: "auto" }), "autoLive");
  assert.equal(check(userId, { messageId: "a2", trigger: "auto", priority: "live" }), "autoLive");
  assert.throws(() => check(userId, { messageId: "a3", trigger: "auto" }), { status: 429 });

  assert.equal(check(userId, { messageId: "l1" }), "live");
  assert.equal(check(userId, { messageId: "l2", priority: "live" }), "live");
  assert.equal(check(userId, {}), "live");
  assert.throws(() => check(userId, {}), { status: 429 });
});
