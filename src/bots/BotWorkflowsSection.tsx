import {Link} from 'react-router-dom';
import type {BotSkillsState} from '../bot-desktop-bridge';
import type {BotProfile} from '../bot-types';
import {phase3} from '../features';
import {workflowSkillStatus} from './bots-layout';

interface BotWorkflowsSectionProps {
  bot: BotProfile;
  scan: BotSkillsState | null;
  onShowNeedsYou: () => void;
}

export function BotWorkflowsSection({bot, scan, onShowNeedsYou}: BotWorkflowsSectionProps) {
  const workflows = [
    {
      title: '聊天一键出单证',
      enabled: bot.capabilities.orderPrefill,
      route: <>单聊中选择「<Link className="bots-text-link" to="/chat">生成单证预填</Link>」，核对后建单。</>,
      skills: ['vela-quote-assistant'],
    },
    {
      title: '每日 CRM 整理与跟进',
      enabled: bot.capabilities.crmSync,
      route: <>工作区能力 → 每日定时整理 → {phase3.enabled
        ? <Link className="bots-text-link" to="/customers">客户档案</Link>
        : '客户档案'}。</>,
      skills: ['vela-crm-analyst'],
    },
    {
      title: '沉默客户激活',
      enabled: bot.capabilities.browserAutomation !== false,
      route: <>在「<button className="bots-text-link" type="button" onClick={onShowNeedsYou}>需要你</button>」批量生成并核对跟进草稿。</>,
      skills: ['vela-followup-strategist', 'vela-browser'],
    },
    {
      title: '回复策略与话术建议',
      route: <><Link className="bots-text-link" to="/chat">聊天</Link> → Bot → 回复建议 → 填入输入框。</>,
      skills: ['vela-followup-strategist'],
    },
    {
      title: '一键开发客户（主动获客全自动串联）',
      enabled: bot.coreGrants?.modules.prospecting !== false && bot.coreGrants?.writeMode === 'direct',
      route: <>右侧 Bot 侧栏输入「一键开发客户」，自动串联调研、找客、筛选、拟信并经绑定邮箱发送，完成后直达 <Link className="bots-text-link" to="/prospecting/followups">触达分析</Link>。</>,
      skills: ['prospecting_autopilot'],
    },
  ];

  return (
    <section aria-labelledby="bot-workflows-title">
      <h3 className="bots-settings-section-title" id="bot-workflows-title">内建外贸工作流（Workflows &amp; Skills）</h3>
      {workflows.map(({title, enabled, route, skills}) => (
        <div key={title} className="bot-inset-row">
          <div className="bot-row-copy">
            <strong className="bot-row-title">{title}</strong>
            {enabled === false && <span className="bot-row-warn">此 Bot 已关闭该能力</span>}
            <span className="bot-row-desc">{route}</span>
            {skills.map(name => (
              <span className="bot-row-desc" key={name}>
                <span translate="no">{name}</span> · {workflowSkillStatus(name, scan, bot.enabledSkillIds ?? [])}
              </span>
            ))}
          </div>
        </div>
      ))}
    </section>
  );
}
