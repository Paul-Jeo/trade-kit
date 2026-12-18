import {CRM_STAGES, type CrmFollowupLog, type Customer, type Data} from './domain.ts';
import {
  CRM_ACTIVE_TIERS, CRM_OPPORTUNITY_STAGES, DEFAULT_CRM_TAG_CATALOG, isCrmDate, isCrmInstant,
  type CrmEvent, type CrmOpportunity, type CrmProfile, type CrmQueryFilter,
  type CrmTagDefinition, type CrmTagDimension, type CrmTagLink,
} from './crm-domain.ts';

export const CRM_MIGRATION_VERSION = 'crm-v1';

export type CrmMigrationAnomaly = {
  code: 'missing_stage' | 'unknown_stage' | 'silent_stage_unknown' | 'invalid_archive_time'
    | 'tag_conflict' | 'disabled_tag' | 'ambiguous_customer' | 'missing_customer' | 'unresolved_log_time';
  entityId: string;
  message: string;
  raw: unknown;
};

type Legacy<T> = {source: 'legacy'; raw: T};
type MigratedProfile = CrmProfile & Legacy<Customer> & {disabled: boolean};
type MigratedLog = CrmEvent & Legacy<CrmFollowupLog> & {association: 'id' | 'unique_name' | 'unlinked'};

const nameKey = (name: string) => name.trim().replace(/[ \u3000]+/g, ' ').toLowerCase();
const tagKey = (dimension: CrmTagDimension, text: string) => dimension + ':' + text.trim().toLowerCase();

function indexTags(catalog: readonly CrmTagDefinition[]) {
  const index = new Map<string, CrmTagDefinition | null>();
  function add(tag: CrmTagDefinition) {
    for (const word of [tag.label, ...tag.aliases]) {
      if (!word.trim()) continue;
      const key = tagKey(tag.dimension, word);
      const hit = index.get(key);
      index.set(key, hit === undefined || hit?.id === tag.id ? tag : null);
    }
  }
  catalog.forEach(add);
  return {add, find: (dimension: CrmTagDimension, word: string) => index.get(tagKey(dimension, word))};
}

const openStages = new Map<string, CrmOpportunity['stage']>(
  CRM_OPPORTUNITY_STAGES.map((stage, i) => [CRM_STAGES[i], stage]),
);

