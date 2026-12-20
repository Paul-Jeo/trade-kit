import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import type { PoolClient } from "pg";
import type { CrmDocument } from "../../../src/shared/crm-client.ts";
import { ApiError } from "../../api-error.ts";
import type { User } from "../../auth.ts";
import { openMedia } from "../../chat/media-store.ts";
import { ConcurrencyGate } from "../../http/budget.ts";
import { store, workspaceId } from "../../store.ts";
import { templatePython } from "../../templates/engine.ts";

const parserGate = new ConcurrencyGate(1, 8, 60_000);
export const parserVersion = "crm-doc-v2";
const maxBytes = 10 * 1024 * 1024;
const unavailableReason = "解析器暂不可用，请手工记录";
const script = fileURLToPath(new URL("./parse_doc.py", import.meta.url));
type ParseResult = Pick<CrmDocument, "metadata" | "uncoveredReason" | "status"> & { excerpt: string };
export type Media = CrmDocument & { sha256: string };
type Db = Pick<PoolClient, "query">;

export function scope(user: User, customerId: string, threadId?: string) {
  return [workspaceId, user.role === "admin" ? null : user.id, customerId, threadId ?? null];
}

export const accessible = `a.workspace_id=$1 AND a.status='active' AND ($2::uuid IS NULL OR a.member_id=$2)
  AND t.customer_id=$3 AND NOT t.is_group AND ($4::uuid IS NULL OR t.id=$4)`;

const mediaFrom = `FROM wa_accounts a JOIN chat_threads t ON t.workspace_id=a.workspace_id AND t.wa_account_id=a.id
  JOIN chat_messages m ON m.workspace_id=a.workspace_id AND m.wa_account_id=a.id AND m.thread_id=t.id
  JOIN chat_media d ON d.workspace_id=a.workspace_id AND d.wa_account_id=a.id AND d.message_id=m.id`;
const validParent = `m.msg_type NOT IN ('automated_greeting_message','broadcast') AND t.peer_jid NOT LIKE '%@broadcast'
  AND COALESCE(m.raw_meta->>'broadcast','false')<>'true' AND (m.direction='in' OR m.ack IS NULL OR m.ack>0)`;
const available = `${accessible} AND d.status='uploaded' AND m.deleted_at IS NULL`;

export async function documents(db: Db, args: ReturnType<typeof scope>, limit?: number, lock = false, local = false) {
  const result = await db.query<Media>(`SELECT d.id AS "mediaId",d.message_id AS "messageId",t.id AS "threadId",
    a.id AS "accountId",d.filename,d.sha256,d.detected_mime AS "detectedMime",d.size_bytes::float8 AS "sizeBytes",
    COALESCE(p.status,'unparsed') AS status,COALESCE(p.metadata,'{}') AS metadata,
    CASE WHEN p.status IS NULL THEN '尚未解析' ELSE p.uncovered_reason END AS "uncoveredReason"
    ${mediaFrom} LEFT JOIN crm_document_parse_cache p ON p.workspace_id=a.workspace_id AND p.account_id=a.id
      AND p.sha256=d.sha256 AND p.parser_version=$5
    WHERE ${available} ${local ? "AND " + validParent : ""} ORDER BY d.created_at DESC,d.id DESC LIMIT $6 ${lock ? "FOR SHARE OF d,m" : ""}`,
    [...args, parserVersion, limit ?? null]);
  return result.rows;
}

function fallback(status: ParseResult["status"], uncoveredReason: string): ParseResult {
  return { status, uncoveredReason, excerpt: "", metadata: {} };
}

function runParser(bytes: Buffer, mime: string): Promise<ParseResult> {
  const { PATH, SystemRoot, TEMP, TMP } = process.env;
  return new Promise(resolve => {
    const unavailable = fallback("metadata_only", unavailableReason);
    const child = execFile(templatePython, ["-X", "utf8", "-I", "-B", script, mime], {
      env: { PATH, SystemRoot, TEMP, TMP, PYTHONUTF8: "1" }, timeout: 15_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true,
    }, (error, stdout) => {
      if (error) return resolve(unavailable);
      try { resolve(JSON.parse(stdout)); } catch { resolve(unavailable); }
    });
    child.stdin?.on("error", () => child.kill()).end(bytes);
  });
}

