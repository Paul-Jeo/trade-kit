/**
 * Shared contract for Vela Bot `core_grants` v2.
 * Zero runtime dependencies: safe for core, server, desktop, and frontend layers.
 */

export const BOT_CORE_MODULE_KEYS = [
  'overview',
  'crm',
  'orders',
  'products',
  'glossary',
  'companies',
  'templates',
  'kb',
  'chat',
  'settings',
  'prospecting',
] as const;

export type BotCoreModuleKey = (typeof BOT_CORE_MODULE_KEYS)[number];
export type BotCoreWriteMode = 'direct' | 'propose';
export type BotCoreModules = Record<BotCoreModuleKey, boolean>;

export const BOT_CORE_LEGACY_MODULE_KEYS = ['chat', 'crm', 'orders', 'products', 'kb'] as const;
export type BotCoreLegacyModuleKey = (typeof BOT_CORE_LEGACY_MODULE_KEYS)[number];

export const BOT_CORE_MAX_ACCOUNT_IDS = 16;
export const BOT_CORE_MAX_COMPANY_IDS = 64;
export const BOT_CORE_MAX_GRANTS_BYTES = 7_800;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export interface BotCoreGrantsV2 {
  schemaVersion: 2;
  enabled: boolean;
  writeMode: BotCoreWriteMode;
  modules: BotCoreModules;
  allowAllAccounts: boolean;
  accountIds: string[];
  allowAllCompanies: boolean;
  companyIds: string[];
  allowAllCustomers: boolean;
  allowProposals: boolean;
}

/** Compatible union shape for legacy and V2 rows during migration. */
export interface BotCoreGrantsInput {
  schemaVersion?: 2;
  enabled: boolean;
  writeMode?: BotCoreWriteMode;
  modules: Record<BotCoreLegacyModuleKey, boolean> & Partial<Record<BotCoreModuleKey, boolean>>;
  allowAllAccounts?: boolean;
  accountIds: string[];
  allowAllCompanies?: boolean;
  companyIds: string[];
  allowAllCustomers: boolean;
  allowProposals: boolean;
}

/** Historical empty/legacy default: keeps old Bots non-escalated until explicitly upgraded. */
export const LEGACY_DEFAULT_BOT_CORE_GRANTS: Readonly<BotCoreGrantsV2> = {
  schemaVersion: 2,
  enabled: false,
  writeMode: 'propose',
  modules: {
    overview: false,
    crm: true,
    orders: true,
    products: true,
    glossary: false,
    companies: false,
    templates: false,
    kb: true,
    chat: true,
    settings: false,
    prospecting: false,
  },
  allowAllAccounts: false,
  accountIds: [],
  allowAllCompanies: false,
  companyIds: [],
  allowAllCustomers: false,
  allowProposals: true,
};

/** Only an explicit "enable all permissions" upgrade includes prospecting. */
export const FULL_ACCESS_BOT_CORE_GRANTS: Readonly<BotCoreGrantsV2> = {
  schemaVersion: 2,
  enabled: true,
  writeMode: 'direct',
  modules: {
    overview: true,
    crm: true,
    orders: true,
    products: true,
    glossary: true,
    companies: true,
    templates: true,
    kb: true,
    chat: true,
    settings: true,
    prospecting: true,
  },
  allowAllAccounts: true,
  accountIds: [],
  allowAllCompanies: true,
  companyIds: [],
  allowAllCustomers: true,
  allowProposals: true,
};

