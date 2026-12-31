import type { PoolClient } from "pg";
import type { ChatPlatform } from "../../src/chat-types.ts";
import { isCrmDate } from "../../src/crm-domain.ts";
import {
  computeOverviewPriorityQueue,
  normalizeAttachmentAssetIds,
  type OverviewPendingDraftInput,
  type OverviewPriorityAttachment,
  type OverviewPriorityQueue,
  type OverviewPriorityThreadHint,
} from "../../src/overview-domain.ts";
import { ApiError } from "../api-error.ts";
import { openAccess, type User } from "../auth.ts";
import { pendingSilentDrafts } from "../bots/inbox.ts";
import { getCrmSnapshotTx } from "../crm/queries.ts";
import { workspace } from "../crm/sidecar.ts";
import { store, workspaceId } from "../store.ts";

const SHA256_RE = /^[a-f0-9]{64}$/;

function dayKeyInTimeZone(now: Date, timeZone = "Asia/Shanghai"): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const part = (type: string) => parts.find(p => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

type ThreadRow = OverviewPriorityThreadHint & { customerId: string };

type DraftRow = {
  draftId: string;
  draftVersion: number;
  botId: string;
  accountId: string;
  threadId: string;
  customerId: string;
  platform: ChatPlatform;
  peerJid: string;
  peerName: string;
  draftText: string;
  zhReference: string;
  language: string;
  status: "draft_ready" | "needs_review";
  scheduledSendAt: string;
  companyId: string | null;
  attachmentAssetIds: unknown;
};

type KbAssetRow = {
  id: string;
  companyId: string;
  assetHash: string | null;
  title: string | null;
  filename: string | null;
  sendPolicy: string | null;
  hasAsset: boolean;
};

type AttachmentResolver = (assetId: string, preferredCompanyId?: string | null) => OverviewPriorityAttachment;

function toPriorityAttachment(row: KbAssetRow, assetId: string, forceForbidden: boolean): OverviewPriorityAttachment {
  const assetHash = row.assetHash && SHA256_RE.test(row.assetHash) ? row.assetHash : null;
  const sendPolicy: "allow" | "forbidden" = !forceForbidden && row.sendPolicy === "allow" ? "allow" : "forbidden";
  return {
    assetId,
    assetHash,
    title: (row.title || row.filename || "知识库素材").trim(),
    filename: (row.filename || row.title || assetId).trim(),
    previewUrl: row.hasAsset && assetHash ? `/api/assets/${assetHash}/preview` : null,
    sendPolicy,
  };
}

function pickBestKbRow(rows: readonly KbAssetRow[], preferredCompanyId?: string | null): {
  row: KbAssetRow;
  forceForbidden: boolean;
} {
  // Deterministic fail-closed precedence: if any matching kb_assets row marks non-allow, fail closed as forbidden.
  const forceForbidden = rows.some(r => r.sendPolicy !== "allow");
  const companyMatched = preferredCompanyId
    ? rows.filter(r => r.companyId === preferredCompanyId)
    : [];
  const pool = companyMatched.length ? companyMatched : rows;
  // Rows are already deterministically ordered by SQL (forbidden first, updated_at DESC, id ASC).
  const row = pool.find(r => r.sendPolicy !== "allow") ?? pool[0];
  return { row, forceForbidden };
}

async function resolveAttachmentsTx(
  c: PoolClient,
  assetIds: readonly string[],
  preferredCompanyId?: string | null,
): Promise<AttachmentResolver> {
  const byId = new Map<string, KbAssetRow[]>();
  const byHash = new Map<string, KbAssetRow[]>();
  const rawHashSet = new Set<string>();

  if (assetIds.length) {
    const kbRows = await c.query<KbAssetRow>(
      `SELECT
         k.id::text AS id,
         k.company_id AS "companyId",
         k.asset_hash AS "assetHash",
         k.data->>'title' AS title,
         k.data->>'filename' AS filename,
         k.data->>'sendPolicy' AS "sendPolicy",
         (ast.hash IS NOT NULL) AS "hasAsset"
       FROM kb_assets k
       LEFT JOIN assets ast
         ON ast.workspace_id = k.workspace_id
        AND ast.hash = k.asset_hash
       WHERE k.workspace_id = $1
         AND (k.id::text = ANY($2::text[]) OR k.asset_hash = ANY($2::text[]))
       ORDER BY
         CASE WHEN $3::text IS NOT NULL AND k.company_id = $3 THEN 0 ELSE 1 END ASC,
         CASE WHEN k.data->>'sendPolicy' = 'allow' THEN 1 ELSE 0 END ASC,
         k.updated_at DESC,
         k.id ASC`,
      [workspaceId, assetIds, preferredCompanyId ?? null],
    );

    for (const row of kbRows.rows) {
      const idList = byId.get(row.id) ?? [];
      idList.push(row);
      byId.set(row.id, idList);
      if (row.assetHash && SHA256_RE.test(row.assetHash)) {
        const hashList = byHash.get(row.assetHash) ?? [];
        hashList.push(row);
        byHash.set(row.assetHash, hashList);
      }
    }

    const unresolvedHashes = assetIds.filter(id => !byId.has(id) && !byHash.has(id) && SHA256_RE.test(id));
    if (unresolvedHashes.length) {
      const rawAssets = await c.query<{ hash: string }>(
        `SELECT hash FROM assets WHERE workspace_id = $1 AND hash = ANY($2::text[]) ORDER BY hash ASC`,
        [workspaceId, unresolvedHashes],
      );
      for (const { hash } of rawAssets.rows) rawHashSet.add(hash);
    }
  }

  return (assetId: string, draftCompanyId?: string | null): OverviewPriorityAttachment => {
    const scopeCompany = draftCompanyId ?? preferredCompanyId ?? null;
    const idMatches = byId.get(assetId);
    if (idMatches?.length) {
      const { row, forceForbidden } = pickBestKbRow(idMatches, scopeCompany);
      return toPriorityAttachment(row, assetId, forceForbidden);
    }
    const hashMatches = byHash.get(assetId);
    if (hashMatches?.length) {
      const { row, forceForbidden } = pickBestKbRow(hashMatches, scopeCompany);
      return toPriorityAttachment(row, assetId, forceForbidden);
    }
    if (rawHashSet.has(assetId)) {
      return {
        assetId,
        assetHash: assetId,
        title: "图片附件",
        filename: `${assetId.slice(0, 12)}.png`,
        previewUrl: `/api/assets/${assetId}/preview`,
        sendPolicy: "allow",
      };
    }
    return {
      assetId,
      assetHash: SHA256_RE.test(assetId) ? assetId : null,
      title: "附件素材",
      filename: assetId,
      previewUrl: null,
    };
  };
}

export async function getOverviewPriorityQueueTx(
  c: PoolClient,
  user: User,
  data: Awaited<ReturnType<typeof workspace>>,
  options: { companyId?: string; asOf?: string; now?: Date } = {},
): Promise<OverviewPriorityQueue> {
  const now = options.asOf
    ? new Date(`${options.asOf}T12:00:00.000Z`)
    : (options.now ?? new Date());
  const dayKey = options.asOf ?? dayKeyInTimeZone(now);

  const snapshot = await getCrmSnapshotTx(c, user, data, now, {});
  const latestThreadByCustomer: Record<string, OverviewPriorityThreadHint> = Object.create(null);
  const pendingDrafts: OverviewPendingDraftInput[] = [];

  if (!openAccess()) {
    const memberScope = user.role === "admin" ? null : user.id;
    const threadRes = await c.query<ThreadRow>(
      `SELECT DISTINCT ON (t.customer_id)
         t.customer_id AS "customerId",
         t.id AS "threadId",
         a.id AS "accountId",
         CASE WHEN a.wa_jid LIKE 'zalo:%' THEN 'zalo'
              WHEN a.wa_jid LIKE 'meta:%' THEN 'meta'
              ELSE 'whatsapp' END AS platform,
         t.peer_jid AS "peerJid",
         t.peer_name AS "peerName"
       FROM wa_accounts a
       JOIN chat_threads t
         ON t.workspace_id = a.workspace_id
        AND t.wa_account_id = a.id
       WHERE a.workspace_id = $1
         AND a.status = 'active'
         AND ($2::uuid IS NULL OR a.member_id = $2)
         AND NOT t.is_group
         AND t.peer_jid NOT LIKE '%@broadcast'
         AND t.peer_jid NOT LIKE '%@g.us'
         AND t.customer_id IS NOT NULL
       ORDER BY t.customer_id, t.last_message_at DESC NULLS LAST, t.id`,
      [workspaceId, memberScope],
    );
    for (const row of threadRes.rows) {
      latestThreadByCustomer[row.customerId] = {
        platform: row.platform,
        accountId: row.accountId,
        threadId: row.threadId,
        peerJid: row.peerJid,
        peerName: row.peerName,
      };
    }

    // Reuse authoritative `pendingSilentDrafts` from `server/bots/inbox.ts` so /overview and /bots NeedsYou never drift.
    const draftRes = await c.query<DraftRow>(
      `SELECT
         o.id AS "draftId",
         o.version::float8 AS "draftVersion",
         o.bot_id AS "botId",
         o.account_id AS "accountId",
         o.thread_id AS "threadId",
         o.customer_id AS "customerId",
         o.platform,
         o.peer_jid AS "peerJid",
         o.peer_name AS "peerName",
         o.draft_text AS "draftText",
         o.zh_reference AS "zhReference",
         o.language,
         o.status,
         to_char(o.scheduled_send_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "scheduledSendAt",
         COALESCE(NULLIF(o.audit_meta->>'companyId', ''), a.company_id) AS "companyId",
         o.attachment_asset_ids AS "attachmentAssetIds"
       ${pendingSilentDrafts}
         AND NOT EXISTS (
           SELECT 1 FROM bot_item_marks m
           WHERE m.workspace_id = o.workspace_id
             AND m.owner_member_id = o.owner_member_id
             AND m.source_kind = 'silent_outbox'
             AND m.source_key = o.id::text
             AND m.source_version = o.version::text
             AND m.resolution IS NOT NULL
         )
       ORDER BY o.scheduled_send_at DESC, o.id`,
      [workspaceId, user.id],
    );

    const allAssetIds = normalizeAttachmentAssetIds(
      draftRes.rows.flatMap(r => Array.isArray(r.attachmentAssetIds) ? r.attachmentAssetIds : []),
    );
    const resolveAttachment = await resolveAttachmentsTx(c, allAssetIds, options.companyId);

    for (const row of draftRes.rows) {
      const rawIds = normalizeAttachmentAssetIds(
        Array.isArray(row.attachmentAssetIds) ? row.attachmentAssetIds : [],
      );
      const resolvedAttachments = rawIds.map(assetId => resolveAttachment(assetId, row.companyId));
      const allowedAttachments = resolvedAttachments.filter(att => att.sendPolicy !== "forbidden");
      const blockedAttachmentCount = resolvedAttachments.length - allowedAttachments.length;
      const safeAttachmentAssetIds = allowedAttachments.map(att => att.assetId);

      pendingDrafts.push({
        draftId: row.draftId,
        draftVersion: row.draftVersion,
        botId: row.botId,
        accountId: row.accountId,
        threadId: row.threadId,
        customerId: row.customerId,
        platform: row.platform,
        peerJid: row.peerJid,
        peerName: row.peerName,
        draftText: row.draftText,
        zhReference: row.zhReference,
        language: row.language,
        status: row.status,
        scheduledSendAt: row.scheduledSendAt,
        companyId: row.companyId,
        attachmentAssetIds: safeAttachmentAssetIds,
        attachments: allowedAttachments,
        blockedAttachmentCount,
      });
    }
  }

  const companyNamesById: Record<string, string> = Object.create(null);
  for (const company of data.companies ?? []) {
    if (company.id && company.name) companyNamesById[company.id] = company.name;
  }

  return computeOverviewPriorityQueue({
    now,
    dayKey,
    companyId: options.companyId,
    companyNamesById,
    profiles: snapshot.profiles,
    opportunities: snapshot.opportunities,
    signalsByCustomer: snapshot.signalsByCustomer,
    latestThreadByCustomer,
    orders: data.quotes,
    pendingDrafts,
  });
}

export async function getOverviewPriorityQueue(
  user: User,
  options: { companyId?: string; asOf?: string } = {},
): Promise<OverviewPriorityQueue> {
  if (options.asOf !== undefined && !isCrmDate(options.asOf)) {
    throw new ApiError(400, "日期格式无效");
  }
  const companyId = options.companyId?.trim() || undefined;
  if (companyId && (companyId.length > 120 || companyId.includes("\0"))) {
    throw new ApiError(400, "公司编号无效");
  }
  const data = await workspace();
  return store.transaction(async c => {
    await c.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    return getOverviewPriorityQueueTx(c, user, data, { companyId, asOf: options.asOf });
  });
}
