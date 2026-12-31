import {randomInt, randomUUID} from "node:crypto";
import type pg from "pg";
import {initialWorkspace} from "../../src/domain.ts";
import {
  INTERNAL_IM_BIND_CODE_TTL_MS,
  INTERNAL_IM_MAX_CHANNELS,
  INTERNAL_IM_PROVIDERS,
  isMaskedSecret,
  maskInternalImChannel,
  validateInternalImChannelInput,
  type InternalImBindCode,
  type InternalImChannel,
  type InternalImDeliveryRecord,
  type InternalImDigestMetrics,
  type InternalImMemberBinding,
  type InternalImProvider,
} from "../../src/internal-im-domain.ts";
import {ApiError} from "../api-error.ts";
import {perMinute} from "../http/guards.ts";
import {store, workspaceId} from "../store.ts";
import {allowLocalInternalImTests} from "./webhooks.ts";

export interface InternalImStoredChannel {
  id: string;
  name: string;
  provider: InternalImProvider;
  mode: "webhook" | "wecom_openws";
  enabled: boolean;
  triggers: Array<"morning_digest" | "urgent_reply" | "shipment_qc" | "approval_card">;
  webhookUrl?: string;
  signingSecret?: string;
  botId?: string;
  targetChatId?: string;
  updatedAt: string;
}

export interface InternalImStoredState {
  version: 1;
  byCompany: Record<string, InternalImStoredChannel[]>;
  bindings: InternalImMemberBinding[];
  bindCodes: InternalImBindCode[];
  deliveries: Record<string, InternalImDeliveryRecord>;
}

const CONTROL_CHARS_RE = /[\u0000-\u001f\u007f-\u009f]/;

let bindAttemptsByUser = perMinute(5, "绑定核验过于频繁，请一分钟后再试");
let bindAttemptsByWorkspace = perMinute(30, "当前工作区绑定核验过于频繁，请一分钟后再试");

export function resetBindCodeRateLimiters(): void {
  bindAttemptsByUser = perMinute(5, "绑定核验过于频繁，请一分钟后再试");
  bindAttemptsByWorkspace = perMinute(30, "当前工作区绑定核验过于频繁，请一分钟后再试");
}

function emptyState(): InternalImStoredState {
  return {
    version: 1,
    byCompany: {},
    bindings: [],
    bindCodes: [],
    deliveries: {},
  };
}

function normalizeStoredState(raw: unknown, nowMs = Date.now()): InternalImStoredState {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return emptyState();
  const obj = raw as Record<string, unknown>;
  const byCompany: Record<string, InternalImStoredChannel[]> = {};
  if (obj.byCompany && typeof obj.byCompany === "object" && !Array.isArray(obj.byCompany)) {
    for (const [key, value] of Object.entries(obj.byCompany as Record<string, unknown>)) {
      if (Array.isArray(value)) {
        byCompany[key] = value.filter(
          (item): item is InternalImStoredChannel =>
            Boolean(item && typeof item === "object" && typeof (item as Record<string, unknown>).id === "string"),
        );
      }
    }
  }
  const bindings: InternalImMemberBinding[] = Array.isArray(obj.bindings)
    ? obj.bindings.filter(
        (item): item is InternalImMemberBinding =>
          Boolean(
            item &&
              typeof item === "object" &&
              typeof (item as Record<string, unknown>).externalUserId === "string" &&
              typeof (item as Record<string, unknown>).userId === "string",
          ),
      )
    : [];
  const bindCodes: InternalImBindCode[] = Array.isArray(obj.bindCodes)
    ? obj.bindCodes.filter((item): item is InternalImBindCode => {
        if (!item || typeof item !== "object") return false;
        const rec = item as Record<string, unknown>;
        if (typeof rec.code !== "string" || typeof rec.expiresAt !== "string") return false;
        const exp = Date.parse(rec.expiresAt);
        return Number.isFinite(exp) && exp > nowMs;
      })
    : [];
  const deliveries: Record<string, InternalImDeliveryRecord> = {};
  if (obj.deliveries && typeof obj.deliveries === "object" && !Array.isArray(obj.deliveries)) {
    for (const [key, value] of Object.entries(obj.deliveries as Record<string, unknown>)) {
      if (value && typeof value === "object") {
        const rec = value as Record<string, unknown>;
        if ((rec.status === "ok" || rec.status === "error") && typeof rec.at === "string" && typeof rec.message === "string") {
          deliveries[key] = {status: rec.status, at: rec.at, message: rec.message};
        }
      }
    }
  }
  return {version: 1, byCompany, bindings, bindCodes, deliveries};
}

