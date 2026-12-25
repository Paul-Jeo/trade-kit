import type { PoolClient } from "pg";
import {
  CRM_ACTIVE_TIERS,
  CRM_FILING_SCOPE_MODES,
  CRM_FILING_STATUS_LABELS,
  CRM_OPPORTUNITY_STAGES,
  CRM_TAG_CARDINALITY,
  isCrmDate,
  type CrmAuthorizedAccountScope,
  type CrmFilingConflictCandidate,
  type CrmFilingEvidenceExcerpt,
  type CrmFilingEvidenceRef,
  type CrmFilingHintsInput,
  type CrmFilingItemResult,
  type CrmFilingOutcomeStatus,
  type CrmFilingRequest,
  type CrmFilingResponse,
  type CrmOpportunity,
  type CrmProfile,
  type CrmTagDefinition,
  type CrmTagLink,
} from "../../src/crm-domain.ts";
import { normalizePhone, type ChatPlatform } from "../../src/chat-types.ts";
import { create as createCustomer, findSameName, update as updateCustomer } from "../../src/customers.ts";
import type { Customer, Data } from "../../src/domain.ts";
import { ApiError } from "../api-error.ts";
import { openAccess, type User } from "../auth.ts";
import { hash, store, workspaceId } from "../store.ts";
import { validateData } from "../validation.ts";
import { catalogState, readEntities, saveOpportunity, saveProfile } from "./sidecar.ts";
import { denied, invalid, object, uuid } from "./validation.ts";

export const CRM_AUTO_FILING_NOTE = "由 CRM 助手从聊天自动建档";
export const MAX_WORKSPACE_CUSTOMERS = 5000;
const MAX_SELECTED_THREADS = 100;
const MAX_ACCOUNT_IDS = 32;

const platformSql = `CASE WHEN w.wa_jid LIKE 'zalo:%' THEN 'zalo'
  WHEN w.wa_jid LIKE 'meta:%' THEN 'meta' ELSE 'whatsapp' END`;

export interface FilingActor {
  memberId: string;
  memberName: string;
  role: User["role"];
  approvedAccounts?: readonly { accountId: string; aclEpoch: number }[];
  attachmentMode?: "off" | "authorized";
  allowAdminAllAccounts?: boolean;
}

export interface FilingMessageRecord {
  id: string;
  direction: "in" | "out";
  body: string;
  editedAt: string | null;
  bodyHash?: string;
}

export interface FilingMediaRecord {
  mediaId: string;
  messageId: string;
  filename: string;
  sha256: string;
}

export interface FilingThreadRecord {
  id: string;
  accountId: string;
  platform: ChatPlatform;
  peerJid: string;
  peerPhone: string;
  peerName: string;
  isGroup: boolean;
  customerId: string | null;
  dirtySince: string | null;
  messageCount: number;
  autoApplied: boolean | null;
  hasExtractable: boolean;
  needsCardRepair?: boolean;
  messages: FilingMessageRecord[];
  media: FilingMediaRecord[];
}

export interface FilingAccountRecord extends CrmAuthorizedAccountScope {
  memberId: string;
  status: "pending" | "active" | "disabled";
}

export interface FilingReceiptRecord {
  requestHash: string;
  customerId: string | null;
  result: unknown;
}

export interface FilingRepository {
  lockOp(actorMemberId: string, opId: string): Promise<void>;
  readOpReceipt(actorMemberId: string, opId: string): Promise<FilingReceiptRecord | null>;
  saveOpReceipt(actorMemberId: string, opId: string, requestHash: string, response: CrmFilingResponse): Promise<void>;
  listAccounts(): Promise<FilingAccountRecord[]>;
  lockAccounts(accountIds: readonly string[]): Promise<void>;
  loadThreadsByIds(threadIds: readonly string[], attachmentEnabled: boolean): Promise<FilingThreadRecord[]>;
  loadThreadsByAccounts(accountIds: readonly string[], attachmentEnabled: boolean): Promise<FilingThreadRecord[]>;
  lockThreadKeys(threadIds: readonly string[]): Promise<void>;
  readBatchReceipt(threadId: string, batchDigest: string): Promise<FilingReceiptRecord | null>;
  saveBatchReceipt(threadId: string, batchDigest: string, customerId: string | null, item: CrmFilingItemResult): Promise<void>;
  readCustomerData(lock: boolean): Promise<Data>;
  saveCustomers(data: Data, customers: Customer[]): Promise<void>;
  readCrmState(customerIds: readonly string[]): Promise<{
    profiles: Map<string, CrmProfile>;
    opportunities: Map<string, CrmOpportunity[]>;
    confirmedTagLinks: Map<string, CrmTagLink[]>;
    catalog: CrmTagDefinition[];
    humanEditedIds: Set<string>;
  }>;
  ensureCards(customers: Customer[], ownerName: string): Promise<void>;
  saveProfile(profile: CrmProfile): Promise<void>;
  saveOpportunity(opportunity: CrmOpportunity): Promise<void>;
  addConfirmedTag(customerId: string, tagId: string, evidenceVersion: string): Promise<boolean>;
  recordSummaryEvent(customerId: string, evidenceVersion: string, opId: string, summary: string, detail: string): Promise<void>;
  bindThreads(bindings: readonly { threadId: string; customerId: string }[]): Promise<void>;
  markThreadsDirty(threadIds: readonly string[]): Promise<void>;
}

export function normalizePhoneKeys(raw: unknown): string[] {
  if (typeof raw !== "string" || !/^[+\d\s().-]+$/.test(raw)) return [];
  const normalized = normalizePhone(raw);
  if (!normalized) return [];
  const keys = [normalized];
  if (normalized.startsWith("86") && normalized.length === 13) keys.push(normalized.slice(2));
  return keys;
}

function normalizeCustomerName(raw: string): string {
  return raw.trim().toLowerCase();
}

export function parseCrmFilingRequest(
  raw: unknown,
  options: { allowHints?: boolean } = {},
): CrmFilingRequest {
  const allowHints = options.allowHints !== false;
  object(raw, ["scopeMode", "threadId", "threadIds", "accountIds", "opId", "hintsByThread"]);
  if (!allowHints && raw.hintsByThread !== undefined) {
    invalid("外部建档请求不支持直接提交提炼字段");
  }
  const scopeMode = CRM_FILING_SCOPE_MODES.find(mode => mode === raw.scopeMode);
  if (!scopeMode) {
    invalid("请明确指定建档作用域（单聊、选中会话、事件自动或授权账号）");
  }
  let opId: string | undefined;
  if (raw.opId !== undefined) {
    if (typeof raw.opId !== "string" || !raw.opId.trim() || raw.opId.length > 128 || raw.opId.includes("\0")) {
      invalid("操作编号无效");
    }
    opId = raw.opId.trim();
  }

  let threadId: string | undefined;
  let threadIds: string[] | undefined;
  let accountIds: string[] | undefined;

  if (scopeMode === "single_thread" || scopeMode === "event_auto") {
    if (raw.threadIds !== undefined || raw.accountIds !== undefined) {
      invalid("单聊作用域不支持批量会话或账号范围参数");
    }
    if (typeof raw.threadId !== "string" || !raw.threadId.trim()) {
      invalid("请指定有效的目标单聊会话");
    }
    threadId = uuid(raw.threadId);
  } else if (scopeMode === "selected_threads") {
    if (raw.threadId !== undefined || raw.accountIds !== undefined) {
      invalid("批量选集作用域请仅传入 threadIds");
    }
    if (!Array.isArray(raw.threadIds) || raw.threadIds.length === 0) {
      invalid("请至少选择一个单聊会话，不允许空选集触发全量扫描");
    }
    if (raw.threadIds.length > MAX_SELECTED_THREADS) {
      invalid(`单次批量整理最多选择 ${MAX_SELECTED_THREADS} 个会话`);
    }
    threadIds = [...new Set(raw.threadIds.map(item => uuid(item)))];
  } else {
    if (raw.threadId !== undefined || raw.threadIds !== undefined) {
      invalid("授权账号全量作用域不支持同时传入单聊或选集参数");
    }
    if (raw.accountIds !== undefined) {
      if (!Array.isArray(raw.accountIds) || raw.accountIds.length === 0) {
        invalid("请至少选择一个已授权账号，不允许空账号列表触发全量扫描");
      }
      if (raw.accountIds.length > MAX_ACCOUNT_IDS) {
        invalid(`单次最多指定 ${MAX_ACCOUNT_IDS} 个授权账号`);
      }
      accountIds = [...new Set(raw.accountIds.map(item => uuid(item)))];
    }
  }

  let hintsByThread: Record<string, CrmFilingHintsInput> | undefined;
  if (raw.hintsByThread !== undefined) {
    object(raw.hintsByThread);
    hintsByThread = {};
    for (const [tid, hint] of Object.entries(raw.hintsByThread)) {
      const normalizedTid = uuid(tid);
      hintsByThread[normalizedTid] = sanitizeHints(hint);
    }
  }

  return { scopeMode, threadId, threadIds, accountIds, opId, hintsByThread };
}