export function migrateLegacyCrm(data: Data, opts: {now?: string; catalog?: readonly CrmTagDefinition[]} = {}) {
  const profiles: MigratedProfile[] = [];
  const opportunities: CrmOpportunity[] = [];
  const events: MigratedLog[] = [];
  const tagLinks: CrmTagLink[] = [];
  const anomalies: CrmMigrationAnomaly[] = [];
  const catalog = [...(opts.catalog ?? DEFAULT_CRM_TAG_CATALOG)];
  const tags = indexTags(catalog);
  const ids = new Set(catalog.map(t => t.id));
  const now = opts.now && (isCrmInstant(opts.now) || isCrmDate(opts.now)) ? opts.now : null;
  const customers = data.customers ?? [];
  const byId = new Set(customers.map(c => c.id));
  const byName = new Map<string, string | null>();
  const linkedTags = new Map<string, Set<string>>();
  const ordersByCustomer = new Map<string, Set<string>>();
  for (const quote of data.quotes) {
    const customerId = quote.doc?.customerPick?.customerId;
    if (quote.docType !== 'order' || !customerId) continue;
    const orders = ordersByCustomer.get(customerId) ?? new Set<string>();
    orders.add(quote.id);
    ordersByCustomer.set(customerId, orders);
  }

  function report(code: CrmMigrationAnomaly['code'], entityId: string, message: string, raw: unknown) {
    anomalies.push({code, entityId, message, raw});
  }

  function importedTag(dimension: CrmTagDimension, label: string) {
    const base = 'legacy:' + tagKey(dimension, label);
    let id = base;
    for (let i = 2; ids.has(id); i++) id = base + ':' + i;
    const tag: CrmTagDefinition = {
      id, dimension, label, aliases: [], tone: 'slate', system: false, disabled: false,
    };
    catalog.push(tag);
    ids.add(id);
    tags.add(tag);
    return tag;
  }

  const unclassified = catalog.find(t => t.dimension === 'volume' && t.label === '未分级' && !t.disabled)
    ?? importedTag('volume', '未分级');

  function link(customerId: string, dimension: CrmTagDimension, word?: string) {
    const label = word?.trim();
    if (!label) return;
    let tag = tags.find(dimension, label);
    if (tag === undefined) tag = importedTag(dimension, label);
    if (!tag || tag.disabled) {
      report(tag ? 'disabled_tag' : 'tag_conflict', customerId,
        tag ? '旧标签已停用，需确认归属' : '标签或别名冲突，需确认归属', {dimension, label});
      if (dimension !== 'volume') return;
      tag = unclassified;
    }
    const seen = linkedTags.get(customerId) ?? new Set<string>();
    if (seen.has(tag.id)) return;
    seen.add(tag.id);
    linkedTags.set(customerId, seen);
    tagLinks.push({entityType: 'customer', entityId: customerId, tagId: tag.id,
      source: 'import', acceptance: 'confirmed', evidenceVersion: CRM_MIGRATION_VERSION});
  }

  function linkLabels(customerId: string, dimension: 'interest' | 'role', raw?: string) {
    const seen = new Set<string>();
    for (const label of raw?.split(/[,，、]/) ?? []) {
      const key = label.trim().toLowerCase();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      link(customerId, dimension, label);
    }
  }

  for (const customer of customers) {
    const {id, name, updated, disabled, crm = {}} = customer;
    const key = nameKey(name);
    if (key) byName.set(key, byName.has(key) ? null : id);
    const {tier, stage, owner, nextFollowup, nextAction, cityPort, cycle, needs, latestSummary} = crm;
    const historicalWon = stage === CRM_STAGES[5];
    const legacySilentActivate = stage === CRM_STAGES[6];
    const mapped = stage && openStages.get(stage);
    const stageNeedsConfirm = !mapped && !historicalWon;
    if (legacySilentActivate) {
      report('silent_stage_unknown', id, '旧激活队列未记录原阶段，暂列 S2 待确认', stage);
    } else if (stageNeedsConfirm) {
      report(stage ? 'unknown_stage' : 'missing_stage', id, '旧阶段无法确定，暂列 S1 待确认', stage ?? null);
    }

    let archivedAt: string | undefined;
    if (tier === 'D') {
      if (isCrmInstant(updated) || isCrmDate(updated)) archivedAt = updated;
      else {
        archivedAt = now ?? 'unknown';
        report('invalid_archive_time', id, now ? '归档时间无效，使用迁移时间' : '缺少归档时间及迁移时间', updated);
      }
    }
    profiles.push({
      customerId: id, tier: tier === 'D' ? crm.archivedPrevTier : tier, archivedAt, disabled,
      doNotContact: false, owner, nextFollowup, nextAction, cityPort, cycle, needs, latestSummary,
      legacySilentActivate, stageNeedsConfirm, version: 1, source: 'legacy', raw: structuredClone(customer),
    });
    opportunities.push({
      id: 'legacy:' + id, customerId: id, title: name, isPrimary: true,
      stage: mapped ?? (historicalWon ? 'S5' : legacySilentActivate ? 'S2' : 'S1'),
      status: historicalWon ? 'won' : 'open', historicalWon, wonBasis: historicalWon ? 'legacy' : undefined,
      lossReasonTagIds: [], linkedOrderIds: [...(ordersByCustomer.get(id) ?? [])], nextFollowup, nextAction, version: 1,
    });

    link(id, 'volume', crm.volume?.trim() || '未分级');
    linkLabels(id, 'interest', crm.brands);
    linkLabels(id, 'role', crm.role);
    if (crm.whatsapp?.trim() || crm.whatsappUrl?.trim()) link(id, 'channel', 'WhatsApp');
    if (crm.metaUrl?.trim()) link(id, 'channel', 'Meta');
  }

  let linkedLogs = 0;
  for (const log of data.crmLogs ?? []) {
    const {id, time, customerName, channel, owner, summary, detail} = log;
    const match = log.customerId
      ? byId.has(log.customerId) ? log.customerId : undefined
      : byName.get(nameKey(customerName));
    if (match) {
      linkedLogs++;
      link(match, 'channel', channel);
    } else if (match === null) {
      report('ambiguous_customer', id, '同名客户不唯一，日志未关联', customerName);
    } else {
      report('missing_customer', id, '未找到日志对应客户', log.customerId || customerName);
    }
    const occurredAt = isCrmInstant(time) ? time : null;
    if (!occurredAt) report('unresolved_log_time', id, '时间缺少明确时区或格式不明，保留原文', time);
    events.push({
      id, kind: 'followup', customerId: match ?? undefined, actor: owner, occurredAt, recordedAt: now,
      opId: CRM_MIGRATION_VERSION + ':' + id, evidenceRefs: [{kind: 'legacy_log', id}],
      visibility: 'workspace_shared', summary, detail, channel, source: 'legacy', raw: structuredClone(log),
      association: !match ? 'unlinked' : log.customerId ? 'id' : 'unique_name',
    });
  }

  const disabled = profiles.filter(p => p.disabled).length;
  const archived = profiles.filter(p => !p.disabled && p.archivedAt).length;
  const summary = {
    customers: profiles.length, active: profiles.length - disabled - archived, archived, disabled,
    opportunities: opportunities.length, logs: events.length, linkedLogs, unlinkedLogs: events.length - linkedLogs,
    anomalies: anomalies.length,
  };
  return {version: CRM_MIGRATION_VERSION, profiles, opportunities, catalog, tagLinks, events, anomalies, summary};
}

