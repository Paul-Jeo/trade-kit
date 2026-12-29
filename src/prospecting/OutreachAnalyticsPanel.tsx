import {useState} from 'react';
import {
  ArrowsClockwise,
  ChartBar,
  EnvelopeSimple,
  Warning,
} from '@phosphor-icons/react';
import type {ProspectAnalyticsSummary, ProspectMailbox} from '../prospect-types';
import {Btn, Empty} from '../shared/ui';
import {
  computeAnalyticsBreakdown,
  formatReplyRate,
  formatShanghaiDateTime,
} from './followups-state';
import {mailChannelLabel} from './outreach-send-state';

export interface SyncRepliesNotice {
  kind: 'info' | 'success' | 'danger';
  text: string;
}

export function OutreachAnalyticsPanel({
  analytics,
  analyticsLoading,
  analyticsError,
  mailbox,
  mailboxError,
  syncing,
  syncNotice,
  onSyncReplies,
  onRetryAnalytics,
  onDismissSyncNotice,
  onJumpToOutreach,
  onRecordEventForLead,
}: {
  analytics: ProspectAnalyticsSummary | null;
  analyticsLoading: boolean;
  analyticsError: string;
  mailbox: ProspectMailbox | null;
  mailboxError: string | null;
  syncing: boolean;
  syncNotice: SyncRepliesNotice | null;
  onSyncReplies: () => void;
  onRetryAnalytics: () => void;
  onDismissSyncNotice: () => void;
  onJumpToOutreach: (leadId: string) => void;
  onRecordEventForLead: (leadId: string) => void;
}) {
  const [listTab, setListTab] = useState<'replied' | 'bounced'>('replied');
  const breakdown = analytics ? computeAnalyticsBreakdown(analytics) : null;
  const repliedLeads = analytics?.repliedLeads ?? [];
  const bouncedLeads = analytics?.bouncedLeads ?? [];

  return (
    <section className="prospecting-followups-section" aria-label="触达分析与回信同步">
      <div className="prospecting-section-strip">
        <div className="prospecting-section-strip-title">
          <ChartBar size={15} aria-hidden="true"/>
          <h2>触达分析</h2>
          {mailbox ? (
            <span className="prospecting-mailbox-pill">
              <EnvelopeSimple size={12} aria-hidden="true"/>
              <span>{mailChannelLabel(mailbox.mailChannel)}</span>
              <span className="prospecting-mono">{mailbox.senderEmail}</span>
            </span>
          ) : (
            <span className="prospecting-muted-note">未绑定 Gmail / MCP 邮箱（仅统计与手工登记）</span>
          )}
        </div>

        <div className="prospecting-followups-bar-actions">
          <Btn
            primary={Boolean(mailbox)}
            quiet={!mailbox}
            className="prospecting-sm-btn"
            disabled={!mailbox || syncing}
            title={
              mailbox
                ? `从 ${mailbox.senderEmail} 同步回信与退信事件`
                : '请先绑定 Gmail / MCP 邮箱后同步回信'
            }
            onClick={onSyncReplies}
          >
            <ArrowsClockwise size={13} aria-hidden="true"/>
            {syncing ? '正在同步回信…' : '同步回信与退信'}
          </Btn>
        </div>
      </div>

      {mailboxError && (
        <div className="prospecting-banner is-warn" role="alert">
          <div className="prospecting-banner-lead">
            <Warning size={15} weight="fill" aria-hidden="true"/>
            <span>{mailboxError}</span>
          </div>
        </div>
      )}

      {syncNotice && (
        <div
          className={`prospecting-banner is-${syncNotice.kind === 'danger' ? 'danger' : 'info'}`}
          role={syncNotice.kind === 'danger' ? 'alert' : 'status'}
          data-sync-replies-notice="true"
        >
          <span>{syncNotice.text}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={onDismissSyncNotice}>
            知道了
          </Btn>
        </div>
      )}

      {analyticsError ? (
        <div className="prospecting-banner is-danger" role="alert">
          <span>{analyticsError}</span>
          <Btn quiet className="prospecting-sm-btn" onClick={onRetryAnalytics}>
            重试
          </Btn>
        </div>
      ) : analyticsLoading && !analytics ? (
        <div className="prospecting-state-box" role="status">
          正在统计触达发送与回信指标…
        </div>
      ) : analytics ? (
        <>
          <div className="prospecting-analytics-grid" data-analytics-metrics="true">
            <div className="prospecting-analytics-cell">
              <span className="prospecting-analytics-label">已触达客户</span>
              <strong className="prospecting-analytics-value prospecting-num">
                {analytics.sentCount}
              </strong>
              <span className="prospecting-analytics-sub prospecting-num">
                草稿 {analytics.draftCount} · 活跃潜客 {analytics.totalLeads}
              </span>
            </div>

            <div className="prospecting-analytics-cell">
              <span className="prospecting-analytics-label">送达估计（未退信）</span>
              <strong className="prospecting-analytics-value prospecting-num">
                {analytics.unbouncedCount}
              </strong>
              <span className="prospecting-analytics-sub">排除已确认硬退信</span>
            </div>

            <div className="prospecting-analytics-cell">
              <span className="prospecting-analytics-label">硬退信</span>
              <strong
                className={`prospecting-analytics-value prospecting-num${analytics.bouncedCount > 0 ? ' is-danger' : ''}`}
              >
                {analytics.bouncedCount}
              </strong>
              <span className="prospecting-analytics-sub">
                {analytics.unsubscribedCount > 0
                  ? `退订 / 禁联 ${analytics.unsubscribedCount}`
                  : '自动停发并拦截重发'}
              </span>
            </div>

            <div className="prospecting-analytics-cell">
              <span className="prospecting-analytics-label">已回复</span>
              <strong
                className={`prospecting-analytics-value prospecting-num${analytics.repliedCount > 0 ? ' is-ok' : ''}`}
              >
                {analytics.repliedCount}
              </strong>
              <span className="prospecting-analytics-sub">已回信客户数</span>
            </div>

            <div className="prospecting-analytics-cell">
              <span className="prospecting-analytics-label">回复率</span>
              <strong className="prospecting-analytics-value prospecting-num">
                {formatReplyRate(analytics.replyRate, analytics.sentCount)}
              </strong>
              <span className="prospecting-analytics-sub">已回复 / 已触达</span>
            </div>
          </div>

          {breakdown && analytics.sentCount > 0 && (
            <div className="prospecting-funnel-wrap" aria-label="触达结果分布">
              <div className="prospecting-funnel-track">
                {breakdown.repliedPct > 0 && (
                  <span
                    className="prospecting-funnel-seg is-replied"
                    style={{width: `${breakdown.repliedPct}%`}}
                    title={`已回复 ${analytics.repliedCount}`}
                  />
                )}
                {breakdown.pendingPct > 0 && (
                  <span
                    className="prospecting-funnel-seg is-pending"
                    style={{width: `${breakdown.pendingPct}%`}}
                    title={`待回复 ${Math.max(0, analytics.sentCount - analytics.repliedCount - analytics.bouncedCount)}`}
                  />
                )}
                {breakdown.bouncedPct > 0 && (
                  <span
                    className="prospecting-funnel-seg is-bounced"
                    style={{width: `${breakdown.bouncedPct}%`}}
                    title={`硬退信 ${analytics.bouncedCount}`}
                  />
                )}
              </div>
              <div className="prospecting-funnel-legend prospecting-num">
                <span className="prospecting-legend-item is-replied">
                  已回复 {analytics.repliedCount}
                </span>
                <span className="prospecting-legend-item is-pending">
                  未退信待回 {Math.max(0, analytics.sentCount - analytics.repliedCount - analytics.bouncedCount)}
                </span>
                <span className="prospecting-legend-item is-bounced">
                  硬退信 {analytics.bouncedCount}
                </span>
              </div>
            </div>
          )}

          <div className="prospecting-analytics-lists">
            <div className="prospecting-analytics-list-bar">
              <div className="prospecting-bucket-row" role="group" aria-label="回信与退信客户列表">
                <button
                  type="button"
                  className={`prospecting-bucket-btn${listTab === 'replied' ? ' is-active' : ''}`}
                  aria-pressed={listTab === 'replied'}
                  onClick={() => setListTab('replied')}
                >
                  <span>已回复客户</span>
                  <strong className="prospecting-num">{repliedLeads.length}</strong>
                </button>
                <button
                  type="button"
                  className={`prospecting-bucket-btn${listTab === 'bounced' ? ' is-active' : ''}`}
                  aria-pressed={listTab === 'bounced'}
                  onClick={() => setListTab('bounced')}
                >
                  <span>退信客户</span>
                  <strong className="prospecting-num">{bouncedLeads.length}</strong>
                </button>
              </div>
            </div>

            {listTab === 'replied' ? (
              repliedLeads.length === 0 ? (
                <div className="prospecting-state-box">
                  <Empty title="暂无已回复客户">
                    <p>
                      发出开发信后，点击上方「同步回信与退信」或手工登记客户回信，已回复客户将汇总显示在这里。
                    </p>
                  </Empty>
                </div>
              ) : (
                <div className="prospecting-table-wrap">
                  <table className="prospecting-table" data-analytics-list="replied">
                    <thead>
                      <tr>
                        <th>已回复企业</th>
                        <th>联系邮箱</th>
                        <th>最近回复时间（上海）</th>
                        <th className="prospecting-col-actions">操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {repliedLeads.map(row => (
                        <tr key={row.leadId} data-replied-lead-id={row.leadId}>
                          <td><strong>{row.companyName}</strong></td>
                          <td className="prospecting-mono">{row.contactEmail || '—'}</td>
                          <td className="prospecting-num prospecting-due-cell">
                            {formatShanghaiDateTime(row.repliedAt)}
                          </td>
                          <td className="prospecting-col-actions">
                            <div className="prospecting-row-ops">
                              <Btn
                                quiet
                                className="prospecting-sm-btn"
                                onClick={() => onRecordEventForLead(row.leadId)}
                              >
                                登记结果
                              </Btn>
                              <Btn
                                quiet
                                className="prospecting-sm-btn"
                                onClick={() => onJumpToOutreach(row.leadId)}
                              >
                                查看开发信
                              </Btn>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : bouncedLeads.length === 0 ? (
              <div className="prospecting-state-box">
                <span className="prospecting-muted-note">暂无硬退信客户记录。</span>
              </div>
            ) : (
              <div className="prospecting-table-wrap">
                <table className="prospecting-table" data-analytics-list="bounced">
                  <thead>
                    <tr>
                      <th>退信企业</th>
                      <th>退信邮箱</th>
                      <th>退信时间（上海）</th>
                      <th className="prospecting-col-actions">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bouncedLeads.map(row => (
                      <tr key={row.leadId} data-bounced-lead-id={row.leadId}>
                        <td>
                          <div className="prospecting-followup-company-row">
                            <strong>{row.companyName}</strong>
                            <span className="prospecting-chip is-danger">已拦截重发</span>
                          </div>
                        </td>
                        <td className="prospecting-mono">{row.contactEmail || '—'}</td>
                        <td className="prospecting-num prospecting-due-cell">
                          {formatShanghaiDateTime(row.bouncedAt)}
                        </td>
                        <td className="prospecting-col-actions">
                          <div className="prospecting-row-ops">
                            <Btn
                              quiet
                              className="prospecting-sm-btn"
                              onClick={() => onJumpToOutreach(row.leadId)}
                            >
                              查看开发信
                            </Btn>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      ) : null}
    </section>
  );
}