function sanitizeHints(raw: unknown): CrmFilingHintsInput {
  object(raw, ["profileHints", "tierHint", "customerNameHint", "stageHint", "followupDraft", "tagIds", "evidenceRefs", "evidenceExcerpts"]);
  const out: CrmFilingHintsInput = {};
  if (raw.profileHints !== undefined) {
    object(raw.profileHints, ["needs", "cityPort", "cycle", "nextAction", "nextFollowup"]);
    const profileHints: NonNullable<CrmFilingHintsInput["profileHints"]> = {};
    for (const key of ["needs", "cityPort", "cycle", "nextAction", "nextFollowup"] as const) {
      const val = raw.profileHints[key];
      if (val === undefined || val === null) continue;
      if (typeof val !== "string" || val.includes("\0") || val.length > 1000) invalid("客户档案补充内容无效");
      const trimmed = val.trim();
      if (!trimmed) continue;
      if (key === "nextFollowup" && !isCrmDate(trimmed)) invalid("下次跟进日期格式无效");
      profileHints[key] = trimmed;
    }
    out.profileHints = profileHints;
  }
  if (raw.tierHint !== undefined && raw.tierHint !== null) {
    const tier = CRM_ACTIVE_TIERS.find(t => t === raw.tierHint);
    if (!tier) invalid("客户档位无效");
    out.tierHint = tier;
  }
  if (raw.customerNameHint !== undefined && raw.customerNameHint !== null) {
    if (typeof raw.customerNameHint !== "string" || raw.customerNameHint.includes("\0") || raw.customerNameHint.trim().length > 80) {
      invalid("客户称呼无效");
    }
    out.customerNameHint = raw.customerNameHint.trim() || null;
  }
  if (raw.stageHint !== undefined && raw.stageHint !== null) {
    const stage = CRM_OPPORTUNITY_STAGES.find(s => s === raw.stageHint);
    if (!stage) invalid("商机阶段无效");
    out.stageHint = stage;
  }
  if (raw.followupDraft !== undefined && raw.followupDraft !== null) {
    object(raw.followupDraft, ["summary", "detail", "evidenceRefs", "evidenceExcerpts"]);
    if (typeof raw.followupDraft.summary !== "string" || !raw.followupDraft.summary.trim() || raw.followupDraft.summary.length > 500) {
      invalid("跟进摘要无效");
    }
    const detail = raw.followupDraft.detail === undefined ? "" : raw.followupDraft.detail;
    if (typeof detail !== "string" || detail.length > 4000) invalid("跟进详情无效");
    out.followupDraft = {
      summary: raw.followupDraft.summary.trim(),
      detail: detail.trim(),
    };
  }
  if (raw.tagIds !== undefined) {
    if (!Array.isArray(raw.tagIds) || raw.tagIds.length > 30) invalid("标签列表无效");
    out.tagIds = raw.tagIds.map(tag => {
      if (typeof tag !== "string" || !tag.trim() || tag.length > 200 || tag.includes("\0")) invalid("标签编号无效");
      return tag.trim();
    });
  }
  return out;
}

export type IdentityMatchOutcome =
  | { kind: "matched"; customerId: string; matchReason: CrmFilingConflictCandidate["matchReason"] }
  | { kind: "conflict"; candidates: CrmFilingConflictCandidate[] }
  | { kind: "disabled_name_conflict" }
  | { kind: "none" };

export function matchCustomerIdentity(
  thread: Pick<FilingThreadRecord, "platform" | "peerPhone" | "peerName">,
  customers: readonly (Customer & { whatsapp?: string })[],
): IdentityMatchOutcome {
  const isWhatsapp = thread.platform === "whatsapp";
  const threadPhoneKeys = isWhatsapp ? normalizePhoneKeys(thread.peerPhone) : [];
  const rawName = String(thread.peerName ?? "").trim();
  const candidateName = (rawName || (isWhatsapp ? String(thread.peerPhone ?? "").trim() : "")).slice(0, 120);
  const normalizedCandidateName = normalizeCustomerName(candidateName);

  const phoneMatchIds = new Set<string>();
  const nameMatchIds = new Set<string>();
  const activeById = new Map<string, Customer>();
  let disabledNameMatch = false;

  for (const customer of customers) {
    if (customer.disabled) {
      if (normalizedCandidateName && normalizeCustomerName(customer.name) === normalizedCandidateName) {
        disabledNameMatch = true;
      }
      continue;
    }
    activeById.set(customer.id, customer);

    if (threadPhoneKeys.length > 0) {
      const custPhoneKeys = new Set<string>();
      for (const value of [customer.contact, customer.phone, customer.whatsapp, customer.crm?.whatsapp]) {
        for (const key of normalizePhoneKeys(value)) custPhoneKeys.add(key);
      }
      if (threadPhoneKeys.some(key => custPhoneKeys.has(key))) {
        phoneMatchIds.add(customer.id);
      }
    }

    if (normalizedCandidateName && normalizeCustomerName(customer.name) === normalizedCandidateName) {
      nameMatchIds.add(customer.id);
    }
  }

  const allMatchedIds = new Set<string>([...phoneMatchIds, ...nameMatchIds]);
  if (allMatchedIds.size > 1) {
    const candidates: CrmFilingConflictCandidate[] = [...allMatchedIds]
      .sort()
      .map(id => {
        const cust = activeById.get(id)!;
        const hasPhone = phoneMatchIds.has(id);
        const hasName = nameMatchIds.has(id);
        return {
          id: cust.id,
          name: cust.name,
          phone: cust.phone || "",
          contact: cust.contact || "",
          matchReason: hasPhone && hasName ? "phone_and_name" : hasPhone ? "phone" : "name",
        };
      });
    return { kind: "conflict", candidates };
  }

  if (allMatchedIds.size === 1) {
    const matchedId = [...allMatchedIds][0];
    const hasPhone = phoneMatchIds.has(matchedId);
    const hasName = nameMatchIds.has(matchedId);
    return {
      kind: "matched",
      customerId: matchedId,
      matchReason: hasPhone && hasName ? "phone_and_name" : hasPhone ? "phone" : "name",
    };
  }

  if (disabledNameMatch) {
    return { kind: "disabled_name_conflict" };
  }
  return { kind: "none" };
}

export interface EmptyFieldFillPlan {
  profilePatch: Partial<CrmProfile>;
  updatedFields: string[];
  protectedFields: string[];
  nextCustomerName: string | null;
  nextStage: CrmOpportunity["stage"] | null;
  nextOpportunityTitle: string | null;
  addedTagIds: string[];
  summaryEvent: { summary: string; detail: string } | null;
}

