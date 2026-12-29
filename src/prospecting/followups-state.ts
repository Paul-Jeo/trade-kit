import {permanentStop} from '../prospect-rules.ts';
import type {
  ContactEvent,
  FollowupQueue,
  LeadSummary,
  ProspectAnalyticsSummary,
  ProspectContactLog,
  ProspectFollowup,
  SyncRepliesResult,
} from '../prospect-types.ts';
import type {BucketTone} from './prospecting-state.ts';

export type FollowupQueueItem = FollowupQueue['followups'][number];

export interface ContactEventMeta {
  kind: ContactEvent;
  label: string;
  tone: BucketTone;
  permanent: boolean;
  effect: string;
}

export const CONTACT_EVENT_META: readonly ContactEventMeta[] = [
  {
    kind: 'replied',
    label: '已回信',
    tone: 'ok',
    permanent: false,
    effect: '自动停止该潜客尚未到期的 +3 / +7 跟进提醒。',
  },
  {
    kind: 'bounced',
    label: '硬退信',
    tone: 'danger',
    permanent: false,
    effect: '自动停止关联邮箱的后续跟进，并在发前门禁中拦截该邮箱。',
  },
  {
    kind: 'out_of_office',
    label: '休假自动回复',
    tone: 'warn',
    permanent: false,
    effect: '暂停当前排期跟进，避免对方休假期间重复发送。',
  },
  {
    kind: 'unsubscribed',
    label: '退订',
    tone: 'danger',
    permanent: true,
    effect: '将永久写入获客与 CRM 双向禁联名单且不可静默解除。',
  },
  {
    kind: 'refused',
    label: '明确拒联',
    tone: 'danger',
    permanent: true,
    effect: '将永久写入获客与 CRM 双向禁联名单且不可静默解除。',
  },
];

export const PERMANENT_DNC_WARNING =
  '将永久写入获客与 CRM 双向禁联名单且不可静默解除，所有未到期跟进与未发草稿将立即停发或失效。';

export function isPermanentDncEvent(eventKind: ContactEvent): boolean {
  return permanentStop(eventKind);
}

export function contactEventMeta(kind: ContactEvent): ContactEventMeta {
  return CONTACT_EVENT_META.find(item => item.kind === kind) ?? CONTACT_EVENT_META[0];
}

export function contactLogKindMeta(kind: ProspectContactLog['eventKind']): {
  label: string;
  tone: BucketTone;
} {
  if (kind === 'manual_first_touch') {
    return {label: '已手工联系', tone: 'info'};
  }
  if (kind === 'auto_sent') return {label: '邮件已发送', tone: 'info'};
  const meta = contactEventMeta(kind);
  return {label: meta.label, tone: meta.tone};
}

export function followupStepLabel(stepKind: ProspectFollowup['stepKind']): string {
  return stepKind === 'day_3' ? 'D+3 工作日' : 'D+7 工作日';
}

export function followupStatusMeta(
  status: ProspectFollowup['status'],
  options: {stopped?: boolean; dnc?: boolean} = {},
): {label: '待跟进' | '已完成' | '已停发' | '禁联拦截'; tone: BucketTone} {
  if (status === 'blocked_dnc' || (status === 'scheduled' && options.stopped && options.dnc)) {
    return {label: '禁联拦截', tone: 'danger'};
  }
  if (status === 'cancelled' || (status === 'scheduled' && options.stopped)) {
    return {label: '已停发', tone: 'warn'};
  }
  if (status === 'completed') {
    return {label: '已完成', tone: 'ok'};
  }
  return {label: '待跟进', tone: 'info'};
}

export function canResolveFollowupItem(item: Pick<FollowupQueueItem, 'status' | 'stopped'>): boolean {
  return item.status === 'scheduled' && !item.stopped;
}

const shanghaiFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

export function formatShanghaiDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  const parts = shanghaiFormatter.formatToParts(new Date(ms));
  const pick = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find(part => part.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')} ${pick('hour')}:${pick('minute')}`;
}

export type FollowupFilter = 'all' | 'scheduled' | 'completed' | 'stopped';

export interface FollowupQueueSummary {
  total: number;
  scheduled: number;
  completed: number;
  stopped: number;
  blockedDnc: number;
}

