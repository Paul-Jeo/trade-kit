import type { Readable } from "node:stream";
import type { ServerResponse } from "node:http";
import type { Connect, Plugin } from "vite";
import { ApiError } from "./api-error.ts";

// Vite, preview and Fastify each get their own middleware instance.
export function defineApi(name: string, middleware: () => Connect.NextHandleFunction) {
  function register(server: { middlewares: Connect.Server }) {
    server.middlewares.use(middleware());
  }
  const plugin = (): Plugin => ({ name, configureServer: register, configurePreviewServer: register });
  return Object.assign(plugin, { middleware });
}

export function jsonReply(res: ServerResponse) {
  return (status: number, data: unknown) => {
    res.statusCode = status;
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.end(JSON.stringify(data));
  };
}

export async function readJson(stream: Readable, limit: number, tooLarge: string,
  options: { empty?: boolean; invalid?: string } = {}) {
  const chunks: Buffer[] = [];
  let size = 0;
  // Leave the connection open to send a 413 when a chunk exceeds the limit.
  for await (const chunk of stream.iterator({destroyOnReturn: false})) {
    size += Buffer.byteLength(chunk);
    if (size > limit) throw new ApiError(413, tooLarge);
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  if (!size && options.empty) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ApiError(400, options.invalid ?? "JSON 格式错误");
  }
}

export function readSubmission(req: Connect.IncomingMessage, limit: number) {
  return readJson(req, limit, "提交的内容太多了，请精简后再试", {
    empty: true, invalid: "提交的数据格式不对，请刷新页面后再试",
  });
}