function resolveCompanyScope(
  requestedCompanyId: string | null | undefined,
  companiesRaw: unknown,
): {companyId: string; companyName: string} {
  const companies = Array.isArray(companiesRaw)
    ? companiesRaw.filter(
        (c): c is {id: string; name?: string; disabled?: boolean} =>
          Boolean(c && typeof c === "object" && typeof (c as Record<string, unknown>).id === "string"),
      )
    : [];

  if (requestedCompanyId !== undefined && requestedCompanyId !== null && requestedCompanyId !== "") {
    const clean = requestedCompanyId.trim();
    if (!clean || clean.length > 128 || CONTROL_CHARS_RE.test(clean)) {
      throw new ApiError(400, "公司编号无效");
    }
    const found = companies.find(c => c.id === clean);
    return {companyId: clean, companyName: found?.name?.trim() || ""};
  }

  const firstActive = companies.find(c => !c.disabled) ?? companies[0];
  if (firstActive) {
    return {companyId: firstActive.id, companyName: firstActive.name?.trim() || ""};
  }
  return {companyId: "default", companyName: ""};
}

async function readStateRow(
  db: Pick<pg.PoolClient, "query">,
  forUpdate = false,
): Promise<{state: InternalImStoredState; companies: unknown}> {
  if (forUpdate) {
    await db.query(
      "INSERT INTO workspace_state(workspace_id, data) VALUES($1, $2::jsonb) ON CONFLICT DO NOTHING",
      [workspaceId, initialWorkspace()],
    );
  }
  const {rows} = await db.query<{raw: unknown; companies: unknown}>(
    `SELECT data->'_botPreferences'->'internalIm' AS raw, data->'companies' AS companies
     FROM workspace_state WHERE workspace_id=$1${forUpdate ? " FOR UPDATE" : ""}`,
    [workspaceId],
  );
  return {
    state: normalizeStoredState(rows[0]?.raw),
    companies: rows[0]?.companies,
  };
}

async function writeStateRow(c: pg.PoolClient, next: InternalImStoredState): Promise<void> {
  await c.query(
    `UPDATE workspace_state
     SET data = coalesce(data, $2::jsonb) ||
       jsonb_build_object(
         '_botPreferences',
         coalesce(data->'_botPreferences', '{}'::jsonb) || jsonb_build_object('internalIm', $3::jsonb)
       )
     WHERE workspace_id=$1`,
    [workspaceId, initialWorkspace(), next],
  );
}

interface LiveMemberRow {
  id: string;
  name: string;
  role: "admin" | "member";
  disabled: boolean;
}

async function fetchLiveMember(
  db: Pick<pg.PoolClient, "query">,
  memberId: string,
): Promise<LiveMemberRow | null> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(memberId)) {
    return null;
  }
  const {rows} = await db.query<LiveMemberRow>(
    "SELECT id, name, role, disabled FROM members WHERE workspace_id=$1 AND id=$2 LIMIT 1",
    [workspaceId, memberId],
  );
  const row = rows[0];
  if (!row || row.disabled) return null;
  return row;
}

async function hydrateLiveBindings(
  db: Pick<pg.PoolClient, "query">,
  bindings: readonly InternalImMemberBinding[],
): Promise<InternalImMemberBinding[]> {
  if (!bindings.length) return [];
  const validIds = [
    ...new Set(
      bindings
        .map(b => b.userId)
        .filter(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)),
    ),
  ];
  if (!validIds.length) return [];
  const {rows} = await db.query<LiveMemberRow>(
    "SELECT id, name, role, disabled FROM members WHERE workspace_id=$1 AND id = ANY($2::uuid[]) AND NOT disabled",
    [workspaceId, validIds],
  );
  const liveById = new Map(rows.map(r => [r.id, r]));
  const result: InternalImMemberBinding[] = [];
  for (const b of bindings) {
    const live = liveById.get(b.userId);
    if (!live) continue;
    result.push({
      ...b,
      displayName: live.name,
      role: live.role,
    });
  }
  return result;
}

