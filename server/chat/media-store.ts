import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, open, rename, rm, type FileHandle } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { sanitizeDownloadFilename } from "../../src/chat-types.ts";
import { ApiError } from "../api-error.ts";

const mediaRoot = () => process.env.QUOTE_CHAT_MEDIA_ROOT || resolve(".local/chat-media");
export const maxMediaBytes = 50 * 1024 * 1024;
const maxUploads = 4;
const maxInFlightBytes = 120 * 1024 * 1024;
let uploads = 0;
let inFlightBytes = 0;
const busy = () => new ApiError(429, "正在上传的附件过多，请稍后重试");

export function mediaHash(value: unknown): string {
  if (typeof value !== "string" || !/^[a-f0-9]{64}$/.test(value)) throw new ApiError(400, "文件哈希无效");
  return value;
}

export function mediaPath(hash: string) {
  const sha = mediaHash(hash);
  return join(mediaRoot(), sha.slice(0, 2), sha);
}

const binary = "application/octet-stream";
const inlineTypes = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const office = "application/vnd.openxmlformats-officedocument.";
const attachments = new Set([binary, "application/pdf", "audio/mpeg", "audio/ogg", "video/mp4", "audio/wav",
  "application/zip", office + "wordprocessingml.document", office + "spreadsheetml.sheet", office + "presentationml.presentation"]);

function detect(bytes: Buffer) {
  const head = bytes.subarray(0, 12).toString("latin1");
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (head.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (head.startsWith("GIF87a") || head.startsWith("GIF89a")) return "image/gif";
  const riff = head.startsWith("RIFF");
  if (riff && head.slice(8) === "WEBP") return "image/webp";
  if (riff && head.slice(8) === "WAVE") return "audio/wav";
  if (head.startsWith("%PDF-")) return "application/pdf";
  if (head.startsWith("ID3") || (bytes[0] === 255 && (bytes[1] & 0xe6) === 0xe2)) return "audio/mpeg";
  if (head.startsWith("OggS")) return "audio/ogg";
  if (head.slice(4, 8) === "ftyp") return "video/mp4";
  if (head.startsWith("PK\x03\x04")) {
    if (bytes.includes("[Content_Types].xml")) {
      if (bytes.includes("word/document.xml")) return office + "wordprocessingml.document";
      if (bytes.includes("xl/workbook.xml")) return office + "spreadsheetml.sheet";
      if (bytes.includes("ppt/presentation.xml")) return office + "presentationml.presentation";
    }
    return "application/zip";
  }
  return binary;
}

export function sniffMime(headerBytes: Buffer) {
  const mime = detect(headerBytes);
  return { mime, inlineSafe: inlineTypes.has(mime) };
}

// ZIP and OOXML share a signature. Inspect bounded central directory bytes without inflating the archive.
async function inspect(file: FileHandle, header: Buffer, size: number) {
  if (header.toString("latin1", 0, 4) !== "PK\x03\x04") return sniffMime(header);
  const tail = Buffer.alloc(Math.min(size, 65536));
  await file.read(tail, 0, tail.length, size - tail.length);
  return sniffMime(Buffer.concat([header, tail]));
}

export async function openMedia(hash: string) {
  const file = await open(mediaPath(hash), "r").catch(err => {
    if (err.code === "ENOENT") throw new ApiError(404, "找不到附件");
    throw err;
  });
  try {
    const { size } = await file.stat();
    const header = Buffer.alloc(Math.min(size, 32));
    await file.read(header, 0, header.length, 0);
    return { file, sizeBytes: size, sha256: hash, ...await inspect(file, header, size) };
  } catch (error) {
    await file.close();
    throw error;
  }
}

async function matchesFile(target: string, expectedSha256: string, size: number) {
  if (!existsSync(target)) return false;
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of createReadStream(target)) {
    bytes += chunk.length;
    if (bytes > size) return false;
    hash.update(chunk);
  }
  return bytes === size && hash.digest("hex") === expectedSha256;
}

export async function writeMediaStream(stream: Readable, {
  maxBytes = maxMediaBytes, expectedSha256,
}: { maxBytes?: number; expectedSha256: string }) {
  const target = mediaPath(expectedSha256);
  if (uploads >= maxUploads) throw busy();
  const tmp = join(mediaRoot(), randomUUID() + ".tmp");
  const hash = createHash("sha256");
  const header = Buffer.alloc(32);
  let sizeBytes = 0;
  uploads++;
  try {
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    const file = await open(tmp, "wx+", 0o600);
    let detected;
    try {
      for await (const chunk of stream.iterator({ destroyOnReturn: false })) {
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (sizeBytes + bytes.length > Math.min(maxMediaBytes, maxBytes)) throw new ApiError(413, "文件超过 50MB 限制");
        if (inFlightBytes + bytes.length > maxInFlightBytes) throw busy();
        if (sizeBytes < header.length) bytes.copy(header, sizeBytes);
        inFlightBytes += bytes.length;
        sizeBytes += bytes.length;
        hash.update(bytes);
        await file.writeFile(bytes);
      }
      await file.sync();
      detected = await inspect(file, header.subarray(0, sizeBytes), sizeBytes);
    } finally {
      await file.close();
    }
    const sha256 = hash.digest("hex");
    if (sha256 !== expectedSha256) throw new ApiError(400, "文件校验未通过，请重试");
    if (!await matchesFile(target, sha256, sizeBytes)) await rename(tmp, target);
    return { sha256, sizeBytes, ...detected };
  } finally {
    uploads--;
    inFlightBytes -= sizeBytes;
    await rm(tmp, { force: true });
  }
}

export function mediaResponseHeaders(detectedMime: string, inlineSafe: boolean, filename: string) {
  const image = inlineTypes.has(detectedMime);
  const name = sanitizeDownloadFilename(filename);
  const ascii = name.replace(/[^\x20-\x7e]/g, "_");
  const encoded = encodeURIComponent(name).replace(/['()*]/g, c => "%" + c.charCodeAt(0).toString(16).toUpperCase());
  return {
    "Content-Type": image || attachments.has(detectedMime) ? detectedMime : binary,
    "Content-Disposition": inlineSafe && image
      ? 'inline; filename="' + ascii + '"'
      : 'attachment; filename="' + ascii + "\"; filename*=UTF-8''" + encoded,
    "X-Content-Type-Options": "nosniff",
    "Content-Security-Policy": "default-src 'none'; sandbox",
    "Cache-Control": "private, no-store",
  };
}
