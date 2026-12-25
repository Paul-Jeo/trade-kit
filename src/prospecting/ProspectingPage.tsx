import {useMemo} from 'react';
import {useSearchParams} from 'react-router-dom';
import {useRegisterBotContext} from '../shared/shell-chrome';
import {ShellRightPanelToggle} from '../shared/ShellRightPanelToggle';
import {Empty} from '../shared/ui';

export const PROSPECTING_TABS = [
  {
    id: 'research',
    label: '市场研究',
    emptyTitle: '还没有市场研究任务',
    emptyDesc: '这里将用于整理目标国家需求、渠道结构与产品切入点，沉淀可复用的开发方向。',
  },
  {
    id: 'leads',
    label: '找潜客',
    emptyTitle: '还没有潜客清单',
    emptyDesc: '这里将按国家与品类筛选潜在采购商，并把候选名单分桶核对后再推进背调。',
  },
  {
    id: 'dossier',
    label: '线索背调',
    emptyTitle: '还没有待背调的企业线索',
    emptyDesc: '这里将逐项核验企业身份、产品匹配度、直接进口记录与可联系渠道，所有结论均保留可查证据。',
  },
  {
    id: 'outreach',
    label: '首封开发信',
    emptyTitle: '还没有首封开发信草稿',
    emptyDesc: '这里仅保存内部草稿与人工发信前检查，供你复制或用本地邮箱手工发送，不会自动外发邮件。',
  },
  {
    id: 'followups',
    label: '回信与跟进',
    emptyTitle: '还没有待跟进的回信记录',
    emptyDesc: '手工发出开发信并登记状态后，这里将持续提醒跟进节点与客户回信进展。',
  },
] as const;

export type ProspectingTabId = (typeof PROSPECTING_TABS)[number]['id'];

export function resolveProspectingTab(raw: string | null | undefined): ProspectingTabId {
  const clean = (raw ?? '').trim().toLowerCase();
  return PROSPECTING_TABS.find(t => t.id === clean)?.id ?? 'research';
}

export function ProspectingPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = resolveProspectingTab(searchParams.get('tab'));
  const currentMeta = useMemo(
    () => PROSPECTING_TABS.find(t => t.id === activeTab) ?? PROSPECTING_TABS[0],
    [activeTab],
  );

  useRegisterBotContext({
    scopeKey: `prospecting:${activeTab}`,
    label: `主动获客 · ${currentMeta.label}`,
    kindLabel: '主动获客',
    summary: `当前位于主动获客「${currentMeta.label}」分栏。`,
  });

  function selectTab(next: ProspectingTabId) {
    const params = new URLSearchParams(searchParams);
    if (next === 'research') params.delete('tab');
    else params.set('tab', next);
    setSearchParams(params, {replace: true});
  }

  return (
    <div className="page prospecting-page">
      <div className="page-heading prospecting-heading">
        <div>
          <h1>主动获客</h1>
        </div>
        <div className="prospecting-head-actions">
          <ShellRightPanelToggle placement="header"/>
        </div>
      </div>

      <div className="prospecting-subtabs" role="tablist" aria-label="主动获客阶段">
        {PROSPECTING_TABS.map(tab => {
          const selected = tab.id === activeTab;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={selected}
              className={`prospecting-subtab${selected ? ' is-active' : ''}`}
              onClick={() => selectTab(tab.id)}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <section className="prospecting-panel" role="tabpanel" aria-label={currentMeta.label}>
        <Empty title={currentMeta.emptyTitle}>
          <p>{currentMeta.emptyDesc}</p>
        </Empty>
      </section>
    </div>
  );
}