const views = ['list', 'kanban', 'logs', 'archived'] as const;
const filters = ['all', 'must_reply', 'due_followup', 'tier_a', 'silent_activate'] as const;
const keys = new Set(['view', 'filter', 'stage', 'brand', 'volume', 'owner', 'tier']);

export function parseLegacyCrmUrlParams(params: URLSearchParams | string,
  catalog: readonly CrmTagDefinition[] = DEFAULT_CRM_TAG_CATALOG): CrmQueryFilter {
  const search = typeof params === 'string'
    ? new URLSearchParams(params.split('#')[0].replace(/^(?:https?:\/\/[^/?#]+)?\/customers(?=\?|$)/, ''))
    : params;
  const query: CrmQueryFilter = {};
  const noMatch = {noMatch: true};
  const seen = new Set<string>();
  const tags = indexTags(catalog);
  for (const [key, raw] of search) {
    if (!keys.has(key) || seen.has(key)) return noMatch;
    seen.add(key);
    const value = raw.trim();
    if (!value) continue;
    switch (key) {
      case 'view': {
        const view = views.find(v => v === value);
        if (!view) return noMatch;
        query.view = view;
        break;
      }
      case 'filter':
        query.filter = filters.find(f => f === value);
        if (!query.filter) return noMatch;
        break;
      case 'tier':
        if (value === 'D') break;
        query.tier = CRM_ACTIVE_TIERS.find(t => t === value);
        if (!query.tier) return noMatch;
        break;
      case 'stage':
        if (value === CRM_STAGES[6]) query.legacySilentActivate = true;
        else if (value === CRM_STAGES[5]) query.status = 'won';
        else {
          query.stage = openStages.get(value);
          if (!query.stage) return noMatch;
          query.status = 'open';
          query.stageNeedsConfirm = false;
        }
        break;
      case 'owner':
        query.owner = value;
        break;
      case 'brand':
      case 'volume': {
        const tag = tags.find(key === 'brand' ? 'interest' : 'volume', value);
        if (!tag || tag.disabled) return noMatch;
        (query.tagIds ??= []).push(tag.id);
        break;
      }
    }
  }
  if (search.get('tier')?.trim() === 'D') query.view = 'archived';
  return query;
}
