import type { IncomingMessage } from "node:http";
import { ApiError } from "../api-error.ts";

export function checkOrigin(req: IncomingMessage, mismatch: string, invalid = "请求来源无效") {
  if (!req.headers.origin) return;
  let host;
  try {
    host = new URL(req.headers.origin).host;
  } catch {
    throw new ApiError(403, invalid);
  }
  if (host !== req.headers.host) throw new ApiError(403, mismatch);
}

export function checkWrite(req: IncomingMessage, mismatch = "请求来源无效", media = "请使用 JSON 数据") {
  checkOrigin(req, mismatch);
  if (!/^application\/json(?:;|$)/.test(req.headers["content-type"] ?? "")) throw new ApiError(415, media);
}

export function checkBinaryWrite(req: IncomingMessage, mismatch = "请求来源无效", media = "请使用二进制文件流") {
  checkOrigin(req, mismatch);
  if (!/^application\/octet-stream(?:;|$)/.test(req.headers["content-type"] ?? "")) throw new ApiError(415, media);
}

export function perMinute(max: number, message: string) {
  const attempts = new Map<string, { count: number; until: number }>();
  return (key: string) => {
    const now = Date.now();
    for (const [k, v] of attempts) if (v.until < now) attempts.delete(k);
    const window = attempts.get(key) ?? { count: 0, until: now + 60000 };
    if (++window.count > max) throw new ApiError(429, message);
    attempts.set(key, window);
  };
}
