import { execFile } from "node:child_process";
import type { IncomingMessage, ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import { botFileFormat, BOT_FILE_TOO_LARGE, MAX_BOT_FILE_BYTES } from "../../src/bot-attachments.ts";
import type { BotChatAttachmentInput } from "../../src/bot-desktop-bridge.ts";
import { ApiError } from "../api-error.ts";
import { bodyBudget, ConcurrencyGate, requestAbort } from "../http/budget.ts";
import { templatePython } from "../templates/engine.ts";

const gate = new ConcurrencyGate(1, 4, 30_000);
const script = fileURLToPath(new URL("../crm/extraction/bot_attachment.py", import.meta.url));

function convert(bytes: Buffer, ext: string, signal: AbortSignal) {
  const { PATH, SystemRoot, TEMP, TMP } = process.env;
  return new Promise<Partial<BotChatAttachmentInput> & {error?: string}>((resolve, reject) => {
    const unavailable = new ApiError(422, "附件无法解析，请检查文件或缩小后重试");
    const child = execFile(templatePython, ["-X", "utf8", "-I", "-B", script, ext], {
      signal, timeout: 30_000, windowsHide: true, maxBuffer: 18 * 1024 * 1024,
      env: { PATH, SystemRoot, TEMP, TMP, OPENBLAS_NUM_THREADS: "1" },
    }, (error, stdout) => {
      if (error) return reject(unavailable);
      try { resolve(JSON.parse(stdout)); } catch { reject(unavailable); }
    });
    child.stdin?.on("error", () => child.kill()).end(bytes);
  });
}

function fileInfo(req: IncomingMessage) {
  try {
    const name = decodeURIComponent(String(req.headers["x-file-name"] ?? ""));
    if (!name.trim() || name.length > 255 || /[\\/\0\r\n:]/.test(name)) throw new URIError();
    return { name, ...botFileFormat(name, String(req.headers["x-file-type"] ?? "")) };
  } catch (error) {
    throw new ApiError(400, error instanceof Error && !(error instanceof URIError) ? error.message : "请检查附件文件名");
  }
}

export async function parseBotAttachment(req: IncomingMessage, res: ServerResponse) {
  const declared = Number(req.headers["content-length"] ?? 0);
  if (declared > MAX_BOT_FILE_BYTES) throw new ApiError(413, BOT_FILE_TOO_LARGE);
  const { name, ext, mimeType } = fileInfo(req);
  const abort = requestAbort(req, res);
  try {
    return await gate.run(async () => {
      const lease = bodyBudget.lease();
      try {
        const capacity = declared || MAX_BOT_FILE_BYTES;
        lease.reserve(capacity);
        const bytes = Buffer.alloc(capacity);
        let size = 0;
        for await (const chunk of req.iterator({destroyOnReturn: false})) {
          if (size + chunk.length > capacity) throw new ApiError(413, BOT_FILE_TOO_LARGE);
          size += chunk.copy(bytes, size);
        }
        if (!size) throw new ApiError(400, "文件为空，请重新选择");
        const result = await convert(bytes.subarray(0, size), ext, abort.signal);
        if (result.error) throw new ApiError(422, result.error);
        return { size, mimeType, ...result, name };
      } finally {
        lease.release();
      }
    }, abort.signal);
  } finally {
    abort.dispose();
  }
}
