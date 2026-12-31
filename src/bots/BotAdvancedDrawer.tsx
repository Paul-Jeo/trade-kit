import {useEffect} from 'react';
import {Brain, CaretRight, NotePencil, PlugsConnected, Wrench} from '@phosphor-icons/react';
import type {BotCoreGrantsV2} from '../bot-grants';
import type {BotAccountTakeoverConfig, BotProfile} from '../bot-types';
import {LinearCloseIcon} from '../shared/LinearIcons';
import {BotScope} from './BotScope';

export function BotAdvancedDrawer({
  open,
  bot,
  companies,
  takeoverAccounts,
  takeoverLoading,
  accountsUnavailable,
  savingGrants,
  accessBadgeLabel,
  onRetryAccounts,
  onSaveAccess,
  onOpenSubpage,
  onClose,
}: {
  open: boolean;
  bot: BotProfile;
  companies: readonly {id: string; name: string}[];
  takeoverAccounts: readonly BotAccountTakeoverConfig[];
  takeoverLoading: boolean;
  accountsUnavailable: boolean;
  savingGrants: boolean;
  accessBadgeLabel: string;
  onRetryAccounts: () => void;
  onSaveAccess: (grants: BotCoreGrantsV2, version: number) => Promise<boolean>;
  onOpenSubpage: (page: 'soul' | 'memory' | 'connectors' | 'tools') => void;
  onClose: () => void;
}) {
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div className="bot-adv-backdrop" onClick={onClose}>
      <aside
        className="bot-adv-drawer"
        role="dialog"
        aria-modal="true"
        aria-label="高级定制"
        data-admin-advanced-drawer="true"
        onClick={event => event.stopPropagation()}
      >
        <header className="bot-adv-head">
          <strong>高级定制</strong>
          <button
            type="button"
            className="icon-btn"
            aria-label="关闭高级定制"
            onClick={onClose}
          >
            <LinearCloseIcon size={15}/>
          </button>
        </header>

        <div className="bot-adv-body">
          <div className="bots-settings-section-title">指令与记忆文件</div>
          <div className="bot-inset-group">
            <button
              type="button"
              className="bot-inset-row bot-inset-row-btn"
              onClick={() => {
                onClose();
                onOpenSubpage('soul');
              }}
            >
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true"><NotePencil size={15}/></span>
                <strong className="bot-row-title">岗位规则</strong>
              </div>
              <div className="bots-row-value-end">
                <span className="bots-row-val-text">SOUL.md</span>
                <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
              </div>
            </button>

            <button
              type="button"
              className="bot-inset-row bot-inset-row-btn"
              onClick={() => {
                onClose();
                onOpenSubpage('memory');
              }}
            >
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true"><Brain size={15}/></span>
                <strong className="bot-row-title">长期记忆</strong>
              </div>
              <div className="bots-row-value-end">
                <span className="bots-row-val-text">MEMORY.md</span>
                <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
              </div>
            </button>
          </div>

          <div className="bots-settings-section-title">扩展与底层授权</div>
          <div className="bot-inset-group">
            <button
              type="button"
              className="bot-inset-row bot-inset-row-btn"
              onClick={() => {
                onClose();
                onOpenSubpage('tools');
              }}
            >
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true"><Wrench size={15}/></span>
                <strong className="bot-row-title">MCP 工具服务</strong>
              </div>
              <div className="bots-row-value-end">
                <span className="bots-row-val-text bot-tabular">
                  {bot.enabledMcpIds.length > 0 ? `${bot.enabledMcpIds.length} 个 MCP` : '内置'}
                </span>
                <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
              </div>
            </button>

            <button
              type="button"
              className="bot-inset-row bot-inset-row-btn"
              onClick={() => {
                onClose();
                onOpenSubpage('connectors');
              }}
            >
              <div className="bot-row-lead">
                <span className="bot-row-icon" aria-hidden="true"><PlugsConnected size={15}/></span>
                <strong className="bot-row-title">模块读写边界</strong>
              </div>
              <div className="bots-row-value-end">
                <span className="bots-row-val-text">{accessBadgeLabel}</span>
                <CaretRight size={14} className="bot-row-chevron" aria-hidden="true"/>
              </div>
            </button>
          </div>

          <div className="bots-settings-section-title">数据范围（BotScope）</div>
          <BotScope
            key={bot.id}
            bot={bot}
            companies={companies}
            expanded
            accounts={takeoverAccounts}
            saving={savingGrants}
            save={onSaveAccess}
            loading={takeoverLoading}
            unavailable={accountsUnavailable}
            retry={onRetryAccounts}
          />
        </div>
      </aside>
    </div>
  );
}
