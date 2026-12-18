import {
  ArrowClockwise,
  ChatsCircle,
  MagnifyingGlass,
  Plus,
  SidebarSimple,
  Tray,
  X,
} from '@phosphor-icons/react';
import type {DesktopSyncStatus} from '../chat-desktop-bridge';
import {CHAT_PLATFORMS, isMetaKey, type ChatPlatform, type WaAccount} from '../chat-types';
import {Btn} from '../shared/ui';
import {MAX_CHAT_SEARCH_LENGTH} from './chat-client';
import type {ChatViewMode, DesktopStatusPresentation} from './chat-desktop-state';
import {avatarToneIndex} from './chat-prefs';
import {formatAccountOptionLabel, stripJid} from './chat-utils';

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
  desktopBusyAction: 'refresh' | 'slot' | 'add' | null;
  liveActionsDisabled?: boolean;
  onSwitchSlot: (slot: string) => void;
  onAddSlot: () => void;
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
          <span className="chat-rail-heading">聊天工作台</span>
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
                const slotTitle = slot === 'primary' ? '主账号' : `账号 ${index + 1}`;
                const slotInitial = slot === 'primary' ? '主' : String(index + 1);
                const accountName = isActive ? (desktopStatus?.accountName?.trim() ?? '') : '';
                const slotIdText =
                  isActive && desktopStatus?.waJid ? stripJid(desktopStatus.waJid) : '';
                const slotSubline = accountName || slotIdText;
                const slotSublineIsMono = !accountName && Boolean(slotIdText);
                const dotTone = isActive ? desktopStatusView.waTone : 'neutral';
                return (
                  <li key={slot}>
                    <button
                      type="button"
                      className={`chat-slot-item${isActive ? ' is-active' : ''}`}
                      aria-current={isActive ? 'true' : undefined}
                      disabled={desktopBusyAction !== null || liveActionsDisabled}
                      onClick={() => onSwitchSlot(slot)}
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
                        {slotSubline && (
                          <span
                            className={`chat-slot-phone${slotSublineIsMono ? ' mono' : ''}`}
                            title={slotSubline}
                          >
                            {slotSubline}
                          </span>
                        )}
                      </span>
                      {isActive && pendingTotal > 0 && (
                        <span className="chat-slot-badge" title={desktopStatusView.queueLabel}>
                          {pendingTotal}
                        </span>
                      )}
                    </button>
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
            {desktopStatusView.errorLabel && (
              <p className="chat-rail-sync-error" role="status" title={desktopStatusView.errorLabel}>
                {desktopStatusView.errorLabel}
              </p>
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
                    {selectedAccount && (!isMetaKey(selectedAccount.waJid) || !selectedAccount.label.trim()) && (
                      <code
                        className="chat-selected-jid"
                        title={
                          isMetaKey(selectedAccount.waJid)
                            ? stripJid(selectedAccount.waJid)
                            : selectedAccount.waJid
                        }
                      >
                        {isMetaKey(selectedAccount.waJid)
                          ? stripJid(selectedAccount.waJid)
                          : selectedAccount.waJid}
                      </code>
                    )}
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