export function planEmptyFieldFill(input: {
  customer: Customer;
  profile: CrmProfile;
  primaryOpp?: CrmOpportunity;
  confirmedTagLinks: readonly CrmTagLink[];
  catalog: readonly CrmTagDefinition[];
  humanEdited: boolean;
  hints?: CrmFilingHintsInput;
  ownerName?: string;
  allCustomers: readonly Customer[];
}): EmptyFieldFillPlan {
  const { customer, profile, primaryOpp, confirmedTagLinks, catalog, humanEdited, hints, ownerName, allCustomers } = input;
  const profilePatch: Partial<CrmProfile> = {};
  const updatedFields: string[] = [];
  const protectedFields: string[] = [];
  const addedTagIds: string[] = [];

  if (ownerName && !profile.owner?.trim()) {
    profilePatch.owner = ownerName;
    updatedFields.push("owner");
  }

  const profileHints = hints?.profileHints ?? {};
  for (const key of ["cityPort", "needs", "cycle", "nextAction", "nextFollowup"] as const) {
    const incoming = profileHints[key]?.trim();
    if (!incoming) continue;
    const current = profile[key]?.trim();
    if (!current) {
      profilePatch[key] = incoming;
      updatedFields.push(key);
    } else if (current !== incoming) {
      protectedFields.push(key);
    }
  }

  if (hints?.tierHint) {
    if (!profile.tier && !humanEdited) {
      profilePatch.tier = hints.tierHint;
      updatedFields.push("tier");
    } else if (profile.tier !== hints.tierHint) {
      protectedFields.push("tier");
    }
  }

  if (hints?.followupDraft?.summary?.trim()) {
    const incomingSummary = hints.followupDraft.summary.trim();
    if (!profile.latestSummary?.trim()) {
      profilePatch.latestSummary = incomingSummary;
      updatedFields.push("latestSummary");
    } else if (profile.latestSummary.trim() !== incomingSummary) {
      protectedFields.push("latestSummary");
    }
  }

  let nextCustomerName: string | null = null;
  if (hints?.customerNameHint?.trim()) {
    const desired = hints.customerNameHint.trim();
    const canRename =
      !humanEdited &&
      customer.version === 1 &&
      normalizePhoneKeys(customer.name).length > 0 &&
      !findSameName([...allCustomers], desired);
    if (canRename) {
      nextCustomerName = desired;
      updatedFields.push("name");
    } else if (normalizeCustomerName(customer.name) !== normalizeCustomerName(desired)) {
      protectedFields.push("name");
    }
  }

  let nextStage: CrmOpportunity["stage"] | null = null;
  let nextOpportunityTitle: string | null = null;
  if (primaryOpp) {
    if (nextCustomerName && primaryOpp.title === customer.name) {
      nextOpportunityTitle = nextCustomerName;
    }
    if (hints?.stageHint) {
      if (!humanEdited && primaryOpp.status === "open" && primaryOpp.version <= 1 && hints.stageHint > primaryOpp.stage) {
        nextStage = hints.stageHint;
        updatedFields.push("stage");
      } else if (primaryOpp.stage !== hints.stageHint) {
        protectedFields.push("stage");
      }
    }
  }

  if (hints?.tagIds?.length) {
    const tagById = new Map(catalog.filter(t => !t.disabled).map(t => [t.id, t]));
    const confirmedIds = new Set(confirmedTagLinks.filter(l => l.acceptance === "confirmed").map(l => l.tagId));
    const confirmedSingleDims = new Set<string>();
    for (const tagId of confirmedIds) {
      const def = tagById.get(tagId);
      if (def && CRM_TAG_CARDINALITY[def.dimension] === "single") {
        confirmedSingleDims.add(def.dimension);
      }
    }
    for (const tagId of hints.tagIds) {
      const def = tagById.get(tagId);
      if (!def) continue;
      if (confirmedIds.has(tagId)) continue;
      if (CRM_TAG_CARDINALITY[def.dimension] === "single" && confirmedSingleDims.has(def.dimension)) {
        protectedFields.push(`tag:${def.dimension}`);
        continue;
      }
      addedTagIds.push(tagId);
      confirmedIds.add(tagId);
      if (CRM_TAG_CARDINALITY[def.dimension] === "single") {
        confirmedSingleDims.add(def.dimension);
      }
    }
  }

  const summaryEvent = hints?.followupDraft?.summary?.trim()
    ? { summary: hints.followupDraft.summary.trim(), detail: hints.followupDraft.detail?.trim() ?? "" }
    : null;

  return {
    profilePatch,
    updatedFields,
    protectedFields: [...new Set(protectedFields)],
    nextCustomerName,
    nextStage,
    nextOpportunityTitle,
    addedTagIds,
    summaryEvent,
  };
}

function buildThreadEvidence(
  thread: FilingThreadRecord,
  hints: CrmFilingHintsInput | undefined,
  attachmentEnabled: boolean,
): { evidenceRefs: CrmFilingEvidenceRef[]; evidenceExcerpts: CrmFilingEvidenceExcerpt[] } {
  if (hints?.evidenceRefs?.length) {
    const allowedRefs = attachmentEnabled
      ? hints.evidenceRefs
      : hints.evidenceRefs.filter(ref => ref.kind !== "attachment");
    return {
      evidenceRefs: allowedRefs.slice(0, 10),
      evidenceExcerpts: (hints.evidenceExcerpts ?? []).slice(0, 10),
    };
  }
  const refs: CrmFilingEvidenceRef[] = [];
  const excerpts: CrmFilingEvidenceExcerpt[] = [];
  const validMessages = thread.messages.filter(m => m.body.trim()).slice(0, 3);
  for (const msg of validMessages) {
    refs.push({
      kind: "message",
      platform: thread.platform,
      accountId: thread.accountId,
      threadId: thread.id,
      messageId: msg.id,
    });
    excerpts.push({
      quote: [...msg.body.trim()].slice(0, 140).join(""),
      location: msg.direction === "in" ? "客户发来" : "我方发送",
    });
  }
  if (attachmentEnabled && !refs.length && thread.media.length > 0) {
    const file = thread.media[0];
    refs.push({
      kind: "attachment",
      platform: thread.platform,
      accountId: thread.accountId,
      threadId: thread.id,
      mediaId: file.mediaId,
      messageId: file.messageId,
    });
    excerpts.push({
      quote: file.filename || "往来附件",
      location: "聊天附件",
    });
  }
  return { evidenceRefs: refs, evidenceExcerpts: excerpts };
}

export function computeThreadBatchDigest(
  thread: FilingThreadRecord,
  hints?: CrmFilingHintsInput,
  attachmentEnabled = false,
): string {
  return hash({
    accountId: thread.accountId,
    threadId: thread.id,
    peerPhone: thread.peerPhone,
    peerName: thread.peerName,
    attachmentEnabled,
    needsCardRepair: Boolean(thread.needsCardRepair),
    messages: thread.messages.slice(0, 80).map(m => [m.id, m.editedAt, m.bodyHash ?? hash(m.body)]),
    media: attachmentEnabled ? thread.media.slice(0, 6).map(d => [d.mediaId, d.sha256]) : [],
    hints: hints ?? null,
  });
}

function isAccountAuthorized(account: FilingAccountRecord, actor: FilingActor): boolean {
  if (account.status !== "active") return false;
  if (actor.approvedAccounts) {
    return (
      account.memberId === actor.memberId &&
      actor.approvedAccounts.some(a => a.accountId === account.accountId && a.aclEpoch === account.aclEpoch)
    );
  }
  if (actor.allowAdminAllAccounts && actor.role === "admin") return true;
  return account.memberId === actor.memberId;
}

