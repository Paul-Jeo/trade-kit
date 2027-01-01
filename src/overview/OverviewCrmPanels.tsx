import {useState} from 'react';
import {Link} from 'react-router-dom';
import type {CrmTagTone} from '../crm-domain';
import {CRM_BOARD_COLUMNS} from '../shared/crm-view-model';
import {LinearChevronRightIcon} from '../shared/LinearIcons';
import type {OverviewBi} from './overview-metrics';
import {customerPrimaryStageLabel, type OverviewCrmTab} from './overview-view';

const TONE_BAR_VAR: Record<CrmTagTone, string> = {
  sky: 'var(--tone-sky-bar)',
  indigo: 'var(--tone-indigo-bar)',
  amber: 'var(--tone-amber-bar)',
  orange: 'var(--tone-orange-bar)',
  rose: 'var(--tone-rose-bar)',
  emerald: 'var(--tone-emerald-bar)',
  violet: 'var(--tone-violet-bar)',
  teal: 'var(--tone-teal-bar)',
  slate: 'var(--tone-slate-bar)',
};

const EMPTY_STAGES = CRM_BOARD_COLUMNS.map(col => ({
  key: col.key,
  label: col.label,
  tone: col.tone,
  count: 0,
}));

interface OverviewCrmPanelsProps {
  bi: OverviewBi;
  crmTab: OverviewCrmTab;
  onCrmTabChange: (tab: OverviewCrmTab) => void;
  drillTo: (params: Record<string, string>, view?: 'list' | 'kanban') => void;
  drillUrl: (params: Record<string, string>, view?: 'list' | 'kanban') => string;
}