async function verifiedBytes(media: Media) {
  const { file, sizeBytes, mime } = await openMedia(media.sha256);
  try {
    if (sizeBytes !== media.sizeBytes || sizeBytes > maxBytes) return;
    const bytes = Buffer.alloc(sizeBytes + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    const data = bytes.subarray(0, offset);
    if (offset === sizeBytes && createHash("sha256").update(data).digest("hex") === media.sha256)
      return { data, mime };
  } finally {
    await file.close();
  }
}

export async function parseDocument(user: User, customerId: string, media: Media, local = false): Promise<ParseResult> {
  return parserGate.run(() => parseOne(user, customerId, media, local));
}

async function parseOne(user: User, customerId: string, media: Media, local: boolean): Promise<ParseResult> {
  const allowed = await store.pool.query(`SELECT 1 ${mediaFrom} WHERE ${available}
    ${local ? "AND " + validParent : ""} AND d.id=$5 AND d.sha256=$6 AND a.id=$7 AND d.message_id=$8`,
    [...scope(user, customerId, media.threadId), media.mediaId, media.sha256, media.accountId, media.messageId]);
  if (!allowed.rowCount) throw new ApiError(409, "附件已变化，请刷新后重试");
  const key = [workspaceId, media.accountId, media.sha256, parserVersion];
  let result: ParseResult;
  let mime = media.detectedMime;
  if (media.sizeBytes > maxBytes) result = fallback("oversized", "文件超过 10 MiB");
  else {
    const verified = await verifiedBytes(media).catch(() => undefined);
    if (!verified) result = fallback("failed", "无法读取附件或文件校验未通过");
    else {
      mime = verified.mime;
      const cached = await store.pool.query<ParseResult>(`SELECT status,excerpt,metadata,uncovered_reason AS "uncoveredReason"
        FROM crm_document_parse_cache WHERE workspace_id=$1 AND account_id=$2 AND sha256=$3 AND parser_version=$4
          AND status<>'failed' AND uncovered_reason IS DISTINCT FROM $5`, [...key, unavailableReason]);
      if (cached.rows.length) return cached.rows[0];
      result = await runParser(verified.data, mime);
    }
  }
  await store.pool.query(`INSERT INTO crm_document_parse_cache
    (workspace_id,account_id,sha256,parser_version,detected_mime,status,excerpt,metadata,uncovered_reason)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(workspace_id,account_id,sha256,parser_version)
    DO UPDATE SET detected_mime=excluded.detected_mime,status=excluded.status,excerpt=excluded.excerpt,
      metadata=excluded.metadata,uncovered_reason=excluded.uncovered_reason,parsed_at=now()`,
    [...key, mime, result.status, result.excerpt, result.metadata, result.uncoveredReason]);
  return result;
}

export async function parseLocalDocuments(user: User, customerId: string, media: Media[]) {
  const excerpts: string[] = [], notes: string[] = [], cached: number[] = [];
  let bytes = 0;
  const deadline = Date.now() + 60_000;
  for (const [i, file] of media.entries()) {
    if (file.sizeBytes > maxBytes || bytes + file.sizeBytes > 2 * maxBytes) {
      notes.push("附件超过单件 10 MiB 或合计 20 MiB 限额");
      continue;
    }
    bytes += file.sizeBytes;
    const parsed = await parseDocument({ ...user, role: "member" }, customerId, file, true);
    if (Date.now() > deadline || parsed.status === "failed" || parsed.uncoveredReason === unavailableReason)
      throw new ApiError(503, "附件暂时无法解析");
    if (parsed.uncoveredReason) notes.push(parsed.uncoveredReason.slice(0, 120));
    excerpts[i] = parsed.excerpt;
    cached.push(i);
  }
  return { excerpts, notes, cached };
}