function makeItemResult(
  thread: FilingThreadRecord,
  status: CrmFilingOutcomeStatus,
  fields: Partial<Omit<CrmFilingItemResult, "threadId" | "accountId" | "platform" | "status" | "statusLabel">>,
): CrmFilingItemResult {
  return {
    threadId: thread.id,
    accountId: thread.accountId,
    platform: thread.platform,
    customerId: fields.customerId ?? thread.customerId ?? null,
    customerName: fields.customerName ?? null,
    status,
    statusLabel: CRM_FILING_STATUS_LABELS[status],
    updatedFields: fields.updatedFields ?? [],
    addedTagIds: fields.addedTagIds ?? [],
    protectedFields: fields.protectedFields ?? [],
    conflictCandidates: fields.conflictCandidates ?? [],
    evidenceRefs: fields.evidenceRefs ?? [],
    evidenceExcerpts: fields.evidenceExcerpts ?? [],
    deduplicated: fields.deduplicated ?? false,
    ...(fields.reason ? { reason: fields.reason } : {}),
  };
}

async function resolveValidatedFilingScope(
  repo: FilingRepository,
  actor: FilingActor,
  request: CrmFilingRequest,
  attachmentEnabled: boolean,
): Promise<{
  selectedAccounts: FilingAccountRecord[];
  targetThreads: FilingThreadRecord[];
  authorizedAccounts: CrmAuthorizedAccountScope[];
  coverageScope: CrmFilingResponse["coverageScope"];
}> {
  const allAccounts = await repo.listAccounts();
  const authorizedAll = allAccounts.filter(account => isAccountAuthorized(account, actor));
  const authorizedById = new Map(authorizedAll.map(account => [account.accountId, account]));

  let selectedAccounts: FilingAccountRecord[];
  let targetThreads: FilingThreadRecord[];

  if (request.scopeMode === "authorized_accounts") {
    if (request.accountIds) {
      const invalidAccount = request.accountIds.find(id => !authorizedById.has(id));
      if (invalidAccount) {
        throw new ApiError(403, "包含无权限或未启用的聊天账号，已拒绝执行");
      }
      selectedAccounts = request.accountIds.map(id => authorizedById.get(id)!);
    } else {
      selectedAccounts = authorizedAll;
    }
    if (!selectedAccounts.length) {
      throw new ApiError(403, "当前没有可用的已授权聊天账号，无法执行全量扫描");
    }
    // Canonical lock order: wa_accounts (sorted) -> per-thread advisory locks (sorted) -> workspace_state.
    await repo.lockAccounts(selectedAccounts.map(a => a.accountId));
    targetThreads = await repo.loadThreadsByAccounts(
      selectedAccounts.map(a => a.accountId),
      attachmentEnabled,
    );
    if (targetThreads.length > 0) {
      const sortedIds = targetThreads.map(t => t.id).sort();
      await repo.lockThreadKeys(sortedIds);
      targetThreads = await repo.loadThreadsByIds(sortedIds, attachmentEnabled);
    }
  } else {
    const requestedIds = request.scopeMode === "selected_threads"
      ? request.threadIds!
      : [request.threadId!];
    const sortedRequestedIds = [...requestedIds].sort();
    // Peek threads to identify touched accounts, then acquire locks in canonical order:
    // wa_accounts (sorted) -> per-thread advisory locks (sorted) -> re-read & validate under lock.
    const peeked = await repo.loadThreadsByIds(sortedRequestedIds, attachmentEnabled);
    const peekedById = new Map(peeked.map(t => [t.id, t]));
    const touchedAccountIds = new Set<string>();

    for (const tid of sortedRequestedIds) {
      const thread = peekedById.get(tid);
      if (!thread) {
        throw new ApiError(404, "目标会话不存在或已失效");
      }
      if (thread.isGroup) {
        throw new ApiError(400, "群聊不支持自动建档，请仅选择单聊会话");
      }
      if (thread.peerJid.endsWith("@broadcast")) {
        throw new ApiError(400, "广播会话不支持自动建档");
      }
      if (!authorizedById.has(thread.accountId)) {
        throw new ApiError(403, "无权操作该会话所属账号，或账号未启用/未授权");
      }
      touchedAccountIds.add(thread.accountId);
    }
    selectedAccounts = [...touchedAccountIds].sort().map(id => authorizedById.get(id)!);
    await repo.lockAccounts(selectedAccounts.map(a => a.accountId));
    await repo.lockThreadKeys(sortedRequestedIds);
    targetThreads = await repo.loadThreadsByIds(sortedRequestedIds, attachmentEnabled);
    const lockedById = new Map(targetThreads.map(t => [t.id, t]));
    for (const tid of sortedRequestedIds) {
      const thread = lockedById.get(tid);
      if (!thread) throw new ApiError(404, "目标会话不存在或已失效");
      if (thread.isGroup) throw new ApiError(400, "群聊不支持自动建档，请仅选择单聊会话");
      if (thread.peerJid.endsWith("@broadcast")) throw new ApiError(400, "广播会话不支持自动建档");
      if (!authorizedById.has(thread.accountId)) {
        throw new ApiError(403, "无权操作该会话所属账号，或账号未启用/未授权");
      }
    }
  }

  const authorizedAccounts: CrmAuthorizedAccountScope[] = selectedAccounts.map(
    ({ accountId, platform, label, displayPhone, aclEpoch }) => ({
      accountId,
      platform,
      label,
      displayPhone,
      aclEpoch,
    }),
  );

  const coverageScope = {
    scopeMode: request.scopeMode,
    accountCount: authorizedAccounts.length,
    threadCount: targetThreads.length,
    threadIds: targetThreads.map(t => t.id),
  };

  return { selectedAccounts, targetThreads, authorizedAccounts, coverageScope };
}

