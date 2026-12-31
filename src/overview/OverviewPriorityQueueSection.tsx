import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { ChatPlatform } from '../chat-types';
import { CRM_STAGE_LABELS, type CrmTagTone } from '../crm-domain';
import {
  buildOverviewActionTarget,
  computeOverviewPriorityCounts,
  normalizeAttachmentAssetIds,
  type OverviewPriorityAction,
  type OverviewPriorityKind,
  type OverviewPriorityQueue,
} from '../overview-domain';
import { LinearImageIcon, LinearNextIcon } from '../shared/LinearIcons';
import { Btn, Empty } from '../shared/ui';
import { dispatchOverviewActionJump, dispatchOverviewChatJump } from './priority-send-adapter';

type FilterKey = 'all' | OverviewPriorityKind;

const KIND_META: Readonly<Record<OverviewPriorityKind, { label: string; shortLabel: string; tone: CrmTagTone }>> = {
  reply: { label: '必回', shortLabel: '必回', tone: 'rose' },
  followup: { label: '到期跟进', shortLabel: '到期跟进', tone: 'amber' },
  stalled_opportunity: { label: '商机阶段停滞预警', shortLabel: '阶段停滞', tone: 'orange' },
  repurchase: { label: '老客复购雷达', shortLabel: '复购雷达', tone: 'teal' },
  pending_draft: { label: '待审主动草稿', shortLabel: '待审草稿', tone: 'indigo' },
};

const FILTER_OPTIONS: readonly { key: FilterKey; label: string; tone?: CrmTagTone }[] = [
  { key: 'all', label: '全部' },
  { key: 'reply', label: '必回', tone: 'rose' },
  { key: 'followup', label: '到期跟进', tone: 'amber' },
  { key: 'stalled_opportunity', label: '商机阶段停滞预警', tone: 'orange' },
  { key: 'repurchase', label: '老客复购雷达', tone: 'teal' },
  { key: 'pending_draft', label: '待审主动草稿', tone: 'indigo' },
];

const PLATFORM_LABELS: Readonly<Record<ChatPlatform, string>> = {
  whatsapp: 'WhatsApp',
  zalo: 'Zalo',
  meta: 'Meta',
};

type Props = {
  queue: OverviewPriorityQueue | null;
  loading: boolean;
  error: string;
  onRetry: () => void;
};

