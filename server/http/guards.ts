import type { IncomingMessage } from "node:http";
import { ApiError } from "../api-error.ts";

const loopback = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);

export function isLoopback(req: IncomingMessage) {
  return loopback.has(req.socket?.remoteAddress ?? "");
}

export function requestUrl(req: IncomingMessage) {
  const raw = req.url || "/";
  if (raw.includes("%00")) throw new ApiError(400, "请求地址无效");
  try {
    const url = new URL(raw, "http://localhost");
    decodeURI(url.pathname + url.search);
    return url;
  } catch {
    throw new ApiError(400, "请求地址无效");
  }
}

export function checkOrigin(req: IncomingMessage, mismatch: string, invalid = "请求来源无效") {
  if (req.headers["sec-fetch-site"] === "cross-site") throw new ApiError(403, mismatch);
  const { origin, host } = req.headers;
  if (origin === undefined) return;
  let source, expected;
  try {
    source = new URL(origin);
    if (process.env.QUOTE_PUBLIC_ORIGIN) expected = new URL(process.env.QUOTE_PUBLIC_ORIGIN).origin;
  } catch {
    throw new ApiError(403, invalid);
  }
  if (!/^https?:\/\/[^/?#@\\\s]+$/i.test(origin)) throw new ApiError(403, invalid);
  if (source.host !== host?.toLowerCase() || (expected && source.origin !== expected)) throw new ApiError(403, mismatch);
  const forwarded = req.headers["x-forwarded-proto"];
  const secure = (req.socket && "encrypted" in req.socket && req.socket.encrypted) || process.env.QUOTE_SECURE_COOKIE === "1";
  if (secure && source.protocol !== "https:") throw new ApiError(403, mismatch);
  if (process.env.QUOTE_TRUST_PROXY === "1") {
    if (isLoopback(req) && (forwarded === "http" || forwarded === "https")) {
      if (source.protocol !== forwarded + ":") throw new ApiError(403, mismatch);
    } else if (!secure && !expected && source.protocol !== "http:") throw new ApiError(403, mismatch);
  }
}

export function checkWrite(req: IncomingMessage, mismatch = "请求来源无效", media = "请使用 JSON 数据") {
  checkOrigin(req, mismatch);
  if (!/^application\/json(?:;|$)/.test(req.headers["content-type"] ?? "")) throw new ApiError(415, media);
}

export function checkBinaryWrite(req: IncomingMessage, mismatch = "请求来源无效", media = "请使用二进制文件流") {
  checkOrigin(req, mismatch);
  if (!/^application\/octet-stream(?:;|$)/.test(req.headers["content-type"] ?? "")) throw new ApiError(415, media);
}

export function perMinute(max: number, message: string, maxKeys = 10000) {
  if (!Number.isSafeInteger(maxKeys) || maxKeys < 1) throw new RangeError("无效的限流容量");
  const attempts = new Map<string, { count: number; until: number }>();
  return (key: string) => {
    const now = Date.now();
    // Fixed windows expire in insertion order. Bound cleanup work on the first request after a lull.
    let scanned = 0;
    for (const [k, v] of attempts) {
      if (v.until >= now || ++scanned > 16) break;
      attempts.delete(k);
    }
    if ((attempts.get(key)?.until ?? now) < now) attempts.delete(key);
    const window = attempts.get(key) ?? { count: 0, until: now + 60000 };
    if (++window.count > max) throw Object.assign(new ApiError(429, message), {
      retryAfterSec: Math.max(1, Math.ceil((window.until - now) / 1000)),
    });
    if (window.count === 1 && attempts.size >= maxKeys) attempts.delete(attempts.keys().next().value!);
    attempts.set(key, window);
  };
}