export function cloneBotCoreGrants(grants: Readonly<BotCoreGrantsV2>): BotCoreGrantsV2 {
  return {
    schemaVersion: 2,
    enabled: grants.enabled,
    writeMode: grants.writeMode,
    modules: { ...grants.modules },
    allowAllAccounts: grants.allowAllAccounts,
    accountIds: [...grants.accountIds],
    allowAllCompanies: grants.allowAllCompanies,
    companyIds: [...grants.companyIds],
    allowAllCustomers: grants.allowAllCustomers,
    allowProposals: grants.allowProposals,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanStringList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 128 || FORBIDDEN_KEYS.has(trimmed) || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function utf8Bytes(value: unknown): number {
  const json = JSON.stringify(value);
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(json).length;
  }
  return json.length * 3;
}

/**
 * Safely normalizes DB/API `core_grants` JSON without silently escalating legacy Bots.
 * - Empty/null/{} → LEGACY_DEFAULT_BOT_CORE_GRANTS (enabled=false, writeMode='propose')
 * - Legacy 5-module object (no schemaVersion=2) → keeps explicit values, other modules=false, allowAll*=false, writeMode='propose'
 * - V2 object (schemaVersion=2) → preserves all explicit V2 fields; missing modules default false
 */
export function normalizeBotCoreGrants(raw: unknown): BotCoreGrantsV2 {
  if (!isPlainObject(raw) || Object.keys(raw).length === 0) {
    return cloneBotCoreGrants(LEGACY_DEFAULT_BOT_CORE_GRANTS);
  }

  const rawModules = isPlainObject(raw.modules) ? raw.modules : null;

  if (raw.schemaVersion === 2) {
    const modules = Object.fromEntries(
      BOT_CORE_MODULE_KEYS.map(key => [key, rawModules ? rawModules[key] === true : false]),
    ) as BotCoreModules;
    const allowAllAccounts = raw.allowAllAccounts === true;
    const allowAllCompanies = raw.allowAllCompanies === true;
    const accountIds = allowAllAccounts ? [] : cleanStringList(raw.accountIds).slice(0, BOT_CORE_MAX_ACCOUNT_IDS);
    const companyIds = allowAllCompanies ? [] : cleanStringList(raw.companyIds).slice(0, BOT_CORE_MAX_COMPANY_IDS);
    return {
      schemaVersion: 2,
      enabled: raw.enabled === true,
      writeMode: raw.writeMode === 'direct' ? 'direct' : 'propose',
      modules,
      allowAllAccounts,
      accountIds,
      allowAllCompanies,
      companyIds,
      allowAllCustomers: raw.allowAllCustomers === true,
      allowProposals: raw.allowProposals !== false,
    };
  }

  // Legacy 5-module object: never silently escalate permissions.
  const modules: BotCoreModules = {
    overview: false,
    crm: rawModules ? rawModules.crm === true : true,
    orders: rawModules ? rawModules.orders === true : true,
    products: rawModules ? rawModules.products === true : true,
    glossary: false,
    companies: false,
    templates: false,
    kb: rawModules ? rawModules.kb === true : true,
    chat: rawModules ? rawModules.chat === true : true,
    settings: false,
    prospecting: false,
  };
  return {
    schemaVersion: 2,
    enabled: raw.enabled === true,
    writeMode: 'propose',
    modules,
    allowAllAccounts: false,
    accountIds: cleanStringList(raw.accountIds).slice(0, BOT_CORE_MAX_ACCOUNT_IDS),
    allowAllCompanies: false,
    companyIds: cleanStringList(raw.companyIds).slice(0, BOT_CORE_MAX_COMPANY_IDS),
    allowAllCustomers: raw.allowAllCustomers === true,
    allowProposals: raw.allowProposals !== false,
  };
}

/** True when raw DB JSON is an explicit legacy (pre-V2) grant record (non-empty and no schemaVersion=2). */
export function isLegacyCoreGrantsRecord(raw: unknown): boolean {
  return isPlainObject(raw) && Object.keys(raw).length > 0 && raw.schemaVersion !== 2;
}

const V2_GRANT_KEYS = new Set([
  'schemaVersion',
  'enabled',
  'writeMode',
  'modules',
  'allowAllAccounts',
  'accountIds',
  'allowAllCompanies',
  'companyIds',
  'allowAllCustomers',
  'allowProposals',
]);

const LEGACY_GRANT_KEYS = new Set([
  'enabled',
  'modules',
  'accountIds',
  'companyIds',
  'allowAllCustomers',
  'allowProposals',
]);

function validateIdArray(
  raw: unknown,
  maxLen: number,
  requireUuid: boolean,
  label: string,
): { ok: true; list: string[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: `${label} 必须是数组` };
  if (raw.length > maxLen) return { ok: false, error: `${label} 数量不能超过 ${maxLen}` };
  const seen = new Set<string>();
  const list: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') return { ok: false, error: `${label} 包含无效项` };
    const trimmed = item.trim();
    if (!trimmed || trimmed.length > 128 || /[\x00-\x1f]/.test(trimmed) || FORBIDDEN_KEYS.has(trimmed)) {
      return { ok: false, error: `${label} 包含无效编号` };
    }
    if (requireUuid && !UUID_RE.test(trimmed)) {
      return { ok: false, error: `${label} 包含无效账号 UUID` };
    }
    if (seen.has(trimmed)) return { ok: false, error: `${label} 存在重复编号` };
    seen.add(trimmed);
    list.push(trimmed);
  }
  return { ok: true, list };
}

/**
 * Strictly validates V2 or legacy `coreGrants` write payloads.
 * Rejects unknown keys, contradictory `allowAll* + non-empty IDs`, duplicates, and oversized JSON.
 */