export function OverviewPriorityQueueSection({ queue, loading, error, onRetry }: Props) {
  const navigate = useNavigate();
  const [activeFilter, setActiveFilter] = useState<FilterKey>('all');

  const allItems = queue?.items ?? [];
  const counts = useMemo(
    () => queue?.counts ?? computeOverviewPriorityCounts(allItems),
    [queue?.counts, allItems],
  );
  const visibleItems = useMemo(
    () => (activeFilter === 'all' ? allItems : allItems.filter(item => item.kind === activeFilter)),
    [allItems, activeFilter],
  );

  function handlePrimaryJump(item: OverviewPriorityAction) {
    const { target, state } = dispatchOverviewActionJump(item);
    navigate(target.href, { state });
  }

  function handleOpenConversation(item: OverviewPriorityAction) {
    const { href, state } = dispatchOverviewChatJump(item);
    navigate(href, { state });
  }

  return (
    <section
      className="ov-section ov-pq-section"
      aria-labelledby="ov-pq-heading"
      data-testid="overview-priority-queue"
    >
      <header className="ov-section-head ov-pq-head">
        <div className="ov-section-title-group">
          <h2 id="ov-pq-heading">今日 AI 优先行动队列</h2>
          <span className="ov-section-note" aria-label={`共 ${counts.all} 项优先行动`}>
            {loading && !queue ? '—' : counts.all}
          </span>
        </div>
        <div className="ov-pq-filters" role="tablist" aria-label="按优先类别筛选">
          {FILTER_OPTIONS.map(opt => {
            const count = opt.key === 'all' ? counts.all : counts[opt.key];
            const selected = activeFilter === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                role="tab"
                aria-selected={selected}
                className={`ov-pq-filter${selected ? ' is-active' : ''}`}
                onClick={() => setActiveFilter(opt.key)}
              >
                {opt.tone && <span className={`crm-dot is-${opt.tone}`} aria-hidden="true" />}
                <span>{opt.label}</span>
                <span className="ov-pq-filter-count">{loading && !queue ? '—' : count}</span>
              </button>
            );
          })}
        </div>
      </header>

      {error && !queue ? (
        <div className="ov-crm-notice" role="alert">
          <span>今日优先行动队列暂时无法加载：{error}</span>
          <Btn quiet onClick={onRetry}>重试</Btn>
        </div>
      ) : loading && !queue ? (
        <p className="ov-muted-empty">正在整理今日优先行动…</p>
      ) : !allItems.length ? (
        <div className="ov-empty-wrap">
          <Empty title="今日暂无待处理的优先行动" variant="tray" />
        </div>
      ) : !visibleItems.length ? (
        <div className="ov-pq-empty-filter">
          <span>当前分类暂无待处理项</span>
          <Btn quiet onClick={() => setActiveFilter('all')}>查看全部</Btn>
        </div>
      ) : (
        <ul className="ov-pq-list">
          {visibleItems.map(item => {
            const meta = KIND_META[item.kind];
            const target = buildOverviewActionTarget(item);
            const attachmentIds = normalizeAttachmentAssetIds(target.sendAdapter.attachmentAssetIds);
            const resolvedAttachments = target.sendAdapter.attachments.length
              ? target.sendAdapter.attachments
              : attachmentIds.map(assetId => ({
                  assetId,
                  title: '附件素材',
                  filename: assetId,
                  previewUrl: null,
                }));
            const blockedAttachmentCount = target.sendAdapter.blockedAttachmentCount ?? item.blockedAttachmentCount ?? 0;
            const contextParts = [
              item.companyName,
              item.tier ? `${item.tier} 档` : '',
              item.stage ? `${item.stage} ${CRM_STAGE_LABELS[item.stage]}` : '',
              item.platform ? PLATFORM_LABELS[item.platform] : '',
              item.owner,
            ].filter(Boolean);

            return (
              <li key={item.id} className="ov-pq-row" data-priority-kind={item.kind}>
                <div className="ov-pq-main">
                  <div className="ov-pq-top">
                    <span className={`crm-pill is-${meta.tone}`}>{meta.label}</span>
                    <button
                      type="button"
                      className="ov-owner-link ov-pq-customer"
                      onClick={() => navigate(`/customers?customer=${encodeURIComponent(item.customerId)}`)}
                    >
                      {item.customerName}
                    </button>
                    {contextParts.length > 0 && (
                      <span className="ov-pq-context">{contextParts.join(' · ')}</span>
                    )}
                  </div>
                  <p className="ov-pq-reason">{item.reason}</p>
                  {item.nextAction && item.nextAction !== item.reason && (
                    <p className="ov-pq-next">{item.nextAction}</p>
                  )}
                  {(attachmentIds.length > 0 || blockedAttachmentCount > 0) && (
                    <div
                      className="ov-pq-attachments"
                      data-attachment-count={attachmentIds.length}
                      data-attachment-ids={attachmentIds.join(',')}
                      data-blocked-attachment-count={blockedAttachmentCount}
                    >
                      {resolvedAttachments.slice(0, 3).map(att => (
                        <span key={att.assetId} className="ov-pq-thumb-chip" title={att.filename || att.title}>
                          {att.previewUrl ? (
                            <img
                              className="ov-pq-thumb-img"
                              src={att.previewUrl}
                              alt={att.title || att.filename}
                              width={24}
                              height={24}
                              loading="lazy"
                            />
                          ) : (
                            <span className="ov-pq-thumb-fallback" aria-hidden="true">
                              <LinearImageIcon size={14} />
                            </span>
                          )}
                          <span className="ov-pq-thumb-name">{att.title}</span>
                        </span>
                      ))}
                      {attachmentIds.length > 0 && (
                        <span className="ov-pq-attach-badge">
                          共 {attachmentIds.length} 项附件
                        </span>
                      )}
                      {blockedAttachmentCount > 0 && (
                        <span className="ov-pq-blocked-badge">
                          已拦截 {blockedAttachmentCount} 项禁发素材
                        </span>
                      )}
                    </div>
                  )}
                </div>
                <div className="ov-pq-actions">
                  {item.kind === 'pending_draft' && item.threadId && (
                    <button
                      type="button"
                      className="btn quiet ov-pq-sub-btn"
                      onClick={() => handleOpenConversation(item)}
                    >
                      打开会话
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn ov-pq-jump-btn"
                    onClick={() => handlePrimaryJump(item)}
                  >
                    <span>{target.actionLabel}</span>
                    <LinearNextIcon size={14} />
                  </button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
