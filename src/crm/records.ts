import {CRM_TIERS, CRM_STAGES, uid, type CrmStage, type CrmTier, type Customer, type CustomerCrm} from '../domain.ts';
import type {FeishuCacheRecord} from './feishu-types.ts';

// Keep this order stable. It is part of the saved snapshot signature.
const FEISHU_KEY_TO_RAW = {
  tier: 'tier_code',
  stage: 'stage',
  todoStatus: 'todo_status',
  lastSpeaker: 'last_speaker',
  owner: 'owner',
  silentDays: 'silent_days',
  nextFollowup: 'next_followup',
  lastInteraction: 'last_interaction',
  cityPort: 'city_port',
  volume: 'volume',
  brands: 'brands',
  cycle: 'cycle',
  role: 'role',
  needs: 'needs',
  latestSummary: 'latest_summary',
  nextAction: 'next_action',
  historyLog: 'history_log',
  whatsapp: 'whatsapp',
  whatsappUrl: 'whatsapp_url',
  metaUrl: 'meta_url',
} as const satisfies Partial<Record<keyof CustomerCrm, keyof FeishuCacheRecord>>;
export const FEISHU_CRM_KEYS = Object.keys(FEISHU_KEY_TO_RAW) as (keyof typeof FEISHU_KEY_TO_RAW)[];

export function feishuCrmSignature(crm: CustomerCrm, rawRec?: FeishuCacheRecord): string {
  const payload = FEISHU_CRM_KEYS.map((k) => {
    const rawKey = FEISHU_KEY_TO_RAW[k];
    const present = rawRec ? Object.hasOwn(rawRec, rawKey) : crm[k] !== undefined;
    return [k, present, crm[k] ?? null];
  });
  const raw = JSON.stringify(payload);
  let h1 = 0x811c9dc5;
  let h2 = 0xcbf29ce4;
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch ^ (i & 0xff);
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function feishuRecordToCustomer(rec: FeishuCacheRecord): Customer | null {
  const name = String(rec.customer ?? '').trim();
  if (!name) return null;
  const tier = (CRM_TIERS.includes(String(rec.tier_code) as CrmTier) ? rec.tier_code : 'B') as CrmTier;
  const stage = (CRM_STAGES.includes(rec.stage as CrmStage) ? rec.stage : CRM_STAGES[0]) as CrmStage;
  const crm: CustomerCrm = {
    ...(rec.record_id ? {recordId: rec.record_id} : {}),
    tier,
    stage,
  };
  for (const key of FEISHU_CRM_KEYS) {
    if (key === 'tier' || key === 'stage') continue;
    const value = rec[FEISHU_KEY_TO_RAW[key]];
    if (key === 'silentDays') {
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) crm.silentDays = value;
    } else if (value) {
      Object.assign(crm, {[key]: value});
    }
  }
  crm.feishuSnapshotHash = feishuCrmSignature(crm, rec);
  return {
    id: rec.record_id ? `feishu-${rec.record_id}` : uid(),
    name,
    address: rec.city_port || '',
    contact: name,
    phone: rec.whatsapp || '',
    registration: '',
    email: '',
    note: '',
    disabled: false,
    version: 1,
    updated: rec.updated_at || new Date().toISOString(),
    crm,
  };
}

export const normCustomerKey = (name: string) =>
  name
    .trim()
    .replace(/[ \u3000]+/g, ' ')
    .toLowerCase();

// An empty column in the source clears the previous value. An omitted one leaves it alone.
export function applyFeishuField(
  target: CustomerCrm,
  incoming: CustomerCrm,
  raw: FeishuCacheRecord | undefined,
  key: (typeof FEISHU_CRM_KEYS)[number],
) {
  const value = incoming[key];
  if (value !== undefined && value !== '') {
    Object.assign(target, {[key]: value});
  } else if (raw && Object.hasOwn(raw, FEISHU_KEY_TO_RAW[key])) {
    delete target[key];
  }
}