export function validateBotCoreGrants(
  raw: unknown,
): { ok: true; value: BotCoreGrantsV2; isV2: boolean } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: '核心授权配置必须是对象' };
  if (utf8Bytes(raw) > BOT_CORE_MAX_GRANTS_BYTES) {
    return { ok: false, error: '核心授权配置过大，请减少勾选条目后重试' };
  }

  const isV2 = raw.schemaVersion === 2;
  if (raw.schemaVersion !== undefined && raw.schemaVersion !== 2) {
    return { ok: false, error: '不支持的核心授权版本' };
  }

  const allowedKeys = isV2 ? V2_GRANT_KEYS : LEGACY_GRANT_KEYS;
  for (const key of Object.keys(raw)) {
    if (!allowedKeys.has(key)) return { ok: false, error: `核心授权包含未知字段：${key}` };
  }

  if (typeof raw.enabled !== 'boolean') return { ok: false, error: 'enabled 必须是布尔值' };
  if (typeof raw.allowAllCustomers !== 'boolean') return { ok: false, error: 'allowAllCustomers 必须是布尔值' };
  if (typeof raw.allowProposals !== 'boolean') return { ok: false, error: 'allowProposals 必须是布尔值' };

  const accCheck = validateIdArray(raw.accountIds, BOT_CORE_MAX_ACCOUNT_IDS, true, 'accountIds');
  if (!accCheck.ok) return accCheck;
  const cmpCheck = validateIdArray(raw.companyIds, BOT_CORE_MAX_COMPANY_IDS, false, 'companyIds');
  if (!cmpCheck.ok) return cmpCheck;

  if (!isPlainObject(raw.modules)) return { ok: false, error: 'modules 必须是对象' };

  if (isV2) {
    if (raw.writeMode !== 'direct' && raw.writeMode !== 'propose') {
      return { ok: false, error: 'writeMode 仅支持 direct 或 propose' };
    }
    if (typeof raw.allowAllAccounts !== 'boolean') return { ok: false, error: 'allowAllAccounts 必须是布尔值' };
    if (typeof raw.allowAllCompanies !== 'boolean') return { ok: false, error: 'allowAllCompanies 必须是布尔值' };
    if (raw.allowAllAccounts && accCheck.list.length > 0) {
      return { ok: false, error: '开启全部账号时不能同时指定 accountIds' };
    }
    if (raw.allowAllCompanies && cmpCheck.list.length > 0) {
      return { ok: false, error: '开启全部公司时不能同时指定 companyIds' };
    }
    for (const key of Object.keys(raw.modules)) {
      if (!(BOT_CORE_MODULE_KEYS as readonly string[]).includes(key)) {
        return { ok: false, error: `modules 包含未知模块：${key}` };
      }
    }
    const modules = {} as BotCoreModules;
    for (const key of BOT_CORE_MODULE_KEYS) {
      const val = key === 'prospecting' && !Object.hasOwn(raw.modules, key) ? false : raw.modules[key];
      if (typeof val !== 'boolean') return { ok: false, error: `模块开关 ${key} 必须是布尔值` };
      modules[key] = val;
    }
    const value: BotCoreGrantsV2 = {
      schemaVersion: 2,
      enabled: raw.enabled,
      writeMode: raw.writeMode,
      modules,
      allowAllAccounts: raw.allowAllAccounts,
      accountIds: accCheck.list,
      allowAllCompanies: raw.allowAllCompanies,
      companyIds: cmpCheck.list,
      allowAllCustomers: raw.allowAllCustomers,
      allowProposals: raw.allowProposals,
    };
    return { ok: true, value, isV2: true };
  }

  // Legacy 6-key payload
  for (const key of Object.keys(raw.modules)) {
    if (!(BOT_CORE_LEGACY_MODULE_KEYS as readonly string[]).includes(key)) {
      return { ok: false, error: `旧版授权包含未知模块：${key}` };
    }
  }
  for (const key of BOT_CORE_LEGACY_MODULE_KEYS) {
    if (typeof raw.modules[key] !== 'boolean') return { ok: false, error: `模块开关 ${key} 必须是布尔值` };
  }
  const modules: BotCoreModules = {
    overview: false,
    crm: raw.modules.crm as boolean,
    orders: raw.modules.orders as boolean,
    products: raw.modules.products as boolean,
    glossary: false,
    companies: false,
    templates: false,
    kb: raw.modules.kb as boolean,
    chat: raw.modules.chat as boolean,
    settings: false,
    prospecting: false,
  };
  return {
    ok: true,
    isV2: false,
    value: {
      schemaVersion: 2,
      enabled: raw.enabled,
      writeMode: 'propose',
      modules,
      allowAllAccounts: false,
      accountIds: accCheck.list,
      allowAllCompanies: false,
      companyIds: cmpCheck.list,
      allowAllCustomers: raw.allowAllCustomers,
      allowProposals: raw.allowProposals,
    },
  };
}