export function OverviewCrmPanels({
  bi,
  crmTab,
  onCrmTabChange,
  drillTo,
  drillUrl,
}: OverviewCrmPanelsProps) {
  const [hoveredVol, setHoveredVol] = useState<number | null>(null);
  const crm = bi.crm;

  const stageRows = crm ? crm.byStage : EMPTY_STAGES;
  const maxStage = Math.max(1, ...stageRows.map(s => s.count));

  const volRows = crm ? crm.byVolume : [];
  const volTotal = crm ? crm.totalActive : 0;
  let offset = 0;
  const slices = volRows.map((v, i) => {
    const len = volTotal > 0 ? (100 * v.count) / volTotal : 0;
    const dash = Math.max(0, len - 0.85);
    const seg = {
      ...v,
      index: i,
      color: TONE_BAR_VAR[v.tone] ?? 'var(--tone-slate-bar)',
      pct: volTotal > 0 ? Math.round(len) : 0,
      dashArray: `${dash.toFixed(2)} ${(100 - dash).toFixed(2)}`,
      dashOffset: (-offset).toFixed(2),
      hasLen: len > 0,
    };
    offset += len;
    return seg;
  });

  const popularTags = crm ? crm.byPopularTag.slice(0, 6) : [];
  const maxTag = Math.max(1, ...popularTags.map(t => t.count));

  const activeSlice = hoveredVol !== null ? slices[hoveredVol] : null;
  const ringCount = activeSlice ? activeSlice.count : volTotal;
  const ringLabel = activeSlice ? activeSlice.label : '活跃客户';

  return (
    <div className="ov-grid">
      <section className="ov-box" aria-labelledby="ov-stage-heading">
        <div className="ov-section-head">
          <div className="ov-row">
            <h2 id="ov-stage-heading">商机阶段</h2>
            <span className="ov-count">{crm ? `${crm.boardOpportunities} 个` : '—'}</span>
          </div>
          <Link className="ov-link" to={drillUrl({}, 'kanban')}>
            商机看板
            <LinearChevronRightIcon size={14}/>
          </Link>
        </div>
        <div className="ov-stages">
          {stageRows.map(s => {
            const pct = s.count > 0 ? Math.max(4, Math.round((s.count / maxStage) * 100)) : 0;
            const color = TONE_BAR_VAR[s.tone] ?? 'var(--brand)';
            return (
              <button
                type="button"
                key={s.key}
                className="ov-stage"
                aria-label={`${s.label} ${s.count} 个商机`}
                onClick={() => drillTo({stage: s.key}, 'kanban')}
              >
                <span className="ov-stage-label-text">{s.label}</span>
                <span className="ov-rail" aria-hidden="true">
                  <span style={{width: `${pct}%`, background: color}}/>
                </span>
                <b>{s.count}</b>
              </button>
            );
          })}
        </div>
      </section>

      <section className="ov-box" aria-labelledby="ov-dist-heading">
        <div className="ov-section-head">
          <div className="ov-row">
            <h2 id="ov-dist-heading">客户分布</h2>
          </div>
          <div className="ov-tabset" role="group" aria-label="客户分布维度">
            <button
              type="button"
              aria-pressed={crmTab === 'volume'}
              onClick={() => onCrmTabChange('volume')}
            >
              体量
            </button>
            <button
              type="button"
              aria-pressed={crmTab === 'tags'}
              onClick={() => onCrmTabChange('tags')}
            >
              热门标签
            </button>
          </div>
        </div>

        {crmTab === 'volume' ? (
          !volRows.length ? (
            <p className="ov-empty-inline">{crm ? '当前范围暂无活跃客户' : '客户数据暂不可用'}</p>
          ) : (
            <div className="ov-volume">
              <div className="ov-donut">
                <svg
                  viewBox="0 0 172 172"
                  className="ov-value-fill"
                  role="img"
                  aria-label={`按客户体量划分，共 ${volTotal} 位活跃客户`}
                >
                  <circle cx={86} cy={86} r={70} fill="none" stroke="var(--surface-2)" strokeWidth={19}/>
                  {slices.map(seg => seg.hasLen && (
                    <circle
                      key={seg.tagId}
                      cx={86}
                      cy={86}
                      r={70}
                      fill="none"
                      stroke={seg.color}
                      strokeWidth={hoveredVol === seg.index ? 23 : 19}
                      opacity={hoveredVol === null || hoveredVol === seg.index ? 1 : 0.4}
                      strokeDasharray={seg.dashArray}
                      strokeDashoffset={seg.dashOffset}
                      pathLength={100}
                      onPointerEnter={() => setHoveredVol(seg.index)}
                      onPointerLeave={() => setHoveredVol(null)}
                      onClick={() => drillTo({tag: seg.tagId})}
                    >
                      <title>{`${seg.label} ${seg.count} 位 (${seg.pct}%)`}</title>
                    </circle>
                  ))}
                </svg>
                <div className="ov-inside" aria-hidden="true">
                  <strong>{ringCount}</strong>
                  <span className="ov-dim">{ringLabel}</span>
                </div>
              </div>

              <div className="ov-vol-legend">
                {slices.map(seg => (
                  <button
                    type="button"
                    key={seg.tagId}
                    className="ov-volrow"
                    onPointerEnter={() => setHoveredVol(seg.index)}
                    onPointerLeave={() => setHoveredVol(null)}
                    onFocus={() => setHoveredVol(seg.index)}
                    onBlur={() => setHoveredVol(null)}
                    onClick={() => drillTo({tag: seg.tagId})}
                  >
                    <span className="ov-key">
                      <i className="ov-swatch" style={{background: seg.color}}/>
                      {seg.label}
                    </span>
                    <b>{seg.count}</b>
                    <span className="ov-dim">{seg.pct}%</span>
                  </button>
                ))}
              </div>
            </div>
          )
        ) : !popularTags.length ? (
          <p className="ov-empty-inline">{crm ? '当前范围暂无热门标签' : '客户数据暂不可用'}</p>
        ) : (
          <div className="ov-stages">
            {popularTags.map(tag => {
              const pct = Math.max(5, Math.round((tag.count / maxTag) * 100));
              const color = TONE_BAR_VAR[tag.tone] ?? 'var(--brand)';
              return (
                <button
                  type="button"
                  key={tag.tagId}
                  className="ov-stage"
                  aria-label={`${tag.label} ${tag.count} 位`}
                  onClick={() => drillTo({tag: tag.tagId})}
                >
                  <span className="ov-stage-label-text">{tag.label}</span>
                  <span className="ov-rail" aria-hidden="true">
                    <span style={{width: `${pct}%`, background: color}}/>
                  </span>
                  <b>{tag.count}</b>
                </button>
              );
            })}
          </div>
        )}
      </section>

      <section className="ov-box" aria-labelledby="ov-owner-heading">
        <div className="ov-section-head">
          <div className="ov-row">
            <h2 id="ov-owner-heading">{bi.scope === 'mine' ? '到期跟进' : '团队跟进'}</h2>
            <span className="ov-count">
              {crm
                ? (bi.scope === 'mine' ? `${crm.dueFollowup} 人` : `${crm.byOwner.length} 位成员`)
                : '—'}
            </span>
          </div>
          <Link
            className="ov-link"
            to={bi.scope === 'mine' ? drillUrl({filter: 'due_followup'}) : drillUrl({})}
          >
            {bi.scope === 'mine' ? '查看全部' : '客户列表'}
            <LinearChevronRightIcon size={14}/>
          </Link>
        </div>

        {bi.scope === 'mine' ? (
          !crm || !crm.dueCustomers.length ? (
            <p className="ov-empty-inline">{crm ? '当前没有到期跟进客户' : '客户数据暂不可用'}</p>
          ) : (
            <div className="ov-due-list">
              {crm.dueCustomers.slice(0, 3).map(c => (
                <Link
                  key={c.customerId}
                  className="ov-task"
                  to={`/customers?customer=${encodeURIComponent(c.customerId)}`}
                >
                  <b>{c.name || '未命名客户'}</b>
                  <span className="ov-attention">到期跟进</span>
                  <span className="ov-dim">
                    {[c.owners.join('、') || '未分配', c.tags[0]?.label].filter(Boolean).join(' · ')}
                  </span>
                  <span className="ov-dim">{customerPrimaryStageLabel(crm, c.customerId)}</span>
                </Link>
              ))}
            </div>
          )
        ) : !crm || !crm.byOwner.length ? (
          <p className="ov-empty-inline">{crm ? '当前没有活跃客户归属记录' : '客户数据暂不可用'}</p>
        ) : (
          <div className="ov-tablegrid">
            <div className="ov-trow ov-th">
              <span>跟进人</span>
              <span>活跃客户</span>
              <span>待回复</span>
              <span>到期跟进</span>
            </div>
            {crm.byOwner.slice(0, 6).map(o => (
              <button
                type="button"
                key={o.label}
                className="ov-trow"
                onClick={() => drillTo({owner: o.label})}
              >
                <span className="ov-ell">{o.label}</span>
                <span>{o.count}</span>
                <span className={o.mustReply > 0 ? 'ov-negative' : undefined}>{o.mustReply}</span>
                <span className={o.dueFollowup > 0 ? 'ov-attention' : undefined}>{o.dueFollowup}</span>
              </button>
            ))}
          </div>
        )}

        <div className="ov-tier-row">
          <Link className="ov-link" to={drillUrl({filter: 'tier_a'})}>
            A 档重点客户 {crm ? `${crm.tierA} 人` : '—'}
            <LinearChevronRightIcon size={14}/>
          </Link>
        </div>
      </section>
    </div>
  );
}