export async function loadInternalImState(
  requestedCompanyId?: string | null,
  options?: {includeCredentials?: boolean},
): Promise<{
  companyId: string;
  companyName: string;
  channels: InternalImStoredChannel[];
  publicChannels: InternalImChannel[];
  bindings: InternalImMemberBinding[];
  bindCodes: InternalImBindCode[];
  deliveries: Record<string, InternalImDeliveryRecord>;
}> {
  await store.migrate();
  const {state, companies} = await readStateRow(store.pool, false);
  const {companyId, companyName} = resolveCompanyScope(requestedCompanyId, companies);
  const channels = state.byCompany[companyId] ?? [];
  const includeCredentials = options?.includeCredentials === true;
  const liveBindings = await hydrateLiveBindings(store.pool, state.bindings);
  return {
    companyId,
    companyName,
    channels,
    publicChannels: channels.map(ch =>
      maskInternalImChannel(ch, state.deliveries[ch.id], {includeCredentials}),
    ),
    bindings: liveBindings,
    bindCodes: state.bindCodes,
    deliveries: state.deliveries,
  };
}

export async function loadAllInternalImCompanyChannels(): Promise<
  Array<{companyId: string; companyName: string; channels: InternalImStoredChannel[]}>
> {
  await store.migrate();
  const {state, companies} = await readStateRow(store.pool, false);
  const entries: Array<{companyId: string; companyName: string; channels: InternalImStoredChannel[]}> = [];
  for (const [compId, channels] of Object.entries(state.byCompany)) {
    if (!channels.length) continue;
    const {companyName} = resolveCompanyScope(compId, companies);
    entries.push({companyId: compId, companyName, channels});
  }
  return entries;
}

export async function saveInternalImChannels(
  requestedCompanyId: string | null | undefined,
  rawChannels: unknown,
): Promise<{
  companyId: string;
  companyName: string;
  channels: InternalImStoredChannel[];
  publicChannels: InternalImChannel[];
}> {
  if (!Array.isArray(rawChannels)) {
    throw new ApiError(400, "通道列表格式错误");
  }
  if (rawChannels.length > INTERNAL_IM_MAX_CHANNELS) {
    throw new ApiError(400, `单家公司最多配置 ${INTERNAL_IM_MAX_CHANNELS} 条内部协同通道`);
  }

  await store.migrate();
  const allowLocalTest = allowLocalInternalImTests();
  const nowIso = new Date().toISOString();

  return store.transaction(async c => {
    const {state, companies} = await readStateRow(c, true);
    const {companyId, companyName} = resolveCompanyScope(requestedCompanyId, companies);
    const existingList = state.byCompany[companyId] ?? [];
    const existingById = new Map(existingList.map(ch => [ch.id, ch]));
    const seenIds = new Set<string>();
    const nextChannels: InternalImStoredChannel[] = [];

    for (const rawItem of rawChannels) {
      const candidateId =
        rawItem && typeof rawItem === "object" && typeof (rawItem as Record<string, unknown>).id === "string"
          ? ((rawItem as Record<string, unknown>).id as string).trim()
          : "";
      const existing = candidateId ? existingById.get(candidateId) : undefined;
      const parsed = validateInternalImChannelInput(rawItem, {
        allowLocalTest,
        hasExistingSecret: Boolean(existing?.signingSecret),
      });
      if (!parsed.ok) {
        throw new ApiError(400, parsed.error);
      }
      const id = parsed.value.id || randomUUID();
      if (seenIds.has(id)) {
        throw new ApiError(400, "通道编号不能重复");
      }
      seenIds.add(id);

      let signingSecret = parsed.value.signingSecret;
      if (isMaskedSecret(signingSecret) || (!signingSecret && existing?.signingSecret && parsed.value.mode === "wecom_openws")) {
        signingSecret = existing?.signingSecret;
      } else if (signingSecret === undefined && existing?.signingSecret && rawItem && !("signingSecret" in (rawItem as Record<string, unknown>))) {
        signingSecret = existing.signingSecret;
      }

      if (parsed.value.mode === "wecom_openws" && !signingSecret) {
        throw new ApiError(400, "企业微信长连接必须填写 Secret");
      }

      nextChannels.push({
        id,
        name: parsed.value.name,
        provider: parsed.value.provider,
        mode: parsed.value.mode,
        enabled: parsed.value.enabled,
        triggers: parsed.value.triggers,
        ...(parsed.value.webhookUrl ? {webhookUrl: parsed.value.webhookUrl} : {}),
        ...(parsed.value.botId ? {botId: parsed.value.botId} : {}),
        ...(parsed.value.targetChatId ? {targetChatId: parsed.value.targetChatId} : {}),
        ...(signingSecret ? {signingSecret} : {}),
        updatedAt: nowIso,
      });
    }

    state.byCompany[companyId] = nextChannels;
    const activeIds = new Set(
      Object.values(state.byCompany)
        .flat()
        .map(ch => ch.id),
    );
    for (const id of Object.keys(state.deliveries)) {
      if (!activeIds.has(id)) delete state.deliveries[id];
    }

    await writeStateRow(c, state);
    return {
      companyId,
      companyName,
      channels: nextChannels,
      publicChannels: nextChannels.map(ch =>
        maskInternalImChannel(ch, state.deliveries[ch.id], {includeCredentials: true}),
      ),
    };
  });
}