export function summarizeFollowupQueue(items: readonly FollowupQueueItem[]): FollowupQueueSummary {
  let scheduled = 0;
  let completed = 0;
  let stopped = 0;
  let blockedDnc = 0;
  for (const item of items) {
    if (item.status === 'completed') {
      completed++;
    } else if (item.status === 'blocked_dnc' || (item.status === 'scheduled' && item.stopped && item.lead.dnc)) {
      stopped++;
      blockedDnc++;
    } else if (item.status === 'cancelled' || item.stopped) {
      stopped++;
    } else {
      scheduled++;
    }
  }
  return {total: items.length, scheduled, completed, stopped, blockedDnc};
}

export function filterFollowupItems(
  items: readonly FollowupQueueItem[],
  filter: FollowupFilter,
): FollowupQueueItem[] {
  if (filter === 'all') return [...items];
  if (filter === 'scheduled') {
    return items.filter(item => item.status === 'scheduled' && !item.stopped);
  }
  if (filter === 'completed') {
    return items.filter(item => item.status === 'completed');
  }
  return items.filter(
    item => item.status === 'cancelled' || item.status === 'blocked_dnc' || item.stopped,
  );
}

export function permanentDncConfirmationKey(leadId: string, eventKind: ContactEvent): string | null {
  const cleanLeadId = leadId.trim();
  if (!cleanLeadId || !isPermanentDncEvent(eventKind)) return null;
  return `${cleanLeadId}:${eventKind}`;
}

export function isPermanentDncConfirmed({
  leadId,
  eventKind,
  confirmedDncKey,
}: {
  leadId: string;
  eventKind: ContactEvent;
  confirmedDncKey: string | null;
}): boolean {
  const expected = permanentDncConfirmationKey(leadId, eventKind);
  return expected !== null && confirmedDncKey === expected;
}

export function canSubmitContactEvent({
  leadId,
  eventKind,
  confirmedDncKey,
  submitting,
}: {
  leadId: string;
  eventKind: ContactEvent;
  confirmedDncKey: string | null;
  submitting: boolean;
}): boolean {
  if (submitting || !leadId.trim()) return false;
  if (isPermanentDncEvent(eventKind)) {
    return isPermanentDncConfirmed({leadId, eventKind, confirmedDncKey});
  }
  return true;
}

export function buildFollowupLeadOptions(
  followups: readonly FollowupQueueItem[],
  leads: readonly LeadSummary[],
): LeadSummary[] {
  const byId = new Map<string, LeadSummary>();
  for (const item of followups) {
    byId.set(item.lead.id, item.lead);
  }
  for (const lead of leads) {
    if (!byId.has(lead.id)) {
      byId.set(lead.id, lead);
    }
  }
  return [...byId.values()];
}

export function formatReplyRate(rate: number, sentCount: number): string {
  if (sentCount <= 0 || !Number.isFinite(rate) || rate < 0) return '—';
  const pct = Math.min(100, Math.max(0, rate * 100));
  const rounded = Math.round(pct * 10) / 10;
  return Number.isInteger(rounded) ? `${rounded}%` : `${rounded.toFixed(1)}%`;
}

export interface AnalyticsBreakdown {
  repliedPct: number;
  bouncedPct: number;
  pendingPct: number;
}

export function computeAnalyticsBreakdown(
  analytics: Pick<ProspectAnalyticsSummary, 'sentCount' | 'repliedCount' | 'bouncedCount' | 'unbouncedCount'>,
): AnalyticsBreakdown {
  const sent = analytics.sentCount;
  if (sent <= 0) return {repliedPct: 0, bouncedPct: 0, pendingPct: 0};
  const replied = Math.min(sent, Math.max(0, analytics.repliedCount));
  const bounced = Math.min(sent - replied, Math.max(0, analytics.bouncedCount));
  const pending = Math.max(0, sent - replied - bounced);
  return {
    repliedPct: (replied / sent) * 100,
    bouncedPct: (bounced / sent) * 100,
    pendingPct: (pending / sent) * 100,
  };
}

export function formatSyncRepliesFeedback(result: SyncRepliesResult): string {
  if (result.syncedCount === 0) {
    return result.skippedCount > 0
      ? `回信同步完成：暂未发现新的回信或退信事件（已忽略 ${result.skippedCount} 条重复或无关记录）`
      : '回信同步完成：暂未发现新的回信或退信事件';
  }
  const parts = [`回信 ${result.repliedCount} 条`, `退信 ${result.bouncedCount} 条`];
  if (result.skippedCount > 0) parts.push(`忽略 ${result.skippedCount} 条`);
  return `回信同步完成：新增 ${result.syncedCount} 条事件（${parts.join('，')}）`;
}
