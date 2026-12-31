import {useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent} from 'react';
import {
  DotsThree,
  WarningCircle,
} from '@phosphor-icons/react';
import {
  LinearChatsIcon,
  LinearCloseIcon,
  LinearDockLeftIcon,
  LinearListIcon,
  LinearNextIcon,
  LinearPlusIcon,
  LinearSearchIcon,
  LinearSyncIcon,
  LinearUnreadIcon,
} from '../shared/LinearIcons';
import {PlatformBrandLogo} from '../shared/PlatformBrandLogos';
import type {DesktopSyncStatus} from '../chat-desktop-bridge';
import {CHAT_PLATFORMS, isMetaKey, type ChatPlatform, type WaAccount} from '../chat-types';
import {useCompany} from '../shared/current-company';
import {useStore} from '../shared/store-context';
import {Btn} from '../shared/ui';
import {readableError} from '../shared/ui-errors';
import {MAX_CHAT_SEARCH_LENGTH, patchChatAccount} from './chat-client';
import type {ChatViewMode, DesktopStatusPresentation} from './chat-desktop-state';
import {
  buildOrbitSlotItems,
  filterOrbitSlotsForUnread,
  findNextUnreadSlot,
  resolveNextRailFocusIndex,
  shouldHandleRailKeyboardEvent,
  slotCompositeKey,
  type OrbitRailPrefs,
  type OrbitSlotItem,
} from './chat-orbit-rail';
import type {DesktopSlotBusyAction} from './chat-slot-actions';
import {ChatAccountOnboardingModal} from './ChatAccountOnboardingModal';
import {
  ChatSlotContextMenu,
  ChatSlotRenameModal,
  type SlotContextMenuState,
} from './ChatSlotContextMenu';
import {formatAccountIdentifier, formatAccountOptionLabel} from './chat-utils';