export async function recordChannelDelivery(
  channelId: string,
  delivery: InternalImDeliveryRecord,
): Promise<void> {
  await store.migrate();
  await store.transaction(async c => {
    const {state} = await readStateRow(c, true);
    state.deliveries[channelId] = delivery;
    await writeStateRow(c, state);
  });
}

export async function createMemberBindCode(user: {
  id: string;
  name: string;
  role: "admin" | "member";
}): Promise<InternalImBindCode> {
  await store.migrate();
  return store.transaction(async c => {
    const live = await fetchLiveMember(c, user.id);
    if (!live) {
      throw new ApiError(403, "当前账号已停用或不存在，无法生成绑定码");
    }
    const {state} = await readStateRow(c, true);
    const activeCodes = state.bindCodes.filter(item => item.userId !== live.id);
    const used = new Set(activeCodes.map(item => item.code));
    let code = "";
    for (let i = 0; i < 20; i++) {
      const candidate = String(randomInt(100000, 1000000));
      if (!used.has(candidate)) {
        code = candidate;
        break;
      }
    }
    if (!code) code = String(randomInt(100000, 1000000));
    const record: InternalImBindCode = {
      code,
      userId: live.id,
      displayName: live.name,
      role: live.role,
      expiresAt: new Date(Date.now() + INTERNAL_IM_BIND_CODE_TTL_MS).toISOString(),
    };
    state.bindCodes = [...activeCodes, record];
    await writeStateRow(c, state);
    return record;
  });
}