export async function executeUnifiedFiling(
  repo: FilingRepository,
  actor: FilingActor,
  rawRequest: CrmFilingRequest,
): Promise<CrmFilingResponse> {
  const request = parseCrmFilingRequest(rawRequest);
  const requestHash = hash({
    scopeMode: request.scopeMode,
    threadId: request.threadId ?? null,
    threadIds: request.threadIds ?? null,
    accountIds: request.accountIds ?? null,
    hintsByThread: request.hintsByThread ?? null,
  });

  if (request.opId) {
    await repo.lockOp(actor.memberId, request.opId);
    const existingOp = await repo.readOpReceipt(actor.memberId, request.opId);
    if (existingOp) {
      if (existingOp.requestHash !== requestHash) {
        throw new ApiError(409, "相同操作编号不能提交不同请求");
      }
      const cached = existingOp.result as CrmFilingResponse;
      return { ...cached, deduplicated: true };
    }
  }

  const attachmentEnabled = actor.attachmentMode === "authorized";
  const { targetThreads, authorizedAccounts, coverageScope } = await resolveValidatedFilingScope(
    repo,
    actor,
    request,
    attachmentEnabled,
  );

  if (!targetThreads.length) {
    const emptyResponse: CrmFilingResponse = {
      scopeMode: request.scopeMode,
      authorizedAccounts,
      coverageScope,
      deduplicated: false,
      summary: { totalThreads: 0, linked: 0, created: 0, enriched: 0, unchanged: 0, needsReview: 0 },
      results: [],
    };
    if (request.opId) await repo.saveOpReceipt(actor.memberId, request.opId, requestHash, emptyResponse);
    return emptyResponse;
  }

  const data = await repo.readCustomerData(true);
  const customers: (Customer & { whatsapp?: string })[] = [...(data.customers ?? [])];
  const activeCustomers = new Map<string, Customer>();
  for (const c of customers) {
    if (!c.disabled) activeCustomers.set(c.id, c);
  }

  const results: CrmFilingItemResult[] = [];
  const bindings: { threadId: string; customerId: string }[] = [];
  const dirtyThreadIds: string[] = [];
  const cardsToEnsure = new Set<string>();
  const touchedCustomerIds = new Set<string>();
  const pendingPostFill: Array<{
    thread: FilingThreadRecord;
    customerId: string;
    baseStatus: "linked" | "created" | "existing";
    batchDigest: string;
    evidenceRefs: CrmFilingEvidenceRef[];
    evidenceExcerpts: CrmFilingEvidenceExcerpt[];
    hints?: CrmFilingHintsInput;
    resultIndex: number;
  }> = [];

  let workspaceCustomersDirty = false;
  let allDeduplicated = true;

  for (const rawThread of targetThreads) {
    const thread: FilingThreadRecord = attachmentEnabled
      ? rawThread
      : {
          ...rawThread,
          media: [],
          hasExtractable: rawThread.hasExtractable && (rawThread.messages.some(m => m.body.trim().length > 0) || rawThread.media.length === 0),
        };
    const hints = request.hintsByThread?.[thread.id];
    const batchDigest = computeThreadBatchDigest(thread, hints, attachmentEnabled);
    const evidence = buildThreadEvidence(thread, hints, attachmentEnabled);

    // Check cross-entry-point batch idempotency receipt.
    const existingBatch = await repo.readBatchReceipt(thread.id, batchDigest);
    if (existingBatch && existingBatch.customerId === thread.customerId) {
      const prevItem = existingBatch.result as CrmFilingItemResult;
      results.push(
        makeItemResult(thread, "unchanged", {
          customerId: prevItem.customerId,
          customerName: prevItem.customerName,
          protectedFields: prevItem.protectedFields,
          evidenceRefs: prevItem.evidenceRefs.length ? prevItem.evidenceRefs : evidence.evidenceRefs,
          evidenceExcerpts: prevItem.evidenceExcerpts.length ? prevItem.evidenceExcerpts : evidence.evidenceExcerpts,
          deduplicated: true,
          reason: "该批消息已处理，未重复变更",
        }),
      );
      continue;
    }
    allDeduplicated = false;

    if (thread.customerId !== null) {
      const linkedCustomer = activeCustomers.get(thread.customerId);
      if (!linkedCustomer) {
        const item = makeItemResult(thread, "unchanged", {
          customerId: null,
          customerName: null,
          ...evidence,
          reason: "原关联客户已停用或不存在",
        });
        results.push(item);
        continue;
      }
      const automatic = linkedCustomer.note === CRM_AUTO_FILING_NOTE;
      if (automatic) cardsToEnsure.add(linkedCustomer.id);
      if (!thread.dirtySince && thread.hasExtractable && (thread.autoApplied == null || (automatic && !thread.autoApplied))) {
        dirtyThreadIds.push(thread.id);
      }
      touchedCustomerIds.add(linkedCustomer.id);
      const resultIndex = results.length;
      results.push(makeItemResult(thread, "unchanged", {
        customerId: linkedCustomer.id,
        customerName: linkedCustomer.name,
        ...evidence,
      }));
      pendingPostFill.push({
        thread,
        customerId: linkedCustomer.id,
        baseStatus: "existing",
        batchDigest,
        ...evidence,
        hints,
        resultIndex,
      });
      continue;
    }

    const match = matchCustomerIdentity(thread, customers);
    if (match.kind === "conflict") {
      // Stop auto-merge immediately on multi-match conflict (0 mutations; re-evaluated dynamically if candidates change).
      const item = makeItemResult(thread, "needs_review", {
        customerId: null,
        customerName: null,
        conflictCandidates: match.candidates,
        ...evidence,
        reason: "检测到多位可能匹配的已有客户，已停止自动合并，请人工核对后关联",
      });
      results.push(item);
      continue;
    }

    if (match.kind === "matched") {
      const matchedCustomer = activeCustomers.get(match.customerId)!;
      bindings.push({ threadId: thread.id, customerId: matchedCustomer.id });
      cardsToEnsure.add(matchedCustomer.id);
      touchedCustomerIds.add(matchedCustomer.id);
      const resultIndex = results.length;
      results.push(makeItemResult(thread, "linked", {
        customerId: matchedCustomer.id,
        customerName: matchedCustomer.name,
        ...evidence,
      }));
      pendingPostFill.push({
        thread,
        customerId: matchedCustomer.id,
        baseStatus: "linked",
        batchDigest,
        ...evidence,
        hints,
        resultIndex,
      });
      continue;
    }

    if (match.kind === "disabled_name_conflict") {
      const item = makeItemResult(thread, "unchanged", {
        customerId: null,
        customerName: null,
        ...evidence,
        reason: "存在同名已停用客户，未自动新建",
      });
      results.push(item);
      continue;
    }

    const isWhatsapp = thread.platform === "whatsapp";
    const keys = isWhatsapp ? normalizePhoneKeys(thread.peerPhone) : [];
    const rawName = String(thread.peerName ?? "").trim();
    const candidateName = (rawName || (isWhatsapp ? String(thread.peerPhone ?? "").trim() : "")).slice(0, 120);
    const canCreate = isWhatsapp
      ? keys.length > 0 && Boolean(candidateName)
      : Boolean(rawName) && !/^(?:meta|zalo):/i.test(rawName) && Boolean(thread.hasExtractable);

    if (!canCreate || customers.length >= MAX_WORKSPACE_CUSTOMERS) {
      const reason = customers.length >= MAX_WORKSPACE_CUSTOMERS
        ? `客户总数已达上限（${MAX_WORKSPACE_CUSTOMERS}），未自动新建`
        : "缺少可识别的号码或名称，请手动建档或关联已有客户";
      const item = makeItemResult(thread, "unchanged", {
        customerId: null,
        customerName: null,
        ...evidence,
        reason,
      });
      results.push(item);
      continue;
    }

    const rawPhone = isWhatsapp ? String(thread.peerPhone ?? "").trim().slice(0, 80) : "";
    const created = createCustomer({
      name: candidateName,
      address: "",
      contact: "",
      phone: rawPhone,
      registration: "",
      email: "",
      note: CRM_AUTO_FILING_NOTE,
    });
    customers.push(created);
    activeCustomers.set(created.id, created);
    workspaceCustomersDirty = true;
    bindings.push({ threadId: thread.id, customerId: created.id });
    cardsToEnsure.add(created.id);
    touchedCustomerIds.add(created.id);
    const resultIndex = results.length;
    results.push(makeItemResult(thread, "created", {
      customerId: created.id,
      customerName: created.name,
      ...evidence,
    }));
    pendingPostFill.push({
      thread,
      customerId: created.id,
      baseStatus: "created",
      batchDigest,
      ...evidence,
      hints,
      resultIndex,
    });
  }

  if (workspaceCustomersDirty) {
    await repo.saveCustomers(data, customers);
  }

  const customersNeedingCards = customers.filter(c => cardsToEnsure.has(c.id) && !c.crm);
  if (customersNeedingCards.length) {
    await repo.ensureCards(customersNeedingCards, actor.memberName);
  }

  if (bindings.length) {
    await repo.bindThreads(bindings);
  }
  if (dirtyThreadIds.length) {
    await repo.markThreadsDirty(dirtyThreadIds);
  }

  if (pendingPostFill.length > 0) {
    const crmState = await repo.readCrmState([...touchedCustomerIds]);
    let customerNameMutated = false;

    for (const entry of pendingPostFill) {
      const customer = activeCustomers.get(entry.customerId)!;
      let profile = crmState.profiles.get(entry.customerId);
      const opps = crmState.opportunities.get(entry.customerId) ?? [];
      const primaryOpp = opps.find(o => o.isPrimary);

      if (!profile && !customer.crm) {
        await repo.ensureCards([customer], actor.memberName);
        profile = {
          customerId: customer.id,
          owner: actor.memberName,
          doNotContact: false,
          legacySilentActivate: false,
          stageNeedsConfirm: false,
          version: 1,
        };
        crmState.profiles.set(customer.id, profile);
      }

      const plan = profile
        ? planEmptyFieldFill({
            customer,
            profile,
            primaryOpp,
            confirmedTagLinks: crmState.confirmedTagLinks.get(entry.customerId) ?? [],
            catalog: crmState.catalog,
            humanEdited: crmState.humanEditedIds.has(entry.customerId) || Boolean(customer.crm?.localCrmEdited),
            hints: entry.hints,
            allCustomers: customers,
          })
        : {
            profilePatch: {},
            updatedFields: [],
            protectedFields: [],
            nextCustomerName: null,
            nextStage: null,
            nextOpportunityTitle: null,
            addedTagIds: [],
            summaryEvent: null,
          };

      const evidenceVersion = entry.batchDigest.slice(0, 16);
      const actuallyAddedTags: string[] = [];
      for (const tagId of plan.addedTagIds) {
        const added = await repo.addConfirmedTag(entry.customerId, tagId, evidenceVersion);
        if (added) {
          actuallyAddedTags.push(tagId);
          const list = crmState.confirmedTagLinks.get(entry.customerId) ?? [];
          list.push({
            entityType: "customer",
            entityId: entry.customerId,
            tagId,
            source: "ai",
            acceptance: "confirmed",
            evidenceVersion,
          });
          crmState.confirmedTagLinks.set(entry.customerId, list);
        }
      }

      if (profile && (Object.keys(plan.profilePatch).length > 0 || actuallyAddedTags.length > 0)) {
        const updatedProfile: CrmProfile = {
          ...profile,
          ...plan.profilePatch,
          version: profile.version + 1,
        };
        await repo.saveProfile(updatedProfile);
        crmState.profiles.set(entry.customerId, updatedProfile);
      }

      if (plan.nextCustomerName) {
        const idx = customers.findIndex(c => c.id === entry.customerId);
        if (idx >= 0) {
          const renamed = updateCustomer(customers[idx], { name: plan.nextCustomerName });
          customers[idx] = renamed;
          activeCustomers.set(entry.customerId, renamed);
          customerNameMutated = true;
        }
      }

      if (primaryOpp && (plan.nextStage || plan.nextOpportunityTitle)) {
        const updatedOpp: CrmOpportunity = {
          ...primaryOpp,
          stage: plan.nextStage ?? primaryOpp.stage,
          title: plan.nextOpportunityTitle ?? primaryOpp.title,
          version: primaryOpp.version + 1,
        };
        await repo.saveOpportunity(updatedOpp);
        const oppList = crmState.opportunities.get(entry.customerId) ?? [];
        const oi = oppList.findIndex(o => o.id === primaryOpp.id);
        if (oi >= 0) oppList[oi] = updatedOpp;
      }

      if (plan.summaryEvent) {
        await repo.recordSummaryEvent(
          entry.customerId,
          evidenceVersion,
          request.opId ?? entry.batchDigest.slice(0, 24),
          plan.summaryEvent.summary,
          plan.summaryEvent.detail,
        );
      }

      const enriched = plan.updatedFields.length > 0 || actuallyAddedTags.length > 0;
      const finalStatus: CrmFilingOutcomeStatus =
        entry.baseStatus === "created"
          ? "created"
          : entry.baseStatus === "linked"
            ? "linked"
            : enriched
              ? "enriched"
              : "unchanged";

      const finalItem = makeItemResult(entry.thread, finalStatus, {
        customerId: entry.customerId,
        customerName: activeCustomers.get(entry.customerId)?.name ?? null,
        updatedFields: plan.updatedFields,
        addedTagIds: actuallyAddedTags,
        protectedFields: plan.protectedFields,
        evidenceRefs: entry.evidenceRefs,
        evidenceExcerpts: entry.evidenceExcerpts,
      });
      results[entry.resultIndex] = finalItem;
      await repo.saveBatchReceipt(entry.thread.id, entry.batchDigest, entry.customerId, finalItem);
    }

    if (customerNameMutated) {
      await repo.saveCustomers(data, customers);
    }
  }

  const countStatus = (status: CrmFilingOutcomeStatus) => results.filter(r => r.status === status).length;
  const response: CrmFilingResponse = {
    scopeMode: request.scopeMode,
    authorizedAccounts,
    coverageScope,
    deduplicated: results.length > 0 && allDeduplicated,
    summary: {
      totalThreads: results.length,
      linked: countStatus("linked"),
      created: countStatus("created"),
      enriched: countStatus("enriched"),
      unchanged: countStatus("unchanged"),
      needsReview: countStatus("needs_review"),
    },
    results,
  };

  if (request.opId) {
    await repo.saveOpReceipt(actor.memberId, request.opId, requestHash, response);
  }
  return response;
}

