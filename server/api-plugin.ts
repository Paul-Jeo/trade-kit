import type { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import type { Connect, Plugin } from "vite";
import { ApiError } from "./api-error.ts";
import type { InFlightBudget } from "./http/budget.ts";

export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// Vite, preview and Fastify each get their own middleware instance.
export function defineApi(name: string, middleware: () => Connect.NextHandleFunction) {
  function register(server: { middlewares: Connect.Server }) {
    server.middlewares.use(middleware());
  }
  const plugin = (): Plugin => ({ name, configureServer: register, configurePreviewServer: register });
  return Object.assign(plugin, { middleware });
}

export function jsonReply(res: ServerResponse, cacheControl = "no-store") {
  return (status: number, data: unknown) => {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", cacheControl);
    res.end(JSON.stringify(data));
  };
}

export async function readJson(stream: Readable & {headers?: {"content-length"?: string}}, limit: number, tooLarge: string,
  options: { empty?: boolean; invalid?: string; budget?: InFlightBudget } = {}) {
  const declared = Number(stream.headers?.["content-length"] ?? 0);
  if (declared > limit) throw new ApiError(413, tooLarge);
  const lease = options.budget?.lease();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    if (declared > 0) lease?.reserve(declared);
    // Keep the socket open for an error response if a chunk exceeds either limit.
    for await (const chunk of stream.iterator({destroyOnReturn: false})) {
      size += Buffer.byteLength(chunk);
      if (size > limit) throw new ApiError(413, tooLarge);
      lease?.reserve(size);
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    if (!size && options.empty) return {};
    try {
      return JSON.parse(Buffer.concat(chunks, size).toString("utf8"));
    } catch {
      throw new ApiError(400, options.invalid ?? "JSON 格式错误");
    }
  } finally {
    lease?.release();
  }
}

export function readSubmission(req: Connect.IncomingMessage, limit: number) {
  return readJson(req, limit, "提交的内容太多了，请精简后再试", {
    empty: true, invalid: "提交的数据格式不对，请刷新页面后再试",
  });
}