export async function redeemMemberBindCode(
  code: string,
  externalUserId: string,
  provider: InternalImProvider,
): Promise<{ok: boolean; rateLimited?: boolean; binding?: InternalImMemberBinding; message: string}> {
  const cleanCode = code.trim();
  const cleanExt = externalUserId.trim();
  if (!cleanExt) {
    return {ok: false, message: "绑定码格式无效，请在 Vela 重新生成 6 位绑定码。"};
  }

  // Anti-brute-force rate limiting per external user and per workspace
  try {
    bindAttemptsByUser(`${workspaceId}:${provider}:${cleanExt}`);
    bindAttemptsByWorkspace(workspaceId);
  } catch (error) {
    const msg = error instanceof ApiError ? error.message : "绑定核验过于频繁，请一分钟后再试。";
    return {ok: false, rateLimited: true, message: msg};
  }

  if (!/^\d{6}$/.test(cleanCode)) {
    return {ok: false, message: "绑定码格式无效，请在 Vela 重新生成 6 位绑定码。"};
  }

  await store.migrate();
  return store.transaction(async c => {
    const {state} = await readStateRow(c, true);
    const matchIndex = state.bindCodes.findIndex(item => item.code === cleanCode);
    if (matchIndex < 0) {
      return {ok: false, message: "绑定码无效或已过期，请在 Vela「设置 → 内部协同」重新生成。"};
    }
    const matched = state.bindCodes[matchIndex];
    state.bindCodes.splice(matchIndex, 1);

    // Real-time PostgreSQL members check: fail closed if member was disabled or deleted.
    const live = await fetchLiveMember(c, matched.userId);
    if (!live) {
      await writeStateRow(c, state);
      return {ok: false, message: "该 Vela 成员账号已停用或不存在，无法完成身份绑定。"};
    }

    const binding: InternalImMemberBinding = {
      externalUserId: cleanExt,
      provider,
      userId: live.id,
      displayName: live.name,
      role: live.role,
      boundAt: new Date().toISOString(),
    };
    state.bindings = [
      ...state.bindings.filter(b => !(b.provider === provider && b.externalUserId === cleanExt)),
      binding,
    ];
    await writeStateRow(c, state);
    return {
      ok: true,
      binding,
      message: `身份绑定成功，已关联 Vela 成员「${binding.displayName}」。`,
    };
  });
}

export async function findMemberBinding(
  externalUserId: string,
  provider: InternalImProvider,
): Promise<InternalImMemberBinding | null> {
  await store.migrate();
  const {state} = await readStateRow(store.pool, false);
  const stored = state.bindings.find(b => b.provider === provider && b.externalUserId === externalUserId);
  if (!stored) return null;
  // Real-time PostgreSQL members verification: reflect live role and fail closed on disabled/deleted accounts.
  const live = await fetchLiveMember(store.pool, stored.userId);
  if (!live) return null;
  return {
    ...stored,
    displayName: live.name,
    role: live.role,
  };
}

export async function revokeMemberBinding(
  externalUserId: string,
  actor: {id: string; role: "admin" | "member"},
  provider?: InternalImProvider | null,
): Promise<InternalImMemberBinding[]> {
  const target = externalUserId.trim();
  if (!target) throw new ApiError(400, "外部成员编号无效");
  const targetProvider: InternalImProvider = provider ?? "wecom";
  if (!INTERNAL_IM_PROVIDERS.includes(targetProvider)) {
    throw new ApiError(400, "内部协同平台无效");
  }
  await store.migrate();
  return store.transaction(async c => {
    const {state} = await readStateRow(c, true);
    const existing = state.bindings.find(
      b => b.provider === targetProvider && b.externalUserId === target,
    );
    if (!existing) throw new ApiError(404, "未找到该成员绑定记录");
    if (actor.role !== "admin" && existing.userId !== actor.id) {
      throw new ApiError(403, "仅管理员或本人可解除此绑定");
    }
    state.bindings = state.bindings.filter(
      b => !(b.provider === targetProvider && b.externalUserId === target),
    );
    await writeStateRow(c, state);
    return hydrateLiveBindings(c, state.bindings);
  });
}

export async function collectForbiddenAssetRefs(companyId: string): Promise<string[]> {
  await store.migrate();
  try {
    const {rows} = await store.pool.query<{filename: string | null; relative_path: string | null; title: string | null}>(
      `SELECT data->>'filename' AS filename, data->>'relativePath' AS relative_path, data->>'title' AS title
       FROM kb_assets
       WHERE workspace_id=$1 AND company_id=$2 AND data->>'sendPolicy' IN ('forbidden', 'restricted')
       LIMIT 200`,
      [workspaceId, companyId],
    );
    const refs = new Set<string>();
    for (const row of rows) {
      if (row.filename?.trim()) refs.add(row.filename.trim());
      if (row.relative_path?.trim()) refs.add(row.relative_path.trim());
      if (row.title?.trim()) refs.add(row.title.trim());
    }
    return [...refs];
  } catch {
    return [];
  }
}