/**
 * PostgreSQL-backed implementation of FilingRepository (runs inside caller's transaction).
 */
export function createPgFilingRepository(c: PoolClient): FilingRepository {
  async function loadMessagesAndMedia(
    threads: Omit<FilingThreadRecord, "messages" | "media">[],
    attachmentEnabled: boolean,
  ): Promise<FilingThreadRecord[]> {
    if (!threads.length) return [];
    const threadIds = threads.map(t => t.id);
    const msgsRes = await c.query<{
      threadId: string;
      id: string;
      direction: "in" | "out";
      body: string;
      editedAt: string | null;
      bodyHash: string;
    }>(
      `SELECT thread_id AS "threadId", id, direction, left(body_text, 1024) AS body,
        edited_at::text AS "editedAt", encode(sha256(convert_to(body_text, 'UTF8')), 'hex') AS "bodyHash"
       FROM (
         SELECT thread_id, id, direction, body_text, edited_at,
           row_number() OVER (PARTITION BY thread_id ORDER BY created_at DESC, id DESC) AS rn
         FROM chat_messages
         WHERE workspace_id=$1 AND thread_id=ANY($2::uuid[]) AND deleted_at IS NULL
           AND msg_type NOT IN ('automated_greeting_message', 'broadcast')
           AND COALESCE(raw_meta->>'broadcast', 'false')<>'true'
           AND (direction='in' OR ack IS NULL OR ack>0)
       ) ranked WHERE rn <= 80 ORDER BY thread_id, rn`,
      [workspaceId, threadIds],
    );
    const msgsByThread = new Map<string, FilingMessageRecord[]>();
    for (const row of msgsRes.rows) {
      const list = msgsByThread.get(row.threadId) ?? [];
      list.push({ id: row.id, direction: row.direction, body: row.body, editedAt: row.editedAt, bodyHash: row.bodyHash });
      msgsByThread.set(row.threadId, list);
    }
    const mediaByThread = new Map<string, FilingMediaRecord[]>();
    if (attachmentEnabled) {
      const mediaRes = await c.query<{
        threadId: string;
        mediaId: string;
        messageId: string;
        filename: string;
        sha256: string;
      }>(
        `SELECT m.thread_id AS "threadId", d.id AS "mediaId", d.message_id AS "messageId",
          d.filename, d.sha256
         FROM chat_media d JOIN chat_messages m ON m.id=d.message_id AND m.workspace_id=d.workspace_id
         WHERE d.workspace_id=$1 AND m.thread_id=ANY($2::uuid[]) AND d.status='uploaded' AND m.deleted_at IS NULL
         ORDER BY d.created_at DESC, d.id DESC LIMIT 120`,
        [workspaceId, threadIds],
      );
      for (const row of mediaRes.rows) {
        const list = mediaByThread.get(row.threadId) ?? [];
        if (list.length < 6) {
          list.push({ mediaId: row.mediaId, messageId: row.messageId, filename: row.filename, sha256: row.sha256 });
          mediaByThread.set(row.threadId, list);
        }
      }
    }
    return threads.map(t => ({
      ...t,
      messages: msgsByThread.get(t.id) ?? [],
      media: attachmentEnabled ? (mediaByThread.get(t.id) ?? []) : [],
    }));
  }

  return {
    async lockOp(actorMemberId, opId) {
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
        `crm-filing-op:${workspaceId}:${actorMemberId}:${opId}`,
      ]);
    },
    async readOpReceipt(actorMemberId, opId) {
      const row = (await c.query<{ request_hash: string; customer_id: string | null; result_json: unknown }>(
        `SELECT request_hash, customer_id, result_json FROM crm_filing_receipts
         WHERE workspace_id=$1 AND receipt_kind='op' AND scope_key=$2`,
        [workspaceId, `${actorMemberId}:${opId}`],
      )).rows[0];
      return row ? { requestHash: row.request_hash, customerId: row.customer_id, result: row.result_json } : null;
    },
    async saveOpReceipt(actorMemberId, opId, requestHash, response) {
      await c.query(
        `INSERT INTO crm_filing_receipts(workspace_id, receipt_kind, scope_key, request_hash, result_json)
         VALUES($1, 'op', $2, $3, $4)
         ON CONFLICT(workspace_id, receipt_kind, scope_key) DO NOTHING`,
        [workspaceId, `${actorMemberId}:${opId}`, requestHash, JSON.stringify(response)],
      );
    },
    async listAccounts() {
      const { rows } = await c.query<FilingAccountRecord>(
        `SELECT w.id AS "accountId", w.member_id AS "memberId", w.status, ${platformSql} AS platform,
          w.label, w.display_phone AS "displayPhone", w.acl_epoch::float8 AS "aclEpoch"
         FROM wa_accounts w WHERE w.workspace_id=$1 ORDER BY w.id`,
        [workspaceId],
      );
      return rows;
    },
    async lockAccounts(accountIds) {
      if (!accountIds.length) return;
      await c.query(
        `SELECT id FROM wa_accounts WHERE workspace_id=$1 AND id=ANY($2::uuid[]) ORDER BY id FOR SHARE`,
        [workspaceId, [...accountIds].sort()],
      );
    },
    async lockThreadKeys(threadIds) {
      for (const tid of [...threadIds].sort()) {
        await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [
          `crm-filing-thread:${workspaceId}:${tid}`,
        ]);
      }
    },
    async loadThreadsByIds(threadIds, attachmentEnabled) {
      if (!threadIds.length) return [];
      const { rows } = await c.query<Omit<FilingThreadRecord, "messages" | "media">>(
        `SELECT t.id, t.wa_account_id AS "accountId", ${platformSql} AS platform,
          t.peer_jid AS "peerJid", t.peer_phone AS "peerPhone", t.peer_name AS "peerName",
          t.is_group AS "isGroup", t.customer_id AS "customerId", t.dirty_since::text AS "dirtySince",
          t.message_count AS "messageCount",
          (SELECT coalesce((j.manifest->>'autoApplied')::boolean, false) FROM crm_extraction_watermarks m
            JOIN crm_extraction_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.last_job_id
            WHERE m.workspace_id=t.workspace_id AND m.wa_account_id=w.id AND m.thread_id=t.id
              AND m.extractor_version='crm-local-v2' AND m.customer_id=t.customer_id
            ORDER BY m.updated_at DESC LIMIT 1) AS "autoApplied",
          (EXISTS(SELECT 1 FROM chat_messages cm WHERE cm.workspace_id=t.workspace_id AND cm.thread_id=t.id
              AND cm.deleted_at IS NULL AND btrim(cm.body_text)<>'')
            OR ($3::boolean AND EXISTS(SELECT 1 FROM chat_messages cm JOIN chat_media md ON md.message_id=cm.id AND md.workspace_id=cm.workspace_id
              WHERE cm.workspace_id=t.workspace_id AND cm.thread_id=t.id AND cm.deleted_at IS NULL AND md.status='uploaded'))) AS "hasExtractable",
          (t.customer_id IS NOT NULL AND (
            NOT EXISTS(SELECT 1 FROM crm_profiles cp WHERE cp.workspace_id=t.workspace_id AND cp.customer_id=t.customer_id AND nullif(btrim(cp.owner),'') IS NOT NULL)
            OR NOT EXISTS(SELECT 1 FROM crm_opportunities co WHERE co.workspace_id=t.workspace_id AND co.customer_id=t.customer_id AND co.is_primary)
          )) AS "needsCardRepair"
         FROM chat_threads t JOIN wa_accounts w ON w.id=t.wa_account_id AND w.workspace_id=t.workspace_id
         WHERE t.workspace_id=$1 AND t.id=ANY($2::uuid[]) ORDER BY t.id FOR UPDATE OF t`,
        [workspaceId, [...threadIds].sort(), attachmentEnabled],
      );
      return loadMessagesAndMedia(rows, attachmentEnabled);
    },
    async loadThreadsByAccounts(accountIds, attachmentEnabled) {
      if (!accountIds.length) return [];
      const { rows } = await c.query<Omit<FilingThreadRecord, "messages" | "media">>(
        `SELECT t.id, t.wa_account_id AS "accountId", ${platformSql} AS platform,
          t.peer_jid AS "peerJid", t.peer_phone AS "peerPhone", t.peer_name AS "peerName",
          t.is_group AS "isGroup", t.customer_id AS "customerId", t.dirty_since::text AS "dirtySince",
          t.message_count AS "messageCount",
          (SELECT coalesce((j.manifest->>'autoApplied')::boolean, false) FROM crm_extraction_watermarks m
            JOIN crm_extraction_jobs j ON j.workspace_id=m.workspace_id AND j.id=m.last_job_id
            WHERE m.workspace_id=t.workspace_id AND m.wa_account_id=w.id AND m.thread_id=t.id
              AND m.extractor_version='crm-local-v2' AND m.customer_id=t.customer_id
            ORDER BY m.updated_at DESC LIMIT 1) AS "autoApplied",
          (EXISTS(SELECT 1 FROM chat_messages cm WHERE cm.workspace_id=t.workspace_id AND cm.thread_id=t.id
              AND cm.deleted_at IS NULL AND btrim(cm.body_text)<>'')
            OR ($3::boolean AND EXISTS(SELECT 1 FROM chat_messages cm JOIN chat_media md ON md.message_id=cm.id AND md.workspace_id=cm.workspace_id
              WHERE cm.workspace_id=t.workspace_id AND cm.thread_id=t.id AND cm.deleted_at IS NULL AND md.status='uploaded'))) AS "hasExtractable",
          (t.customer_id IS NOT NULL AND (
            NOT EXISTS(SELECT 1 FROM crm_profiles cp WHERE cp.workspace_id=t.workspace_id AND cp.customer_id=t.customer_id AND nullif(btrim(cp.owner),'') IS NOT NULL)
            OR NOT EXISTS(SELECT 1 FROM crm_opportunities co WHERE co.workspace_id=t.workspace_id AND co.customer_id=t.customer_id AND co.is_primary)
          )) AS "needsCardRepair"
         FROM chat_threads t JOIN wa_accounts w ON w.id=t.wa_account_id AND w.workspace_id=t.workspace_id
         WHERE t.workspace_id=$1 AND t.wa_account_id=ANY($2::uuid[])
           AND NOT t.is_group AND t.peer_jid NOT LIKE '%@broadcast' AND t.message_count>0
         ORDER BY t.id FOR UPDATE OF t`,
        [workspaceId, [...accountIds].sort(), attachmentEnabled],
      );
      return loadMessagesAndMedia(rows, attachmentEnabled);
    },
    async readBatchReceipt(threadId, batchDigest) {
      const row = (await c.query<{ request_hash: string; customer_id: string | null; result_json: unknown }>(
        `SELECT request_hash, customer_id, result_json FROM crm_filing_receipts
         WHERE workspace_id=$1 AND receipt_kind='batch' AND scope_key=$2`,
        [workspaceId, `${threadId}:${batchDigest}`],
      )).rows[0];
      return row ? { requestHash: row.request_hash, customerId: row.customer_id, result: row.result_json } : null;
    },
    async saveBatchReceipt(threadId, batchDigest, customerId, item) {
      await c.query(
        `INSERT INTO crm_filing_receipts(workspace_id, receipt_kind, scope_key, request_hash, thread_id, customer_id, result_json)
         VALUES($1, 'batch', $2, $3, $4, $5, $6)
         ON CONFLICT(workspace_id, receipt_kind, scope_key) DO UPDATE
           SET customer_id=excluded.customer_id, result_json=excluded.result_json`,
        [workspaceId, `${threadId}:${batchDigest}`, batchDigest, threadId, customerId, JSON.stringify(item)],
      );
    },
    async readCustomerData(lock) {
      const row = (await c.query<{ data: Data }>(
        `SELECT jsonb_build_object('version',1,'company',data->'company',
          'templates','[]'::jsonb,'quotes','[]'::jsonb,'customers',coalesce(data->'customers','[]')) AS data
         FROM workspace_state WHERE workspace_id=$1 AND data IS NOT NULL ${lock ? "FOR UPDATE" : ""}`,
        [workspaceId],
      )).rows[0];
      if (!row?.data) throw new ApiError(409, "工作区数据尚未初始化");
      return row.data;
    },
    async saveCustomers(data, customers) {
      const validated = validateData({ ...data, customers });
      await c.query(
        "UPDATE workspace_state SET revision=revision+1,data=data||$2::jsonb WHERE workspace_id=$1",
        [workspaceId, { customers: validated.customers }],
      );
    },
    async readCrmState(customerIds) {
      const set = new Set(customerIds);
      const { catalog } = await catalogState(c, " FOR SHARE");
      const entities = set.size ? await readEntities(c, set) : { profiles: [], opportunities: [] };
      const profiles = new Map(entities.profiles.map(p => [p.customerId, p]));
      const opportunities = new Map<string, CrmOpportunity[]>();
      for (const opp of entities.opportunities) {
        const list = opportunities.get(opp.customerId) ?? [];
        list.push(opp);
        opportunities.set(opp.customerId, list);
      }
      const confirmedTagLinks = new Map<string, CrmTagLink[]>();
      const humanEditedIds = new Set<string>();
      if (set.size) {
        const linksRes = await c.query<CrmTagLink>(
          `SELECT entity_type AS "entityType", entity_id AS "entityId", tag_id AS "tagId",
            source, acceptance, evidence_version AS "evidenceVersion"
           FROM crm_tag_links WHERE workspace_id=$1 AND entity_type='customer' AND entity_id=ANY($2) AND acceptance='confirmed'`,
          [workspaceId, [...set]],
        );
        for (const link of linksRes.rows) {
          const list = confirmedTagLinks.get(link.entityId) ?? [];
          list.push(link);
          confirmedTagLinks.set(link.entityId, list);
        }
        const editedRes = await c.query<{ customer_id: string }>(
          `SELECT DISTINCT customer_id FROM crm_events
           WHERE workspace_id=$1 AND customer_id=ANY($2) AND actor IS NOT NULL
             AND kind IN ('followup','stage_change','tier_change')`,
          [workspaceId, [...set]],
        );
        for (const row of editedRes.rows) humanEditedIds.add(row.customer_id);
      }
      return { profiles, opportunities, confirmedTagLinks, catalog, humanEditedIds };
    },
    async ensureCards(customers, ownerName) {
      if (!customers.length) return;
      const cards = JSON.stringify(customers.map(({ id, name }) => ({ id, name })));
      await c.query(
        `INSERT INTO crm_profiles(workspace_id,customer_id,owner)
         SELECT $1,id,$3 FROM jsonb_to_recordset($2) AS b(id text) ORDER BY id
         ON CONFLICT (workspace_id,customer_id) DO UPDATE SET owner=excluded.owner,
           version=crm_profiles.version+1,updated_at=now()
         WHERE nullif(btrim(crm_profiles.owner),'') IS NULL`,
        [workspaceId, cards, ownerName],
      );
      await c.query(
        `INSERT INTO crm_opportunities(workspace_id,id,customer_id,title,is_primary,stage,status,version)
         SELECT $1,'opp:'||id,id,name,true,'S1','open',1 FROM jsonb_to_recordset($2) AS b(id text,name text)
         ORDER BY id ON CONFLICT DO NOTHING`,
        [workspaceId, cards],
      );
    },
    async saveProfile(profile) {
      await saveProfile(c, profile);
    },
    async saveOpportunity(opportunity) {
      await saveOpportunity(c, opportunity);
    },
    async addConfirmedTag(customerId, tagId, evidenceVersion) {
      const res = await c.query(
        `INSERT INTO crm_tag_links(workspace_id,entity_type,entity_id,tag_id,source,acceptance,evidence_version)
         VALUES($1,'customer',$2,$3,'ai','confirmed',$4)
         ON CONFLICT (workspace_id,entity_type,entity_id,tag_id) DO NOTHING`,
        [workspaceId, customerId, tagId, evidenceVersion],
      );
      return (res.rowCount ?? 0) > 0;
    },
    async recordSummaryEvent(customerId, evidenceVersion, opId, summary, detail) {
      await c.query(
        `INSERT INTO crm_events(workspace_id,id,customer_id,kind,actor,occurred_at,op_id,visibility,summary,detail)
         VALUES ($1,$2,$3,'chat_summary','CRM 助手',now(),$4,'workspace_shared',$5,$6)
         ON CONFLICT DO NOTHING`,
        [workspaceId, `bot-summary:${customerId}:${evidenceVersion}`, customerId, opId, summary, detail],
      );
    },
    async bindThreads(bindings) {
      if (!bindings.length) return;
      const payload = bindings.map(b => ({ id: b.threadId, customer: b.customerId }));
      await c.query(
        `UPDATE chat_threads t SET customer_id=b.customer,dirty_since=coalesce(t.dirty_since,now()),updated_at=now()
         FROM jsonb_to_recordset($2) AS b(id uuid,customer text)
         WHERE t.workspace_id=$1 AND t.id=b.id AND t.customer_id IS NULL`,
        [workspaceId, JSON.stringify(payload)],
      );
    },
    async markThreadsDirty(threadIds) {
      if (!threadIds.length) return;
      await c.query(
        "UPDATE chat_threads SET dirty_since=now() WHERE workspace_id=$1 AND id=ANY($2::uuid[])",
        [workspaceId, threadIds],
      );
    },
  };
}

