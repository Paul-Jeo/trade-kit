import {Link} from 'react-router-dom';
import {SALES_SOP_ROADMAP_STEPS, tradeGuidePath} from './manifest';

export function TradeGuideRoadmap({activeSlug}: {activeSlug?: string}) {
  return (
    <section
      id="tg-roadmap-panel"
      className="tg-wide-wrap tg-roadmap-section"
      aria-label="外贸客户聊天 SOP 八步成交闭环交互路线图"
      data-tg-roadmap="true"
    >
      <div className="tg-roadmap-box">
        <div className="tg-roadmap-head">
          <strong className="tg-roadmap-title">外贸客户聊天 SOP · 八步成交闭环交互路线图</strong>
          <span className="tg-roadmap-badge">
            <span className="tg-roadmap-dot" aria-hidden="true"/>
            <span>点击任意步骤直达对应 SOP</span>
          </span>
        </div>

        <div className="tg-roadmap-grid">
          {SALES_SOP_ROADMAP_STEPS.map(item => {
            const active = activeSlug === item.slug;
            return (
              <Link
                key={item.slug}
                to={tradeGuidePath('sales', item.slug)}
                className={`tg-rm-step${active ? ' is-active' : ''}`}
                data-tg-roadmap-step={item.step}
                aria-current={active ? 'page' : undefined}
              >
                <div className="tg-rm-step-top">
                  <span className="tg-rm-num tg-tabular">{item.code}</span>
                  <span className="tg-rm-cue">{item.nextCue}</span>
                </div>
                <div className="tg-rm-name">{item.name}</div>
                <div className="tg-rm-short">{item.short}</div>
              </Link>
            );
          })}
        </div>

        <div className="tg-rm-loop-bar">
          <div className="tg-rm-loop-flow">
            <svg
              className="tg-rm-loop-svg"
              viewBox="0 0 24 24"
              width="14"
              height="14"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M17 2.5 20.5 6 17 9.5"/>
              <path d="M3.5 11.5V9.5A3.5 3.5 0 0 1 7 6h13.5"/>
              <path d="M7 21.5 3.5 18 7 14.5"/>
              <path d="M20.5 12.5v2A3.5 3.5 0 0 1 17 18H3.5"/>
            </svg>
            <span>闭环流转：01–04 建信报价 · 05–06 异议唤醒 · 07–08 签单复购回流至 02/04</span>
          </div>
          <div className="tg-rm-quick-links">
            <Link to={tradeGuidePath('sales', 'tool-ammo-and-hooks')} className="tg-rm-quick-link">
              信息弹药库
            </Link>
            <Link to={tradeGuidePath('sales', 'full-dialogue-demo')} className="tg-rm-quick-link">
              完整对话示范
            </Link>
            <Link to={tradeGuidePath('sales', 'special-call-video-expo')} className="tg-rm-quick-link">
              电话 / 视频 / 展会
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