async function collectCompanyCustomerIds(companyId: string): Promise<string[]> {
  const customerIds = new Set<string>();
  try {
    const {rows: quoteRows} = await store.pool.query<{customer_id: string | null}>(
      `SELECT q.value->'doc'->'customerPick'->>'customerId' AS customer_id
       FROM workspace_state w,
            jsonb_array_elements(COALESCE(w.data->'quotes', '[]'::jsonb)) q(value)
       WHERE w.workspace_id=$1
         AND q.value->>'docType' = 'order'
         AND COALESCE(NULLIF(q.value->>'companyId', ''), NULLIF(q.value->'doc'->>'seller', '')) = $2`,
      [workspaceId, companyId],
    );
    for (const r of quoteRows) {
      if (r.customer_id?.trim()) customerIds.add(r.customer_id.trim());
    }
  } catch {
    /* ignore empty/uninitialized workspace_state */
  }
  try {
    const {rows: chatRows} = await store.pool.query<{customer_id: string | null}>(
      `SELECT DISTINCT t.customer_id
       FROM chat_threads t
       JOIN wa_accounts a ON a.id = t.wa_account_id AND a.workspace_id = t.workspace_id
       WHERE t.workspace_id=$1 AND a.company_id=$2 AND t.customer_id IS NOT NULL AND t.customer_id <> ''`,
      [workspaceId, companyId],
    );
    for (const r of chatRows) {
      if (r.customer_id?.trim()) customerIds.add(r.customer_id.trim());
    }
  } catch {
    /* ignore */
  }
  return [...customerIds];
}

export async function collectWorkspaceDigestMetrics(
  companyId: string,
  options?: {ownerMemberId?: string},
): Promise<{
  metrics: InternalImDigestMetrics;
  forbiddenRefs: string[];
}> {
  await store.migrate();
  const safeCount = async (sql: string, params: unknown[]): Promise<number> => {
    try {
      const {rows} = await store.pool.query<{cnt: number}>(sql, params);
      return Number(rows[0]?.cnt ?? 0);
    } catch {
      return 0;
    }
  };

  const companyCustomerIds = await collectCompanyCustomerIds(companyId);
  const validOwnerId =
    options?.ownerMemberId &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(options.ownerMemberId)
      ? options.ownerMemberId
      : null;

  const [
    pendingReplyCount,
    overdueFollowupCount,
    upcomingItineraryCount,
    pendingApprovalCount,
    forbiddenRefs,
  ] = await Promise.all([
    safeCount(
      `SELECT count(*)::int AS cnt
       FROM chat_threads t
       JOIN wa_accounts a ON a.id = t.wa_account_id AND a.workspace_id = t.workspace_id
       WHERE t.workspace_id=$1 AND t.needs_reply=true AND a.company_id=$2`,
      [workspaceId, companyId],
    ),
    companyCustomerIds.length
      ? safeCount(
          `SELECT count(*)::int AS cnt FROM crm_profiles
           WHERE workspace_id=$1 AND customer_id = ANY($2::text[]) AND archived_at IS NULL
             AND next_followup IS NOT NULL AND next_followup <> ''
             AND next_followup <= to_char(current_date, 'YYYY-MM-DD')`,
          [workspaceId, companyCustomerIds],
        )
      : Promise.resolve(0),
    companyCustomerIds.length
      ? safeCount(
          `SELECT count(*)::int AS cnt FROM customer_itineraries
           WHERE workspace_id=$1 AND customer_id = ANY($2::text[])
             AND status IN ('planned', 'confirmed')`,
          [workspaceId, companyCustomerIds],
        )
      : Promise.resolve(0),
    validOwnerId
      ? safeCount(
          `SELECT count(*)::int AS cnt FROM bot_decisions
           WHERE workspace_id=$1 AND owner_member_id=$2 AND state='pending' AND expires_at > now()
             AND (
               payload->>'companyId' = $3
               OR (
                 COALESCE(payload->>'companyId', '') = ''
                 AND payload->>'customerId' = ANY($4::text[])
               )
             )`,
          [workspaceId, validOwnerId, companyId, companyCustomerIds],
        )
      : Promise.resolve(0),
    collectForbiddenAssetRefs(companyId),
  ]);

  return {
    metrics: {
      pendingReplyCount,
      overdueFollowupCount,
      upcomingItineraryCount,
      pendingApprovalCount,
    },
    forbiddenRefs,
  };
}
