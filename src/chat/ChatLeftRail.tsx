import {useState} from 'react';
import {
  ArrowClockwise,
  ChatsCircle,
  MagnifyingGlass,
  Plus,
  SidebarSimple,
  SignOut,
  Trash,
  Tray,
  WarningCircle,
  X,
} from '@phosphor-icons/react';
import type {DesktopSyncStatus} from '../chat-desktop-bridge';
import {CHAT_PLATFORMS, isMetaKey, type ChatPlatform, type WaAccount} from '../chat-types';
import {Btn} from '../shared/ui';
import {MAX_CHAT_SEARCH_LENGTH} from './chat-client';
import type {ChatViewMode, DesktopStatusPresentation} from './chat-desktop-state';
import {avatarToneIndex} from './chat-prefs';
import type {DesktopSlotBusyAction} from './chat-slot-actions';
import {formatAccountIdentifier, formatAccountOptionLabel, stripJid} from './chat-utils';

export function ChatLeftRail({
  platform,
  hasDesktopBridge,
  isLiveMode,
  onSwitchChatMode,
  onCollapseRail,
  desktopStatus,
  desktopStatusView,
  desktopBusyAction,
  liveActionsDisabled = false,
  onSwitchSlot,
  onAddSlot,
  onRemoveSlot,
  onResetSlot,
  onRefreshLiveSync,
  searchInput,
  onSearchChange,
  onClearSearch,
  needsReplyOnly,
  onChangeNeedsReply,
  allCountLabel,
  needsReplyCount,
  isAdmin,
  memberOptions,
  selectedMemberId,
  onSelectMember,
  visibleAccountOptions,
  selectedAccountId,
  selectedAccount,
  onSelectAccount,
  threadsLoading,
  threadsCountText,
  onRefreshArchive,
}: {
  platform: ChatPlatform;
  hasDesktopBridge: boolean;
  isLiveMode: boolean;
  onSwitchChatMode: (mode: ChatViewMode) => void;
  onCollapseRail: () => void;
  desktopStatus: DesktopSyncStatus | null;
  desktopStatusView: DesktopStatusPresentation | null;
  desktopBusyAction: DesktopSlotBusyAction;
  liveActionsDisabled?: boolean;
  onSwitchSlot: (slot: string) => void;
  onAddSlot: () => void;
  onRemoveSlot?: (slot: string) => void;
  onResetSlot?: (slot: string) => void;
  onRefreshLiveSync: () => void;
  searchInput: string;
  onSearchChange: (value: string) => void;
  onClearSearch: () => void;
  needsReplyOnly: boolean;
  onChangeNeedsReply: (needsReply: boolean) => void;
  allCountLabel: string;
  needsReplyCount: number | null;
  isAdmin: boolean;
  memberOptions: ReadonlyArray<{id: string; name: string}>;
  selectedMemberId: string;
  onSelectMember: (memberId: string) => void;
  visibleAccountOptions: readonly WaAccount[];
  selectedAccountId: string;
  selectedAccount: WaAccount | undefined;
  onSelectAccount: (accountId: string) => void;
  threadsLoading: boolean;
  threadsCountText: string;
  onRefreshArchive: () => void;
}) {
  const platformLabel = CHAT_PLATFORMS[platform];
  const pendingTotal =
    (desktopStatus?.pendingQueue ?? 0) + (desktopStatus?.pendingMedia ?? 0);
  const [confirmSlotAction, setConfirmSlotAction] = useState<{slot: string; kind: 'remove' | 'reset'} | null>(null);
  const slotRecovery = desktopStatus?.slotRecovery && desktopStatus.slotRecovery.platform === platform
    ? desktopStatus.slotRecovery
    : null;

  return (
    <aside className="chat-left-rail" aria-label={isLiveMode ? '账号槽位栏' : '会话导航与筛选'}>
      <div className="chat-rail-head">
        {hasDesktopBridge ? (
          <div className="chat-mode-segmented" role="tablist" aria-label="聊天模式切换">
            <button
              type="button"
              role="tab"
              aria-selected={isLiveMode}
              className={`chat-mode-tab${isLiveMode ? ' is-active' : ''}`}
              onClick={() => onSwitchChatMode('live')}
            >
              实时聊天
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!isLiveMode}
              className={`chat-mode-tab${!isLiveMode ? ' is-active' : ''}`}
              onClick={() => onSwitchChatMode('archive')}
            >
              云端留存
            </button>
          </div>
        ) : (
          <span className="chat-rail-heading">{platformLabel}</span>
        )}
        <button
          type="button"
          className="icon-btn chat-rail-collapse-btn"
          aria-label="收起左侧栏"
          title="收起左侧栏"
          onClick={onCollapseRail}
        >
          <SidebarSimple size={15} aria-hidden/>
        </button>
      </div>

      {isLiveMode && desktopStatusView ? (
        <>
          <div className="chat-rail-scroll">
            <div className="chat-rail-section-head">
              <span className="chat-rail-section-title">{platformLabel}</span>
              <button
                type="button"
                className="icon-btn chat-rail-add-btn"
                aria-label={`新增 ${platformLabel} 账号`}
                title="新增账号"
                disabled={desktopBusyAction !== null || liveActionsDisabled}
                onClick={onAddSlot}
              >
                <Plus size={14} aria-hidden/>
              </button>
            </div>

            <ul className="chat-slot-list">
              {desktopStatusView.slots.map((slot, index) => {
                const isActive = slot === desktopStatusView.slot;
                const isPrimary = slot === 'primary';
                const slotTitle = isPrimary ? '主账号' : `账号 ${index + 1}`;
                const slotInitial = isPrimary ? '主' : String(index + 1);
                const accountName = isActive ? desktopStatus?.accountName?.trim() || '' : '';
                const slotIdText =
                  isActive && desktopStatus?.waJid ? stripJid(desktopStatus.waJid) : '';
                const slotSubText = accountName || slotIdText;
                const slotSubIsMono = !accountName && Boolean(slotIdText);
                const dotTone = isActive ? desktopStatusView.waTone : 'neutral';
                const confirming = confirmSlotAction?.slot === slot ? confirmSlotAction.kind : null;
                return (
                  <li key={slot} className="chat-slot-row">
                    <div className={`chat-slot-item-wrap${isActive ? ' is-active' : ''}`}>
                      <button
                        type="button"
                        className={`chat-slot-item${isActive ? ' is-active' : ''}`}
                        aria-current={isActive ? 'true' : undefined}
                        disabled={desktopBusyAction !== null || liveActionsDisabled}
                        onClick={() => {
                          setConfirmSlotAction(null);
                          onSwitchSlot(slot);
                        }}
                      >
                        <span
                          className={`chat-avatar is-sm is-tone-${avatarToneIndex(slot)}`}
                          aria-hidden
                        >
                          {slotInitial}
                          <span className={`chat-slot-dot is-${dotTone}`}/>
                        </span>
                        <span className="chat-slot-info">
                          <strong className="chat-slot-name">{slotTitle}</strong>
                          {slotSubText && (
                            <span
                              className={`chat-slot-phone${slotSubIsMono ? ' mono' : ''}`}
                              title={slotSubText}
                            >
                              {slotSubText}
                            </span>
                          )}
                        </span>
                        {isActive && pendingTotal > 0 && (
                          <span className="chat-slot-badge" title={desktopStatusView.queueLabel}>
                            {pendingTotal}
                          </span>
                        )}
                      </button>

                      <div className="chat-slot-actions">
                        {onResetSlot && (
                          <button
                            type="button"
                            className="icon-btn chat-slot-action-btn"
                            title="退出并清空本机登录态"
                            aria-label={`${slotTitle} 退出并清空本机登录态`}
                            disabled={desktopBusyAction !== null}
                            onClick={e => {
                              e.stopPropagation();
                              setConfirmSlotAction(prev =>
                                prev?.slot === slot && prev.kind === 'reset' ? null : {slot, kind: 'reset'},
                              );
                            }}
                          >
                            <SignOut size={13} aria-hidden/>
                          </button>
                        )}
                        {!isPrimary && onRemoveSlot && (
                          <button
                            type="button"
                            className="icon-btn chat-slot-action-btn is-danger"
                            title="删除此账号分区"
                            aria-label={`删除 ${slotTitle}`}
                            disabled={desktopBusyAction !== null || liveActionsDisabled}
                            onClick={e => {
                              e.stopPropagation();
                              setConfirmSlotAction(prev =>
                                prev?.slot === slot && prev.kind === 'remove' ? null : {slot, kind: 'remove'},
                              );
                            }}
                          >
                            <Trash size={13} aria-hidden/>
                          </button>
                        )}
                      </div>
                    </div>

                    {confirming && (
                      <div className="chat-slot-confirm" role="alert">
                        <span>
                          {confirming === 'remove' ? '删除并清空登录态？' : '退出并清空登录态？'}
                        </span>
                        <div className="chat-slot-confirm-actions">
                          <button
                            type="button"
                            className="chat-slot-confirm-btn is-danger"
                            disabled={desktopBusyAction !== null}
                            onClick={() => {
                              setConfirmSlotAction(null);
                              if (confirming === 'remove') onRemoveSlot?.(slot);
                              else onResetSlot?.(slot);
                            }}
                          >
                            {confirming === 'remove' ? '确认删除' : '确认退出'}
                          </button>
                          <button
                            type="button"
                            className="chat-slot-confirm-btn"
                            onClick={() => setConfirmSlotAction(null)}
                          >
                            取消
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>

          <div className="chat-rail-footer is-live">
            <div className={`chat-desktop-wa-state is-${desktopStatusView.waTone}`}>
              <span className="chat-desktop-dot" aria-hidden/>
              <span className="chat-rail-status-text">{desktopStatusView.waLabel}</span>
            </div>
            {slotRecovery && onResetSlot ? (
              <div className="chat-slot-recovery-box" role="alert">
                <p className="chat-slot-recovery-text">
                  <WarningCircle size={13} aria-hidden/>
                  <span>{slotRecovery.message}</span>
                </p>
                <Btn
                  className="chat-slot-recovery-btn"
                  disabled={desktopBusyAction !== null}
                  onClick={() => onResetSlot(slotRecovery.slot)}
                >
                  {desktopBusyAction === 'reset' ? '正在解除绑定…' : '解除绑定并重新登录'}
                </Btn>
              </div>
            ) : (
              desktopStatusView.errorLabel && (
                <p className="chat-rail-sync-error" role="status" title={desktopStatusView.errorLabel}>
                  {desktopStatusView.errorLabel}
                </p>
              )
            )}
            <Btn
              quiet
              className="chat-rail-sync-btn"
              disabled={desktopBusyAction !== null || liveActionsDisabled}
              onClick={onRefreshLiveSync}
            >
              <ArrowClockwise size={13} aria-hidden/>
              {desktopBusyAction === 'refresh' ? '同步中…' : '立即同步'}
            </Btn>
          </div>
        </>
      ) : (
        <>
          <div className="chat-rail-scroll">
            <div className="chat-rail-search-wrap">
              <div className="chat-search">
                <MagnifyingGlass size={14} aria-hidden/>
                <input
                  type="search"
                  maxLength={MAX_CHAT_SEARCH_LENGTH}
                  value={searchInput}
                  onChange={e => onSearchChange(e.target.value.slice(0, MAX_CHAT_SEARCH_LENGTH))}
                  placeholder="搜索客户、号码或消息"
                  aria-label="搜索会话"
                  autoComplete="off"
                />
                {searchInput && (
                  <button
                    type="button"
                    className="icon-btn chat-search-clear"
                    aria-label="清空搜索"
                    onClick={onClearSearch}
                  >
                    <X size={13} aria-hidden/>
                  </button>
                )}
              </div>
            </div>

            <nav className="chat-rail-nav" aria-label="会话视图">
              <button
                type="button"
                className={`chat-rail-nav-item${!needsReplyOnly ? ' is-active' : ''}`}
                aria-current={!needsReplyOnly ? 'page' : undefined}
                onClick={() => onChangeNeedsReply(false)}
              >
                <ChatsCircle size={15} aria-hidden/>
                <span>全部会话</span>
                {!needsReplyOnly && allCountLabel && (
                  <span className="chat-rail-nav-count">{allCountLabel}</span>
                )}
              </button>
              <button
                type="button"
                className={`chat-rail-nav-item${needsReplyOnly ? ' is-active' : ''}`}
                aria-current={needsReplyOnly ? 'page' : undefined}
                onClick={() => onChangeNeedsReply(true)}
              >
                <Tray size={15} aria-hidden/>
                <span>待回复</span>
                {needsReplyCount !== null && needsReplyCount > 0 && (
                  <span className="chat-rail-nav-count is-warn">{needsReplyCount}</span>
                )}
              </button>
            </nav>

            {(isAdmin && memberOptions.length > 0) ||
            (isAdmin ? visibleAccountOptions.length > 0 : visibleAccountOptions.length > 1) ? (
              <div className="chat-rail-filters">
                {isAdmin && memberOptions.length > 0 && (
                  <label className="chat-rail-field">
                    <span>业务员</span>
                    <select
                      className="chat-filter-select"
                      aria-label="按业务员筛选"
                      value={selectedMemberId}
                      onChange={e => onSelectMember(e.target.value)}
                    >
                      <option value="">全部业务员</option>
                      {memberOptions.map(member => (
                        <option key={member.id} value={member.id}>
                          {member.name}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                {(isAdmin ? visibleAccountOptions.length > 0 : visibleAccountOptions.length > 1) && (
                  <div className="chat-rail-field">
                    <label htmlFor="chat-rail-account-select">账号</label>
                    <select
                      id="chat-rail-account-select"
                      className={platform === 'meta' ? 'chat-filter-select' : 'chat-filter-select chat-account-select'}
                      aria-label="按账号筛选"
                      value={selectedAccountId}
                      onChange={e => onSelectAccount(e.target.value)}
                    >
                      <option value="">全部账号</option>
                      {visibleAccountOptions.map(account => (
                        <option key={account.id} value={account.id}>
                          {formatAccountOptionLabel(account, {
                            includeMemberName: isAdmin && !selectedMemberId,
                          })}
                        </option>
                      ))}
                    </select>
                    {selectedAccount && (!isMetaKey(selectedAccount.waJid) || !selectedAccount.label.trim()) && (() => {
                      const accountIdent = formatAccountIdentifier(selectedAccount.waJid);
                      return accountIdent ? (
                        <code className="chat-selected-jid" title={accountIdent}>
                          {accountIdent}
                        </code>
                      ) : null;
                    })()}
                  </div>
                )}
              </div>
            ) : null}
          </div>

          <div className="chat-rail-footer">
            <span className="chat-toolbar-count" aria-live="polite">
              {threadsLoading ? '加载中…' : threadsCountText}
            </span>
            <button
              type="button"
              className="icon-btn"
              aria-label="刷新聊天记录"
              title="刷新"
              onClick={onRefreshArchive}
            >
              <ArrowClockwise size={15} aria-hidden/>
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