/**
 * Returns true if switching from `oldRaw` to `next` expands effective privileges.
 * Used by the server to require fresh device proof (`prove(policy, actor)`).
 */
export function botCoreGrantsExpand(oldRaw: unknown, next: BotCoreGrantsV2): boolean {
  if (!next.enabled) return false;
  const old = normalizeBotCoreGrants(oldRaw);
  if (!old.enabled) return true;
  if (next.writeMode === 'direct' && old.writeMode !== 'direct') return true;
  if (next.allowAllAccounts && !old.allowAllAccounts) return true;
  if (next.allowAllCompanies && !old.allowAllCompanies) return true;
  if (next.allowAllCustomers && !old.allowAllCustomers) return true;
  if (next.allowProposals && !old.allowProposals) return true;
  if (BOT_CORE_MODULE_KEYS.some(key => next.modules[key] && !old.modules[key])) return true;
  if (!old.allowAllAccounts && next.accountIds.some(id => !old.accountIds.includes(id))) return true;
  if (!old.allowAllCompanies && next.companyIds.some(id => !old.companyIds.includes(id))) return true;
  return false;
}

export const BOT_PLAN_MAX_DEPTH = 1; // Manager → specialist. Specialists cannot delegate.
export const BOT_PLAN_MAX_BUDGET = 32;
export type BotGrantDenial = 'MEMBER_DENIED' | 'MANAGER_DENIED' | 'SPECIALIST_DENIED' |
  'OBJECT_DENIED' | 'SOURCE_DENIED' | 'BUDGET_EXCEEDED' | 'DEPTH_EXCEEDED';

export interface BotGrantIntersection {
  module: BotCoreModuleKey;
  access: 'read' | 'write';
  memberAllowed: boolean;
  manager: BotCoreGrantsInput | undefined;
  specialist: BotCoreGrantsInput | undefined;
  objectVisible: boolean;
  sourceAllowed: boolean;
  attempts: number;
  budgetLimit: number;
  depth: number;
  maxDepth: number;
}

/** Account lists must already be restricted to active, owned and authorized accounts. */
export function intersectBotGrants(input: BotGrantIntersection):
  {allowed: false; reason: BotGrantDenial} | {allowed: true; grants: BotCoreGrantsV2} {
  const {module, access, attempts, budgetLimit, depth, maxDepth} = input;
  if (input.memberAllowed !== true || !['read', 'write'].includes(access)) return {allowed: false, reason: 'MEMBER_DENIED'};
  const permits = (g: BotCoreGrantsInput) =>
    g.schemaVersion === 2 && g.enabled === true && g.modules?.[module] === true &&
    Array.isArray(g.accountIds) && Array.isArray(g.companyIds) && (access === 'read' || g.writeMode === 'direct');
  const {manager, specialist} = input;
  if (!manager || !permits(manager)) return {allowed: false, reason: 'MANAGER_DENIED'};
  if (!specialist || !permits(specialist)) return {allowed: false, reason: 'SPECIALIST_DENIED'};
  if (input.objectVisible !== true) return {allowed: false, reason: 'OBJECT_DENIED'};
  if (input.sourceAllowed !== true) return {allowed: false, reason: 'SOURCE_DENIED'};
  if (!Number.isSafeInteger(attempts) || attempts < 0 || !Number.isSafeInteger(budgetLimit) ||
      budgetLimit > BOT_PLAN_MAX_BUDGET || attempts >= budgetLimit) return {allowed: false, reason: 'BUDGET_EXCEEDED'};
  if (!Number.isSafeInteger(depth) || depth < 1 || !Number.isSafeInteger(maxDepth) ||
      maxDepth > BOT_PLAN_MAX_DEPTH || depth > maxDepth) return {allowed: false, reason: 'DEPTH_EXCEEDED'};
  const grants = cloneBotCoreGrants(LEGACY_DEFAULT_BOT_CORE_GRANTS);
  grants.enabled = true;
  grants.writeMode = access === 'write' ? 'direct' : 'propose';
  grants.allowProposals = false;
  for (const key of BOT_CORE_MODULE_KEYS) grants.modules[key] = key === module;
  grants.allowAllCustomers = manager.allowAllCustomers === true && specialist.allowAllCustomers === true;
  for (const [all, ids] of [['allowAllAccounts', 'accountIds'], ['allowAllCompanies', 'companyIds']] as const) {
    grants[all] = manager[all] === true && specialist[all] === true;
    grants[ids] = manager[all] === true ? [...specialist[ids]] :
      manager[ids].filter(id => specialist[all] === true || specialist[ids].includes(id));
  }
  return {allowed: true, grants};
}
