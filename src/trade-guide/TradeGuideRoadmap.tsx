import {Link} from 'react-router-dom';
import {ArrowRight, Quotes} from '@phosphor-icons/react';
import {
  SALES_SOP_ROADMAP_STEPS,
  getGroupedTradeGuideArticles,
  tradeGuidePath,
} from './manifest';

const ROADMAP_SWIMLANES = [
  {
    id: 'trust',
    title: '建信与核货（01–03）',
    toneClass: 'is-sky',
    steps: SALES_SOP_ROADMAP_STEPS.slice(0, 3),
  },
  {
    id: 'negotiate',
    title: '报价与博弈（04–06）',
    toneClass: 'is-orange',
    steps: SALES_SOP_ROADMAP_STEPS.slice(3, 6),
  },
  {
    id: 'close',
    title: '成交与复购（07–08）',
    toneClass: 'is-emerald',
    steps: SALES_SOP_ROADMAP_STEPS.slice(6, 8),
  },
] as const;

const SALES_INDEX_GROUP_TONES = ['is-sky', 'is-indigo', 'is-teal'] as const;

export function TradeGuideRoadmap({
  activeSlug,
  scriptCountBySlug,
  totalSalesScripts = 0,
  onOpenAllScripts,
}: {
  activeSlug?: string;
  scriptCountBySlug?: ReadonlyMap<string, number>;
  totalSalesScripts?: number;
  onOpenAllScripts?: () => void;
}) {
  const salesGroups = getGroupedTradeGuideArticles('sales');

  return (
    <section
      id="tg-roadmap-panel"
      className="tg-wide-wrap tg-roadmap-section"
      aria-label="外贸客户聊天 SOP 八步成交闭环交互路线图"
      data-tg-roadmap="true"
    >
      <div className="tg-roadmap-head">
        <div className="tg-roadmap-title-group">
          <strong className="tg-roadmap-title">八步成交闭环 · 三阶段泳道</strong>
          {totalSalesScripts > 0 && (
            <span className="tg-roadmap-meta tg-tabular">
              16 篇实战手册 · {totalSalesScripts} 条可复制话术
            </span>
          )}
        </div>

        <div className="tg-rm-actions">
          {onOpenAllScripts && totalSalesScripts > 0 && (
            <button
              type="button"
              className="tg-btn is-primary"
              data-tg-open-all-scripts="true"
              onClick={onOpenAllScripts}
            >
              <Quotes size={14} aria-hidden="true"/>
              <span>进入 {totalSalesScripts} 条实战话术速查台</span>
            </button>
          )}
          <Link
            to={tradeGuidePath('sales', 'step-4-value-quote-terms')}
            className="tg-btn"
          >
            <span>从第 4 步价值报价开始阅读</span>
            <ArrowRight size={13} aria-hidden="true"/>
          </Link>
        </div>
      </div>

      <div className="tg-rm-lanes" data-tg-roadmap-lanes="true">
        {ROADMAP_SWIMLANES.map(lane => (
          <div
            key={lane.id}
            className={`tg-rm-lane ${lane.toneClass}`}
            data-tg-roadmap-lane={lane.id}
          >
            <div className="tg-rm-lane-head">{lane.title}</div>
            <div className="tg-rm-lane-steps">
              {lane.steps.map(item => {
                const active = activeSlug === item.slug;
                const count = scriptCountBySlug?.get(item.slug) ?? 0;
                return (
                  <Link
                    key={item.slug}
                    to={tradeGuidePath('sales', item.slug)}
                    className={`tg-rm-step${active ? ' is-active' : ''}`}
                    data-tg-roadmap-step={item.step}
                    aria-current={active ? 'page' : undefined}
                  >
                    <div className="tg-rm-step-top">
                      <span className="tg-rm-step-lead">
                        <span className="tg-rm-num tg-tabular">{item.code}</span>
                        <span className="tg-rm-name">{item.name}</span>
                      </span>
                      {count > 0 && (
                        <span className="tg-rm-count tg-tabular">{count} 条</span>
                      )}
                    </div>
                    <div className="tg-rm-short">{item.short}</div>
                  </Link>
                );
              })}
            </div>
          </div>
        ))}
      </div>

      <div className="tg-sales-index" data-tg-sales-index="true">
        <div className="tg-sales-index-grid">
          {salesGroups.map((group, groupIdx) => {
            const toneClass = SALES_INDEX_GROUP_TONES[groupIdx] ?? 'is-sky';
            return (
              <div key={group.id} className="tg-sales-index-col">
                <div className="tg-sales-index-head">
                  <span className={`tg-tone-pill ${toneClass}`}>{group.label}</span>
                  <span className="tg-sales-index-count tg-tabular">{group.items.length} 篇</span>
                </div>
                <div className="tg-sales-index-list">
                  {group.items.map(article => {
                    const isCurrent = activeSlug === article.slug;
                    const count = scriptCountBySlug?.get(article.slug) ?? 0;
                    return (
                      <Link
                        key={article.slug}
                        to={tradeGuidePath('sales', article.slug)}
                        className={`tg-index-row${isCurrent ? ' is-active' : ''}`}
                        aria-current={isCurrent ? 'page' : undefined}
                      >
                        <span className="tg-index-row-main">
                          {article.navIndex && (
                            <span className="tg-index-num tg-tabular">{article.navIndex}</span>
                          )}
                          <span className="tg-index-title">
                            {article.shortTitle ?? article.title}
                          </span>
                        </span>
                        {count > 0 && (
                          <span className="tg-index-meta tg-tabular">{count}</span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
