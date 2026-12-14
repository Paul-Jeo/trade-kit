import type {CustomerCrm} from '../domain.ts';

export type FeishuTransportMode = 'openapi' | 'lark-cli' | 'cache';

export type NormalizedFeishuRecord = {
  record_id: string;
  customer: string;
  tier: string;
  tier_code: string;
  stage: string;
  todo_status: string;
  last_speaker: string;
  owner: string;
  silent_days: number | null;
  next_followup: string;
  last_interaction: string;
  updated_at: string;
  city_port: string;
  volume: string;
  brands: string;
  cycle: string;
  role: string;
  needs: string;
  latest_summary: string;
  next_action: string;
  history_log: string;
  whatsapp: string;
  whatsapp_url: string;
  meta_url: string;
};

export type NormalizedFeishuLog = {
  record_id: string;
  time: string;
  customer: string;
  customer_record_ids?: string[];
  channel: string;
  action_type: string;
  summary: string;
  detail: string;
  owner: string;
};

export type FeishuPullResult = {
  ok: true;
  mode: FeishuTransportMode;
  live: boolean;
  fetchedAt: string;
  records: NormalizedFeishuRecord[];
  logs: NormalizedFeishuLog[];
  logsIncomplete?: boolean;
  stale?: boolean;
  warning?: string;
};

export const FEISHU_BATCH_LIMIT = 200;
export const SYNCABLE_CRM_KEYS = [
  'tier',
  'stage',
  'latestSummary',
  'nextAction',
  'needs',
  'cityPort',
  'whatsapp',
] as const;
export type FeishuRecordPatch = {recordId: string} & Pick<CustomerCrm, (typeof SYNCABLE_CRM_KEYS)[number]>;
export type FeishuPushItem = FeishuRecordPatch & {customerId: string};

// Imported files may omit columns. An absent column must not clear a local edit.
export type FeishuCacheRecord = Partial<Omit<NormalizedFeishuRecord, 'tier'>>;
export type FeishuLogRecord = Partial<NormalizedFeishuLog>;

export type FeishuLogCreate = {
  customerRecordId?: string;
  customerName: string;
  channel: string;
  actionType: string;
  summary: string;
  detail: string;
  owner: string;
};