export function ChatLeftRail({
  platform,
  hasDesktopBridge,
  isLiveMode,
  onSwitchChatMode,
  onCollapseRail,
  desktopStatus,
  latestStatus,
  desktopStatusView,
  desktopBusyAction,
  liveActionsDisabled = false,
  orbitPrefs,
  onToggleOrbitCompact,
  onToggleUnreadOnly,
  onReorderSlots,
  onRenameSlot,
  onReconcileAccounts,
  onSelectOrbitSlot,
  onAddSlot,
  onRemoveSlot,
  onResetSlot,
  onRefreshLiveSync,
  accounts = [],
  sessionScopeKey = 'default',
  onAccountPatched,
  onNotify,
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
  latestStatus: DesktopSyncStatus | null;
  desktopStatusView: DesktopStatusPresentation | null;
  desktopBusyAction: DesktopSlotBusyAction;
  liveActionsDisabled?: boolean;
  orbitPrefs: OrbitRailPrefs;
  onToggleOrbitCompact: () => void;
  onToggleUnreadOnly: () => void;
  onReorderSlots: (allKeys: readonly string[], fromKey: string, toKey: string) => void;
  onRenameSlot: (key: string, alias: string, companyId?: string | null, options?: {pending?: boolean}) => void;
  onReconcileAccounts?: (input: {
    accounts: readonly WaAccount[];
    liveViews?: DesktopSyncStatus['liveViews'];
    activePlatform: ChatPlatform;
    desktopStatus: DesktopSyncStatus | null;
  }) => void;
  onSelectOrbitSlot: (platform: ChatPlatform, slot: string) => void;
  onAddSlot: (meta?: {label: string; companyId: string | null}) => void;
  onRemoveSlot?: (slot: string, platform?: ChatPlatform) => void;
  onResetSlot?: (slot: string, platform?: ChatPlatform) => void;
  onRefreshLiveSync: () => void;
  accounts?: readonly WaAccount[];
  sessionScopeKey?: string;
  onAccountPatched?: (account: WaAccount) => void;
  onNotify?: (msg: {text: string; kind: 'info' | 'success' | 'error'}) => void;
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
  const {data} = useStore();
  const {company} = useCompany();
  const activeCompanies = useMemo(
    () => (data.companies ?? []).filter(c => !c.disabled).map(c => ({id: c.id, name: c.name})),
    [data.companies],
  );
  const [confirmSlotAction, setConfirmSlotAction] = useState<{
    key: string;
    platform: ChatPlatform;
    slot: string;
    kind: 'remove' | 'reset';
  } | null>(null);
  const [contextMenu, setContextMenu] = useState<SlotContextMenuState | null>(null);
  const [renameTarget, setRenameTarget] = useState<OrbitSlotItem | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [draggedKey, setDraggedKey] = useState<string | null>(null);
  const [dragOverKey, setDragOverKey] = useState<string | null>(null);
  const slotButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const flushingPendingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!isLiveMode || !accounts.length) return;
    const liveViews = latestStatus?.liveViews ?? desktopStatus?.liveViews ?? [];
    const byJid = new Map<string, WaAccount>();
    for (const acc of accounts) {
      if (acc.waJid) byJid.set(acc.waJid, acc);
    }
    const slotToJid = new Map<string, string>();
    for (const view of liveViews) {
      if (view.waJid) slotToJid.set(slotCompositeKey(view.platform, view.slot), view.waJid);
    }
    if (desktopStatus?.slot && desktopStatus.waJid) {
      slotToJid.set(slotCompositeKey(platform, desktopStatus.slot), desktopStatus.waJid);
    }

    const pendingMap = orbitPrefs.pendingSync;
    if (pendingMap) {
      for (const [key, pending] of Object.entries(pendingMap)) {
        const waJid = slotToJid.get(key);
        const account = waJid ? byJid.get(waJid) : undefined;
        if (!account || account.status === 'disabled') continue;
        const desiredLabel = orbitPrefs.aliases[key]?.trim() ?? '';
        const desiredCompany = orbitPrefs.companyIds?.[key]?.trim() || null;
        const patch: {label?: string; companyId?: string | null} = {};
        if (pending.alias && desiredLabel !== account.label.trim()) patch.label = desiredLabel;
        if (pending.companyId && desiredCompany !== (account.companyId?.trim() || null)) patch.companyId = desiredCompany;
        if (Object.keys(patch).length === 0) continue;
        const flushKey = `${account.id}:${JSON.stringify(patch)}`;
        if (flushingPendingRef.current.has(flushKey)) continue;
        flushingPendingRef.current.add(flushKey);
        void patchChatAccount(account.id, patch, sessionScopeKey)
          .then(updated => {
            onRenameSlot(key, updated.label, updated.companyId ?? null, {pending: false});
            onAccountPatched?.(updated);
          })
          .catch(() => {})
          .finally(() => {
            flushingPendingRef.current.delete(flushKey);
          });
      }
    }

    if (onReconcileAccounts) {
      onReconcileAccounts({
        accounts,
        liveViews,
        activePlatform: platform,
        desktopStatus,
      });
    }
  }, [
    isLiveMode,
    accounts,
    latestStatus?.liveViews,
    desktopStatus,
    platform,
    orbitPrefs.pendingSync,
    orbitPrefs.aliases,
    orbitPrefs.companyIds,
    sessionScopeKey,
    onRenameSlot,
    onAccountPatched,
    onReconcileAccounts,
  ]);

  const handleSaveSlotMeta = useCallback(
    (key: string, alias: string, companyId?: string | null, accountId?: string | null) => {
      onRenameSlot(key, alias, companyId, {pending: true});
      if (!accountId) return;
      const patch = {
        label: alias.trim(),
        ...(companyId !== undefined ? {companyId} : {}),
      };
      void patchChatAccount(accountId, patch, sessionScopeKey)
        .then(updated => {
          onRenameSlot(key, updated.label, updated.companyId ?? null, {pending: false});
          onAccountPatched?.(updated);
          onNotify?.({text: '账号备注与归属已同步', kind: 'success'});
        })
        .catch(err => {
          onNotify?.({
            text: readableError(err instanceof Error ? err.message : '', '已保存本机备注，云端同步稍后重试。'),
            kind: 'error',
          });
        });
    },
    [onRenameSlot, sessionScopeKey, onAccountPatched, onNotify],
  );

  const slotRecovery =
    desktopStatus?.slotRecovery && desktopStatus.slotRecovery.platform === platform
      ? desktopStatus.slotRecovery
      : null;

  const isCompact = isLiveMode && orbitPrefs.compact;

  const allOrbitItems = useMemo(
    () =>
      isLiveMode && desktopStatusView
        ? buildOrbitSlotItems({
            activePlatform: platform,
            desktopStatus,
            desktopStatusView,
            latestStatus,
            prefs: orbitPrefs,
            accounts,
            companies: activeCompanies,
          })
        : [],
    [isLiveMode, desktopStatusView, platform, desktopStatus, latestStatus, orbitPrefs, accounts, activeCompanies],
  );

  const unreadFilter = useMemo(
    () => filterOrbitSlotsForUnread(allOrbitItems, orbitPrefs.unreadOnly),
    [allOrbitItems, orbitPrefs.unreadOnly],
  );

  const activeSlotKey = slotCompositeKey(
    platform,
    desktopStatusView?.slot ?? desktopStatus?.slot ?? 'primary',
  );

  const nextUnreadTarget = useMemo(
    () => findNextUnreadSlot(allOrbitItems, activeSlotKey),
    [allOrbitItems, activeSlotKey],
  );

  const handleJumpNextUnread = useCallback(() => {
    if (!nextUnreadTarget) return;
    setConfirmSlotAction(null);
    onSelectOrbitSlot(nextUnreadTarget.platform, nextUnreadTarget.slot);
    slotButtonRefs.current.get(nextUnreadTarget.key)?.focus();
  }, [nextUnreadTarget, onSelectOrbitSlot]);

  const handleListKeyDown = useCallback(
    (event: KeyboardEvent<HTMLUListElement>) => {
      if (!shouldHandleRailKeyboardEvent(event.target as HTMLElement | null)) return;
      const items = unreadFilter.visibleItems;
      if (items.length === 0) return;
      const activeEl = document.activeElement;
      const currentIndex = items.findIndex(
        item => slotButtonRefs.current.get(item.key) === activeEl,
      );

      if (event.key === 'Enter') {
        if (currentIndex >= 0) {
          event.preventDefault();
          const target = items[currentIndex];
          setConfirmSlotAction(null);
          onSelectOrbitSlot(target.platform, target.slot);
        }
        return;
      }

      if ((event.key === 'F10' && event.shiftKey) || event.key === 'ContextMenu') {
        if (currentIndex >= 0) {
          event.preventDefault();
          const target = items[currentIndex];
          const rect = slotButtonRefs.current.get(target.key)?.getBoundingClientRect();
          setContextMenu({
            item: target,
            x: rect ? rect.right - 8 : 80,
            y: rect ? rect.top + 8 : 120,
          });
        }
        return;
      }

      const nextIndex = resolveNextRailFocusIndex(event.key, currentIndex, items.length);
      if (nextIndex !== null) {
        event.preventDefault();
        slotButtonRefs.current.get(items[nextIndex].key)?.focus();
      }
    },
    [unreadFilter.visibleItems, onSelectOrbitSlot],
  );

  const handleDragStart = (event: DragEvent<HTMLLIElement>, key: string) => {
    if (desktopBusyAction !== null) {
      event.preventDefault();
      return;
    }
    setDraggedKey(key);
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', key);
  };

  const handleDragOver = (event: DragEvent<HTMLLIElement>, key: string) => {
    if (!draggedKey || draggedKey === key) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'move';
    if (dragOverKey !== key) setDragOverKey(key);
  };

  const handleDrop = (event: DragEvent<HTMLLIElement>, targetKey: string) => {
    event.preventDefault();
    const sourceKey = draggedKey || event.dataTransfer.getData('text/plain');
    setDraggedKey(null);
    setDragOverKey(null);
    if (!sourceKey || sourceKey === targetKey) return;
    onReorderSlots(
      allOrbitItems.map(item => item.key),
      sourceKey,
      targetKey,
    );
  };

  const handleDragEnd = () => {
    setDraggedKey(null);
    setDragOverKey(null);
  };

  const railClassName = `chat-left-rail${isLiveMode ? ' is-orbit' : ''}${
    isCompact ? ' is-compact' : isLiveMode ? ' is-expanded' : ''
  }`;

  return (
    <aside className={railClassName} aria-label={isLiveMode ? '账号槽位栏' : '会话导航与筛选'}>
      <div className="chat-rail-head">
        {!isCompact &&
          (hasDesktopBridge ? (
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
          ))}
        <button
          type="button"
          className="icon-btn chat-rail-collapse-btn"
          aria-label={isLiveMode ? (isCompact ? '展开账号轨' : '收起为紧凑图标轨') : '收起左侧栏'}
          title={isLiveMode ? (isCompact ? '展开账号轨' : '收起为紧凑图标轨') : '收起左侧栏'}
          onClick={isLiveMode ? onToggleOrbitCompact : onCollapseRail}
        >
          {isLiveMode ? <LinearListIcon size={16}/> : <LinearDockLeftIcon size={16}/>}
        </button>
      </div>

      {isLiveMode && desktopStatusView ? (
        <>
          <div className="chat-orbit-toolbar">
            <button
              type="button"
              className={`chat-orbit-tool-btn${orbitPrefs.unreadOnly ? ' is-active' : ''}`}
              aria-pressed={orbitPrefs.unreadOnly}
              aria-label="只看未读"
              title={orbitPrefs.unreadOnly ? '显示全部账号' : '只看未读'}
              onClick={onToggleUnreadOnly}
            >
              <LinearUnreadIcon size={15}/>
              {!isCompact && <span>只看未读</span>}
              {unreadFilter.unreadAccountCount > 0 && (
                <span className="chat-orbit-tool-count">{unreadFilter.unreadAccountCount}</span>
              )}
            </button>

            <button
              type="button"
              className="chat-orbit-tool-btn"
              aria-label="下一个未读"
              title={
                nextUnreadTarget
                  ? `下一个未读：${nextUnreadTarget.displayName} (${nextUnreadTarget.unreadCount})`
                  : '暂无未读消息'
              }
              disabled={!nextUnreadTarget || desktopBusyAction !== null}
              onClick={handleJumpNextUnread}
            >
              <LinearNextIcon size={15}/>
              {!isCompact && <span>下一个</span>}
            </button>

            <button
              type="button"
              className="icon-btn chat-rail-add-btn"
              aria-label={`新增 ${platformLabel} 账号`}
              title={`新增 ${platformLabel} 账号`}
              disabled={desktopBusyAction !== null || liveActionsDisabled}
              onClick={() => setOnboardingOpen(true)}
            >
              <LinearPlusIcon size={14}/>
            </button>
          </div>

          <div className="chat-rail-scroll">
            <ul
              className="chat-slot-list"
              role="listbox"
              aria-label="账号列表"
              onKeyDown={handleListKeyDown}
            >
              {unreadFilter.visibleItems.map(item => {
                const confirming =
                  confirmSlotAction?.key === item.key ? confirmSlotAction.kind : null;
                const isDragging = draggedKey === item.key;
                const isDragOver = dragOverKey === item.key;
                const tooltip = [
                  item.displayName,
                  CHAT_PLATFORMS[item.platform],
                  item.unreadCount > 0 ? `${item.unreadCount} 条未读` : '',
                ]
                  .filter(Boolean)
                  .join(' · ');

                return (
                  <li
                    key={item.key}
                    className={`chat-slot-row${isDragging ? ' is-dragging' : ''}${
                      isDragOver ? ' is-drag-over' : ''
                    }`}
                    draggable={desktopBusyAction === null}
                    onDragStart={event => handleDragStart(event, item.key)}
                    onDragOver={event => handleDragOver(event, item.key)}
                    onDragLeave={() => {
                      if (dragOverKey === item.key) setDragOverKey(null);
                    }}
                    onDrop={event => handleDrop(event, item.key)}
                    onDragEnd={handleDragEnd}
                    onContextMenu={event => {
                      event.preventDefault();
                      setConfirmSlotAction(null);
                      setContextMenu({item, x: event.clientX, y: event.clientY});
                    }}
                  >
                    <div className={`chat-slot-item-wrap${item.isActive ? ' is-active' : ''}`}>
                      <button
                        ref={el => {
                          if (el) slotButtonRefs.current.set(item.key, el);
                          else slotButtonRefs.current.delete(item.key);
                        }}
                        type="button"
                        role="option"
                        aria-selected={item.isActive}
                        aria-current={item.isActive ? 'true' : undefined}
                        className={`chat-slot-item${item.isActive ? ' is-active' : ''}`}
                        title={tooltip}
                        disabled={desktopBusyAction !== null}
                        onClick={() => {
                          setConfirmSlotAction(null);
                          onSelectOrbitSlot(item.platform, item.slot);
                        }}
                      >
                        <span className="chat-orbit-logo-box">
                          <PlatformBrandLogo platform={item.platform} size={34}/>
                          {item.unreadBadge && (
                            <span
                              className="chat-orbit-unread-badge"
                              aria-label={`${item.unreadCount} 条未读`}
                            >
                              {item.unreadBadge}
                            </span>
                          )}
                          <span className={`chat-slot-dot is-${item.dotTone}`} aria-hidden/>
                          {item.microBadge && (
                            <span className="chat-orbit-alias-badge" aria-hidden>
                              {item.microBadge}
                            </span>
                          )}
                        </span>

                        {!isCompact && (
                          <>
                            <span className="chat-slot-info">
                              <strong className="chat-slot-name">{item.displayName}</strong>
                              <span
                                className={`chat-slot-phone${item.subIsMono ? ' mono' : ''}`}
                                title={item.subText}
                              >
                                {item.subText}
                              </span>
                            </span>
                            {!item.unreadBadge && item.pendingCount > 0 && (
                              <span
                                className="chat-slot-badge"
                                title={desktopStatusView.queueLabel}
                              >
                                {item.pendingCount}
                              </span>
                            )}
                          </>
                        )}
                      </button>

                      {!isCompact && (
                        <div className="chat-slot-actions">
                          <button
                            type="button"
                            className="icon-btn chat-slot-action-btn"
                            title="更多操作"
                            aria-label={`${item.displayName} 更多操作`}
                            disabled={desktopBusyAction !== null}
                            onClick={event => {
                              event.stopPropagation();
                              const rect = event.currentTarget.getBoundingClientRect();
                              setConfirmSlotAction(null);
                              setContextMenu({item, x: rect.left, y: rect.bottom + 4});
                            }}
                          >
                            <DotsThree size={15} weight="bold" aria-hidden/>
                          </button>
                        </div>
                      )}
                    </div>

                    {confirming && !isCompact && (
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
                              const target = confirmSlotAction;
                              setConfirmSlotAction(null);
                              if (!target) return;
                              if (target.kind === 'remove') {
                                onRemoveSlot?.(target.slot, target.platform);
                              } else {
                                onResetSlot?.(target.slot, target.platform);
                              }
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

            {orbitPrefs.unreadOnly && !unreadFilter.hasAnyUnread && (
              <div className="chat-orbit-empty" role="status">
                <span>{isCompact ? '0 未读' : '暂无未读消息'}</span>
                {!isCompact && (
                  <button
                    type="button"
                    className="chat-orbit-empty-btn"
                    onClick={onToggleUnreadOnly}
                  >
                    查看全部
                  </button>
                )}
              </div>
            )}
          </div>

          <div className="chat-rail-footer is-live">
            {isCompact ? (
              <div className="chat-orbit-compact-footer">
                <span
                  className={`chat-desktop-wa-state is-${desktopStatusView.waTone}`}
                  title={desktopStatusView.waLabel}
                >
                  <span className="chat-desktop-dot" aria-hidden/>
                </span>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label="立即同步"
                  title="立即同步"
                  disabled={desktopBusyAction !== null || liveActionsDisabled}
                  onClick={onRefreshLiveSync}
                >
                  <LinearSyncIcon size={14}/>
                </button>
              </div>
            ) : (
              <>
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
                      onClick={() => onResetSlot(slotRecovery.slot, slotRecovery.platform)}
                    >
                      {desktopBusyAction === 'reset' ? '正在解除绑定…' : '解除绑定并重新登录'}
                    </Btn>
                  </div>
                ) : (
                  desktopStatusView.errorLabel && (
                    <p
                      className="chat-rail-sync-error"
                      role="status"
                      title={desktopStatusView.errorLabel}
                    >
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
                  <LinearSyncIcon size={13}/>
                  {desktopBusyAction === 'refresh' ? '同步中…' : '立即同步'}
                </Btn>
              </>
            )}
          </div>

          <ChatSlotContextMenu
            menu={contextMenu}
            busy={desktopBusyAction !== null}
            liveActionsDisabled={liveActionsDisabled}
            canReset={Boolean(onResetSlot)}
            canRemove={Boolean(onRemoveSlot)}
            onClose={() => setContextMenu(null)}
            onStartRename={item => setRenameTarget(item)}
            onRequestReset={item => {
              if (isCompact) onToggleOrbitCompact();
              setConfirmSlotAction({
                key: item.key,
                platform: item.platform,
                slot: item.slot,
                kind: 'reset',
              });
            }}
            onRequestRemove={item => {
              if (isCompact) onToggleOrbitCompact();
              setConfirmSlotAction({
                key: item.key,
                platform: item.platform,
                slot: item.slot,
                kind: 'remove',
              });
            }}
          />

          <ChatSlotRenameModal
            target={renameTarget}
            companies={activeCompanies}
            onSave={handleSaveSlotMeta}
            onClose={() => setRenameTarget(null)}
          />

          <ChatAccountOnboardingModal
            open={onboardingOpen}
            platform={platform}
            companies={activeCompanies}
            defaultCompanyId={company?.id ?? ''}
            busy={desktopBusyAction === 'add'}
            onConfirm={meta => {
              setOnboardingOpen(false);
              onAddSlot(meta);
            }}
            onClose={() => setOnboardingOpen(false)}
          />
        </>
      ) : (
        <>
          <div className="chat-rail-scroll">
            <div className="chat-rail-search-wrap">
              <div className="chat-search">
                <LinearSearchIcon size={14}/>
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
                    <LinearCloseIcon size={13}/>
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
                <LinearChatsIcon size={15}/>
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
                <LinearUnreadIcon size={15}/>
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
                      className={
                        platform === 'meta'
                          ? 'chat-filter-select'
                          : 'chat-filter-select chat-account-select'
                      }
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
                    {selectedAccount &&
                      (!isMetaKey(selectedAccount.waJid) || !selectedAccount.label.trim()) &&
                      (() => {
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
              <LinearSyncIcon size={15}/>
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