export async function validateCrmFilingScopeTx(
  c: PoolClient,
  actor: FilingActor,
  rawRequest: unknown,
): Promise<Pick<CrmFilingResponse, "authorizedAccounts" | "coverageScope">> {
  if (openAccess()) denied();
  const parsed = parseCrmFilingRequest(rawRequest);
  const { authorizedAccounts, coverageScope } = await resolveValidatedFilingScope(
    createPgFilingRepository(c),
    actor,
    parsed,
    actor.attachmentMode === "authorized",
  );
  return { authorizedAccounts, coverageScope };
}

export async function runCrmFilingTx(
  c: PoolClient,
  actor: FilingActor,
  rawRequest: unknown,
): Promise<CrmFilingResponse> {
  if (openAccess()) denied();
  const parsed = parseCrmFilingRequest(rawRequest);
  return executeUnifiedFiling(createPgFilingRepository(c), actor, parsed);
}

export async function runCrmFiling(user: User, rawRequest: unknown): Promise<CrmFilingResponse> {
  if (openAccess()) denied();
  if (process.env.QUOTE_CRM_DISABLED === "1") throw new ApiError(503, "CRM 已停用");
  // External HTTP callers must never forge server-trusted hints (AI confirmed tags or assistant events).
  const parsed = parseCrmFilingRequest(rawRequest, { allowHints: false });
  return store.transaction(async c => {
    const policyRow = (await c.query<{ attachment_mode: "off" | "authorized" }>(
      `SELECT attachment_mode FROM bot_policies WHERE workspace_id=$1 AND owner_member_id=$2 AND kind='crm_daily'`,
      [workspaceId, user.id],
    )).rows[0];
    return executeUnifiedFiling(
      createPgFilingRepository(c),
      {
        memberId: user.id,
        memberName: user.name,
        role: user.role,
        attachmentMode: policyRow?.attachment_mode === "authorized" ? "authorized" : "off",
        allowAdminAllAccounts: true,
      },
      parsed,
    );
  });
}
